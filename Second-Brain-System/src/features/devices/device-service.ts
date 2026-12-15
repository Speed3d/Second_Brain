/**
 * ============================================================================
 * الملف: src/features/devices/device-service.ts
 * القسم: Features -> Devices (اعتماد الأجهزة وقنواتها، الإصدار 5.1.0 — قرارات القائد 2026-12-12)
 * Hint بالعربي: يجمع ما يحتاجه الخادم من 5.1.0 بسياق المزامنة:
 *               - «✅ اعتمد هذا الجهاز» (بكلمة المرور الرئيسية): مفتاح جديد في مخزن النظام، وسجل موثوق، ويُلغى سجله القديم.
 *               - «🚫 ألغِ اعتماده» لجهاز آخر (أو لهذا الجهاز).
 *               - الأوامر الموقّعة: الإرسال، والمعالجة (كل 30 ثانية) بمعالجات يمرّرها الخادم.
 *               - قناة الجسر والخزنة مقفلة: النشر والدمج في كل دورة (دقيقتان).
 *               لا يستورد sync-service (يستعمله هو)، فلا دوائر استيراد.
 * ============================================================================
 */

import * as path from 'node:path';
import { applyBridgeLive, publishBridgeLive, type BridgeLiveApply } from './bridge-live.ts';
import { deriveCommandKey, processDeviceCommands, readCommandLog, sendDeviceCommand, type CommandLogEntry, type CommandType, type DeviceCommand, type TaskRunAction } from './device-commands.ts';
import { createDeviceSigner, loadDeviceSigner, type DeviceSigner } from './device-keys.ts';
import { resolveKnowledgeKeyFor } from './device-status.ts';
import { activeTrustFor, listTrust, trustDir, trustId, writeTrust, type TrustRecord } from './device-trust.ts';
import { deriveBridgeKey } from '../agent-bridge/bridge-store.ts';
import type { SyncContext } from '../sync/sync-context.ts';

type VaultLike = { dataKey: Buffer; unlockedBy?: string } | null | undefined;

export const stateDirOf = (ctx: Pick<SyncContext, 'dataDir'>): string => path.join(ctx.dataDir, 'devices');
const keystoreDirOf = (ctx: Pick<SyncContext, 'dataDir'>): string => path.join(ctx.dataDir, 'keystore');
const knowledgeDirOf = (ctx: Pick<SyncContext, 'dataDir'>): string => path.join(ctx.dataDir, 'knowledge');
const bridgeDirOf = (ctx: Pick<SyncContext, 'dataDir'>): string => path.join(ctx.dataDir, 'agent-bridge');

/**
 * Hint بالعربي: الأجهزة الموثوقة على هذا الجهاز.
 */
export function readTrust(ctx: Pick<SyncContext, 'dataDir'>): TrustRecord[] {
  return listTrust(trustDir(ctx.dataDir));
}

/**
 * Hint بالعربي: مفتاح توقيع هذا الجهاز إن كان معتمداً الآن (والمفتاح في مخزن النظام يطابق سجله)، وإلا null.
 */
export function thisDeviceSigner(ctx: Pick<SyncContext, 'dataDir' | 'device'>, trust: TrustRecord[] = readTrust(ctx)): DeviceSigner | null {
  const rec = activeTrustFor(trust, ctx.device.deviceId);
  if (!rec) return null;
  const signer = loadDeviceSigner(ctx.device.deviceId, keystoreDirOf(ctx));
  return signer && signer.publicKey === rec.publicKey ? signer : null;
}

/**
 * Hint بالعربي: دالة «✅ اعتمد هذا الجهاز». تحتاج جلسة القائد (مفتاح البيانات)، والمسار يطلب كلمة المرور قبلها.
 *               إن كان معتمداً ومفتاحه سليماً لا يتغيّر شيء. وإلا مفتاح جديد، وسجل جديد، والسجلات القديمة له تُلغى.
 */
export function enrollThisDevice(ctx: Pick<SyncContext, 'dataDir' | 'device'>, vault: VaultLike, now: Date = new Date()): { record: TrustRecord; created: boolean } {
  if (!vault || vault.unlockedBy !== 'commander' || !Buffer.isBuffer(vault.dataKey) || vault.dataKey.length !== 32) throw new Error('الاعتماد يحتاج فتح الخزنة بكلمة المرور الرئيسية.');
  const trust = readTrust(ctx);
  const existing = thisDeviceSigner(ctx, trust);
  if (existing) return { record: activeTrustFor(trust, ctx.device.deviceId)!, created: false };
  const signer = createDeviceSigner(ctx.device.deviceId, keystoreDirOf(ctx));
  const dir = trustDir(ctx.dataDir);
  for (const old of trust.filter((r) => r.deviceId === ctx.device.deviceId && !r.revokedAt)) {
    writeTrust(dir, { ...old, revokedAt: now.toISOString(), revokedFrom: `${ctx.device.deviceName} (مفتاح جديد)` });
  }
  const record = writeTrust(dir, {
    id: trustId(ctx.device.deviceId, signer.fingerprint),
    deviceId: ctx.device.deviceId,
    deviceName: ctx.device.deviceName,
    platform: ctx.device.platform,
    publicKey: signer.publicKey,
    keyFingerprint: signer.fingerprint,
    approvedAt: now.toISOString(),
  });
  return { record, created: true };
}

