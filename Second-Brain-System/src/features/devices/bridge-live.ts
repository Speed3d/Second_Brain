/**
 * ============================================================================
 * الملف: src/features/devices/bridge-live.ts
 * القسم: Features -> Devices (قناة الجسر والخزنة مقفلة، الإصدار 5.1.0 — قرار القائد 2026-12-07 و 2026-12-12)
 * Hint بالعربي: الوكلاء يكتبون في الجسر عبر MCP والخزنة مقفلة، ودورة المزامنة العادية تحتاجها مفتوحة.
 *               فلكل جهاز معتمد ملف صغير Second-Brain-Sync/bridge-live/<الجهاز>.json:
 *               - فيه كل سجلات جسره (JSON منطقي)، موقّعة بمفتاح الجهاز، ومختومة بمفتاح الجسر (BK من مفتاح المعرفة،
 *                 ونسخته المحلية تعمل والخزنة مقفلة). يُعاد كتابته فقط حين يتغيّر الجسر.
 *               - الأجهزة الأخرى تفكه، وترفض ما لم يوقّعه جهاز معتمد، وتدمج كل سجل بقواعد الجسر نفسها (bridge-merge.ts):
 *                 الجديد يُكتب، والموجود يُدمج، والضوابط المختلفة بالرقم نفسه تُترك للمزامنة العادية (تعارض ينتظر القائد).
 *               - وعند فتح الخزنة تنشر المزامنة العادية السجلات نفسها، والدمج حتمي فلا تعارض.
 * ============================================================================
 */

import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { openWithKey, sealWithKey } from '../../core/crypto-engine.ts';
import { readJsonFileSafe, toSafeFileName, writeFileAtomic } from '../../shared/file-helpers.ts';
import type { SealedData } from '../../shared/types.ts';
import { listBridgeFiles, openBridgeFile, validateBridgeValue, writeBridgeRecord, type BridgeRecordKind } from '../agent-bridge/bridge-store.ts';
import { mergeBridgeValues } from '../agent-bridge/bridge-merge.ts';
import { verifySignature, type DeviceSigner } from './device-keys.ts';
import { activeTrustFor, type TrustRecord } from './device-trust.ts';

const FORMAT = 'second-brain-bridge-live';
const KINDS: BridgeRecordKind[] = ['agent', 'thread', 'charter', 'message', 'post', 'task', 'team'];

interface LivePayload {
  deviceId: string;
  at: string;
  records: Array<{ kind: BridgeRecordKind; value: unknown }>;
}

type AnyValue = Parameters<typeof mergeBridgeValues>[1];

function liveFile(syncRoot: string, deviceId: string): string {
  return path.join(syncRoot, 'bridge-live', `${toSafeFileName(deviceId, 'device')}.json`);
}

/** جسر هذا الجهاز: المفتاح kind/id ← القيمة */
function readLocal(bk: Buffer, bridgeDir: string): Map<string, { kind: BridgeRecordKind; value: AnyValue }> {
  const out = new Map<string, { kind: BridgeRecordKind; value: AnyValue }>();
  for (const f of listBridgeFiles(bridgeDir)) {
    try {
      const value = openBridgeFile(bk, f.kind, fs.readFileSync(f.file)) as AnyValue;
      out.set(`${f.kind}/${(value as { id: string }).id}`, { kind: f.kind, value });
    } catch {
      // تالف أو بمفتاح آخر: لا يُنشر
    }
  }
  return out;
}

/**
 * Hint بالعربي: دالة نشر جسر هذا الجهاز إن تغيّر منذ آخر نشر. stateDir: data/devices.
 *               المخرجات: true إن كُتب الملف.
 */
