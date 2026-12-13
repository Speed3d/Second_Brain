/**
 * ============================================================================
 * الملف: src/features/sync/device-join.ts
 * القسم: Features -> Sync (ربط جهاز جديد بأجهزة القائد، الإصدار 5.6.2)
 * Hint بالعربي: «🔗 اربط هذا الجهاز بأجهزتي»: جهاز بلا خزنة (المكتبي مثلاً) يأخذ خزنة القائد من أحدث نسخة كاملة
 *               (2.0) على مجلد المزامنة في Google Drive، بكلمة المرور الرئيسية (bootstrapFromSnapshotV2).
 *               - يعمل على جهاز بلا خزنة وحده (لا يمسّ خزنة موجودة أبداً).
 *               - هوية الجهاز (data/device.json) تُنشأ إن لم يشغّل المثبّت بعد.
 *               - بعد النجاح: المزامنة مفعّلة على المجلد، والقائد يفتح الخزنة كالمعتاد (فتعمل المصادقة الثنائية
 *                 والاستيراد العادي)، ولا تُفتح جلسة هنا.
 * ============================================================================
 */

import { machineName, normalizeHost } from './device-host.ts';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { loadSystemConfig, readRawSettings, resolveDefaultConfigPath, resolveSettingsPath, updateSystemSettings } from '../../core/config-manager.ts';
import { writeFileAtomic } from '../../shared/file-helpers.ts';
import { vaultExists, wipeUnlockedVault } from '../vault/vault-manager.ts';
import { bootstrapFromSnapshotV2, listSnapshotsV2 } from './multi-writer-sync.ts';
import { readDeviceInfo, SYNC_FOLDER_NAME, type DeviceInfo, type SyncContext } from './sync-context.ts';

/** ما تعرضه شاشة الربط قبل كلمة المرور */
export interface JoinCheck {
  vaultExists: boolean;
  device: { ready: boolean; name: string };
  folder: string;
  folderOk: boolean;
  snapshots: number;
  newestSnapshot: string;
  /** وقت أحدث نسخة (من اسمها) */
  newestAt: string;
  problemAr?: string;
}

function dataDir(): string {
  return path.join(loadSystemConfig().paths.rootDir, 'Second-Brain-System', 'data');
}

/** صيغة المثبّت نفسها (install/device-identity.ts). لا يُستورد من install/: دليل الاستعادة ينسخ src وحده (ISS-077) */
function platformOf(): 'windows' | 'macos' | 'linux' {
  return process.platform === 'win32' ? 'windows' : process.platform === 'darwin' ? 'macos' : 'linux';
}

function createDeviceIdentity(now: Date): DeviceInfo {
  const identity = { deviceId: crypto.randomUUID(), deviceName: os.hostname(), platform: platformOf(), createdAt: now.toISOString(), ...(normalizeHost(machineName()) ? { host: normalizeHost(machineName()) } : {}) };
  fs.mkdirSync(dataDir(), { recursive: true });
  writeFileAtomic(path.join(dataDir(), 'device.json'), JSON.stringify(identity, null, 2) + '\n');
  return { deviceId: identity.deviceId, deviceName: identity.deviceName, platform: identity.platform };
}

function contextFor(folder: string, device: DeviceInfo): SyncContext {
  const config = loadSystemConfig();
  return {
    device,
    syncRoot: path.join(folder, SYNC_FOLDER_NAME),
    rootDir: config.paths.rootDir,
    dataDir: dataDir(),
    vaultFile: config.paths.encryptedVaultFile,
    obsidianDir: config.paths.obsidianVaultDir,
    brandingPath: resolveDefaultConfigPath(),
    settingsPath: resolveSettingsPath(),
  };
}

/**
 * Hint بالعربي: فحص قبل الربط (بلا كلمة مرور): هل على الجهاز خزنة؟ وهويته؟ والمجلد ونسخه الكاملة؟ لا يكتب شيئاً.
 */
export function checkJoin(folder: string): JoinCheck {
  const device = readDeviceInfo(dataDir());
  const out: JoinCheck = {
    vaultExists: vaultExists(),
    device: { ready: Boolean(device), name: device?.deviceName ?? os.hostname() },
    folder,
    folderOk: false,
    snapshots: 0,
    newestSnapshot: '',
    newestAt: '',
  };
  if (out.vaultExists) return { ...out, problemAr: 'على هذا الجهاز خزنة: افتحها كالمعتاد. الربط لجهاز جديد فقط.' };
  if (!folder || !path.isAbsolute(folder)) return { ...out, problemAr: 'اختر مجلد Google Drive (مثل G:\\My Drive\\Second Brain).' };
  if (!fs.existsSync(folder)) return { ...out, problemAr: 'المجلد غير موجود. ثبّت Google Drive for desktop وسجّل الدخول بحسابك، وانتظر ظهور «My Drive».' };
  const syncRoot = path.join(folder, SYNC_FOLDER_NAME);
  if (!fs.existsSync(syncRoot)) return { ...out, problemAr: `لا يوجد مجلد «${SYNC_FOLDER_NAME}» هنا. اختر المجلد الذي تزامن منه أجهزتك الأخرى (عادة My Drive\\Second Brain)، أو انتظر حتى ينزّله Drive.` };
  const snaps = listSnapshotsV2(contextFor(folder, device ?? { deviceId: 'check', deviceName: 'check', platform: process.platform }));
  if (!snaps.length) return { ...out, folderOk: true, problemAr: 'لا نسخة كاملة على المجلد بعد. افتح الخزنة على جهاز آخر (اللابتوب) مرة، وانتظر حتى يرفعها Drive، ثم أعد الفحص.' };
  const newest = snaps[snaps.length - 1];
  const ms = Number(/^(\d{10,16})-/.exec(newest)?.[1] ?? NaN);
  return { ...out, folderOk: true, snapshots: snaps.length, newestSnapshot: newest, newestAt: Number.isFinite(ms) ? new Date(ms).toISOString() : '' };
}

/**
 * Hint بالعربي: الربط: يكتب الخزنة وكل السجلات من أحدث نسخة كاملة، ويفعّل المزامنة على المجلد. ترمي بسبب عربي.
 *               المخرجات: عدد السجلات واسم النسخة واسم الجهاز.
 */
export function joinDevice(folder: string, masterPassword: string, now: Date = new Date()): { records: number; snapshot: string; deviceName: string } {
  const check = checkJoin(folder);
  if (check.problemAr) throw new Error(check.problemAr);
  let device = readDeviceInfo(dataDir());
  if (!device) device = createDeviceIdentity(now);
  const r = bootstrapFromSnapshotV2(contextFor(folder, device), masterPassword, now.getTime());
  wipeUnlockedVault(r.vault);
  const current = (readRawSettings().sync ?? {}) as Record<string, unknown>;
  updateSystemSettings({ sync: { ...current, enabled: true, folder } });
  return { records: r.records, snapshot: r.snapshot, deviceName: device.deviceName };
}