/**
 * Hint بالعربي: دالة «🚫 ألغِ اعتماده». لا يُتراجع عنها: لإعادته يُعتمد الجهاز من جديد بمفتاح جديد.
 */
export function revokeDevice(ctx: Pick<SyncContext, 'dataDir' | 'device'>, id: string, now: Date = new Date()): TrustRecord {
  const rec = readTrust(ctx).find((r) => r.id === id);
  if (!rec) throw new Error('الجهاز غير موجود في قائمة الأجهزة الموثوقة.');
  if (rec.revokedAt) return rec;
  return writeTrust(trustDir(ctx.dataDir), { ...rec, revokedAt: now.toISOString(), revokedFrom: ctx.device.deviceName });
}

/**
 * Hint بالعربي: دالة إرسال أمر إلى جهاز معتمد. تحتاج أن يكون هذا الجهاز معتمداً، ومفتاح المعرفة متاحاً.
 */
export function sendCommandTo(ctx: Pick<SyncContext, 'dataDir' | 'device' | 'syncRoot'>, vault: VaultLike, to: string, type: CommandType, task?: { taskId: string; action: TaskRunAction }): DeviceCommand {
  const trust = readTrust(ctx);
  const signer = thisDeviceSigner(ctx, trust);
  if (!signer) throw new Error('اعتمد هذا الجهاز أولاً («✅ اعتمد هذا الجهاز») حتى يوقّع أوامره.');
  if (!activeTrustFor(trust, to)) throw new Error('الجهاز الهدف غير معتمد: اعتمده من عليه أولاً.');
  const kk = resolveKnowledgeKeyFor(vault, knowledgeDirOf(ctx));
  if (!kk) throw new Error('مفتاح المعرفة غير متاح هنا: افتح الخزنة بكلمة المرور الرئيسية.');
  return sendDeviceCommand(ctx.syncRoot, signer, deriveCommandKey(kk), to, type, Date.now(), task);
}

/**
 * Hint بالعربي: دالة معالجة الأوامر الموجّهة لهذا الجهاز (تعمل والخزنة مقفلة بالنسخة المحلية لمفتاح المعرفة).
 */
export async function processCommandsFor(
  ctx: Pick<SyncContext, 'dataDir' | 'device' | 'syncRoot'>,
  vault: VaultLike,
  handlers: Record<CommandType, (cmd: DeviceCommand) => Promise<{ ok: boolean; messageAr: string }>>,
  now: number = Date.now(),
  onExpired?: (cmd: DeviceCommand) => void
): Promise<CommandLogEntry[]> {
  const kk = resolveKnowledgeKeyFor(vault, knowledgeDirOf(ctx));
  return processDeviceCommands(ctx.syncRoot, ctx.device.deviceId, kk ? deriveCommandKey(kk) : null, readTrust(ctx), stateDirOf(ctx), handlers, now, onExpired);
}

export function commandLogOf(ctx: Pick<SyncContext, 'dataDir'>): CommandLogEntry[] {
  return readCommandLog(stateDirOf(ctx));
}

/**
 * Hint بالعربي: دالة قناة الجسر في كل دورة: ينشر هذا الجهاز جسره (إن كان معتمداً وتغيّر)، ويدمج جسور الأجهزة المعتمدة الأخرى.
 *               لا ترمي. المخرجات: ما حدث (للسجل).
 */
export function runBridgeLive(ctx: Pick<SyncContext, 'dataDir' | 'device' | 'syncRoot'>, vault: VaultLike, now: number = Date.now()): { published: boolean; applied: BridgeLiveApply | null } {
  try {
    const kk = resolveKnowledgeKeyFor(vault, knowledgeDirOf(ctx));
    if (!kk) return { published: false, applied: null };
    const bk = deriveBridgeKey(kk);
    const trust = readTrust(ctx);
    const applied = applyBridgeLive(ctx.syncRoot, ctx.device.deviceId, bk, trust, bridgeDirOf(ctx), stateDirOf(ctx));
    const signer = thisDeviceSigner(ctx, trust);
    const published = signer ? publishBridgeLive(ctx.syncRoot, signer, bk, bridgeDirOf(ctx), stateDirOf(ctx), now) : false;
    return { published, applied };
  } catch {
    return { published: false, applied: null };
  }
}