export function publishBridgeLive(syncRoot: string, signer: DeviceSigner, bk: Buffer, bridgeDir: string, stateDir: string, now: number = Date.now()): boolean {
  const local = readLocal(bk, bridgeDir);
  const records = [...local.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([, r]) => ({ kind: r.kind, value: r.value }));
  const hash = crypto.createHash('sha256').update(JSON.stringify(records)).digest('hex');
  const hashFile = path.join(stateDir, 'bridge-live-hash.json');
  const prev = readJsonFileSafe<{ hash?: string }>(hashFile, {});
  if (prev.hash === hash && fs.existsSync(liveFile(syncRoot, signer.deviceId))) return false;
  const payload: LivePayload = { deviceId: signer.deviceId, at: new Date(now).toISOString(), records };
  const sealed = sealWithKey(JSON.stringify({ payload, signature: signer.sign(payload) }), bk);
  fs.mkdirSync(path.dirname(liveFile(syncRoot, signer.deviceId)), { recursive: true });
  writeFileAtomic(liveFile(syncRoot, signer.deviceId), JSON.stringify({ format: FORMAT, version: 1, deviceId: signer.deviceId, sealed }));
  fs.mkdirSync(stateDir, { recursive: true });
  writeFileAtomic(hashFile, JSON.stringify({ hash, at: payload.at }));
  return true;
}

/** نتيجة دمج قنوات الأجهزة الأخرى */
export interface BridgeLiveApply {
  devices: number;
  written: number;
  rejected: string[];
}

/**
 * Hint بالعربي: دالة دمج جسور الأجهزة الأخرى في جسر هذا الجهاز. لا ترمي: الملف المرفوض يُذكر في rejected.
 *               ملف لم يتغيّر منذ آخر دمج (وقته نفسه) يُتخطى.
 */
export function applyBridgeLive(syncRoot: string, myId: string, bk: Buffer, trust: TrustRecord[], bridgeDir: string, stateDir: string): BridgeLiveApply {
  const result: BridgeLiveApply = { devices: 0, written: 0, rejected: [] };
  const dir = path.join(syncRoot, 'bridge-live');
  if (!fs.existsSync(dir)) return result;
  const seenFile = path.join(stateDir, 'bridge-live-seen.json');
  const seen = readJsonFileSafe<Record<string, string>>(seenFile, {});
  let local: ReturnType<typeof readLocal> | null = null;
  for (const name of fs.readdirSync(dir).filter((n) => n.endsWith('.json'))) {
    const raw = readJsonFileSafe<{ format?: string; deviceId?: string; sealed?: SealedData } | null>(path.join(dir, name), null);
    if (!raw || raw.format !== FORMAT || typeof raw.deviceId !== 'string' || raw.deviceId === myId || !raw.sealed) continue;
    let payload: LivePayload;
    let signature: string;
    try {
      const inner = JSON.parse(openWithKey(raw.sealed, bk).toString('utf-8')) as { payload: LivePayload; signature: string };
      payload = inner.payload;
      signature = inner.signature;
    } catch {
      result.rejected.push(`${raw.deviceId}: لا يُفك`);
      continue;
    }
    const sender = activeTrustFor(trust, payload?.deviceId);
    if (!sender || payload.deviceId !== raw.deviceId || !verifySignature(payload, signature, sender.publicKey)) {
      result.rejected.push(`${raw.deviceId}: ${sender ? 'توقيع غير صحيح' : 'جهاز غير معتمد'}`);
      continue;
    }
    if (seen[payload.deviceId] === payload.at) continue;
    result.devices++;
    local ??= readLocal(bk, bridgeDir);
    for (const r of Array.isArray(payload.records) ? payload.records : []) {
      if (!r || !KINDS.includes(r.kind)) continue;
      let incoming: AnyValue;
      try {
        incoming = validateBridgeValue(r.kind, r.value) as AnyValue;
      } catch {
        continue;
      }
      const key = `${r.kind}/${(incoming as { id: string }).id}`;
      const mine = local.get(key);
      let next: AnyValue | null = incoming;
      if (mine) {
        next = mergeBridgeValues(r.kind, mine.value, incoming);
        // الضوابط المختلفة بالرقم نفسه: تعارض حقيقي تتركه القناة للمزامنة العادية
        if (!next || JSON.stringify(next) === JSON.stringify(mine.value)) continue;
      }
      writeBridgeRecord(bk, r.kind, next, bridgeDir);
      local.set(key, { kind: r.kind, value: next });
      result.written++;
    }
    seen[payload.deviceId] = payload.at;
  }
  fs.mkdirSync(stateDir, { recursive: true });
  writeFileAtomic(seenFile, JSON.stringify(seen));
  return result;
}
