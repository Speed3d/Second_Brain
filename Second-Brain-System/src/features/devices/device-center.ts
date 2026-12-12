/**
 * ============================================================================
 * الملف: src/features/devices/device-center.ts
 * القسم: Features -> Devices (مركز الأجهزة، الإصدار 5.0.0 — docs/11 الموضوع 5، docs/12 القسمان 5.1 و 5.3)
 * Hint بالعربي: يجمع ملفات حالة الأجهزة (المفكوكة) وحالة هذا الجهاز الحية في عرض واحد للواجهة:
 *               - بطاقة لكل جهاز: «يعمل» إن ظهر خلال 6 دقائق (إشارة الحياة كل دقيقتين وتأخر Drive حتى خمس)،
 *                 وإلا «مطفأ» مع آخر ظهور. وهذا الجهاز يعمل دائماً، وحالته من القياس الحي لا من الملف.
 *               - جدول «المشاريع × الأجهزة»: ✓ موجود، ✗ غير موجود، ؟ لا نعرف (حالة مشفّرة بلا مفتاح، أو إصدار قديم).
 *               دالة نقية بلا قرص، فتُختبر مباشرة.
 * ============================================================================
 */

import type { DeviceMetrics } from './device-metrics.ts';
import type { DeviceProjectStatus, DeviceStatusPayload, DeviceStatusRead } from './device-status.ts';
import type { CommandLogEntry } from './device-commands.ts';
import { activeTrustFor, type TrustRecord } from './device-trust.ts';

/** المدة التي يُعدّ بعدها الجهاز مطفأً */
export const ONLINE_WINDOW_MS = 6 * 60 * 1000;

/** جهاز كما تعرضه البطاقة وصفحة الجهاز */
export interface DeviceCard {
  deviceId: string;
  deviceName: string;
  platform: string;
  isThisDevice: boolean;
  online: boolean;
  /** locked: حالته مشفّرة ولا مفتاح هنا. legacy: إصدار قديم (قبل 5.0.0) بلا مقاييس */
  detail: 'full' | 'locked' | 'legacy';
  lastSeenAt?: string;
  appVersion?: string;
  runningVersion?: string;
  restartRequired?: boolean;
  vaultUnlocked?: boolean;
  openConflicts?: number;
  lastMergeAt?: string;
  lastPublishAt?: string;
  metrics?: DeviceMetrics | null;
  projects?: DeviceProjectStatus[];
  /** 5.1.0: معتمد الآن (سجل غير ملغى)، ومعرّف سجله وبصمة مفتاحه */
  trusted: boolean;
  trustId?: string;
  keyFingerprint?: string;
  /** أُلغي اعتماده (ولا سجل فعّال بعده) */
  revokedAt?: string;
  commandLog?: CommandLogEntry[];
}

/** صف في جدول المشاريع × الأجهزة: لكل جهاز true أو false أو null (لا نعرف) */
export interface ProjectRow {
  id: string;
  name: string;
  onDevices: Record<string, boolean | null>;
}

export interface DeviceCenterView {
  devices: DeviceCard[];
  projects: ProjectRow[];
}

function cardFrom(d: DeviceStatusRead, thisDeviceId: string, now: number): DeviceCard {
  const s: Partial<DeviceStatusPayload> = d.status ?? {};
  const seen = Date.parse(String(d.lastSeenAt ?? s.lastSeenAt ?? ''));
  const detail: DeviceCard['detail'] = d.source === 'locked' ? 'locked' : d.source === 'legacy' ? 'legacy' : 'full';
  return {
    deviceId: d.deviceId,
    deviceName: String(s.deviceName ?? (detail === 'locked' ? 'جهاز (حالته مشفّرة)' : d.deviceId)),
    platform: String(s.platform ?? ''),
    isThisDevice: d.deviceId === thisDeviceId,
    online: Number.isFinite(seen) && now - seen <= ONLINE_WINDOW_MS,
    detail,
    lastSeenAt: d.lastSeenAt ?? s.lastSeenAt,
    appVersion: s.appVersion,
    runningVersion: s.runningVersion,
    restartRequired: s.restartRequired,
    vaultUnlocked: s.vaultUnlocked,
    openConflicts: s.openConflicts,
    lastMergeAt: s.lastMergeAt,
    lastPublishAt: s.lastPublishAt,
    metrics: detail === 'full' ? (s.metrics ?? null) : undefined,
    projects: Array.isArray(s.projects) ? s.projects : undefined,
    trusted: false,
    commandLog: Array.isArray(s.commandLog) ? s.commandLog.slice(0, 10) : undefined,
  };
}

function withTrust(card: DeviceCard, trust: TrustRecord[]): DeviceCard {
  const active = activeTrustFor(trust, card.deviceId);
  if (active) return { ...card, trusted: true, trustId: active.id, keyFingerprint: active.keyFingerprint };
  const revoked = trust.filter((r) => r.deviceId === card.deviceId && r.revokedAt).pop();
  return { ...card, trusted: false, revokedAt: revoked?.revokedAt };
}

/**
 * Hint بالعربي: دالة بناء مركز الأجهزة. reads من مجلد المزامنة (قد يكون فارغاً إن كانت المزامنة مطفأة)،
 *               وself حالة هذا الجهاز الحية. يُستبعد قفل الأجهزة القديمة (second-brain-2-multi-writer).
 */
export function buildDeviceCenter(reads: DeviceStatusRead[], self: DeviceStatusPayload, now: number = Date.now(), legacyLockId: string = 'second-brain-2-multi-writer', trust: TrustRecord[] = []): DeviceCenterView {
  const devices: DeviceCard[] = [];
  const selfCard = cardFrom({ deviceId: self.deviceId, lastSeenAt: self.lastSeenAt, syncFormat: self.syncFormat, source: 'sealed', status: self }, self.deviceId, now);
  devices.push(withTrust({ ...selfCard, online: true }, trust));
  for (const d of reads) {
    if (d.deviceId === self.deviceId || d.deviceId === legacyLockId) continue;
    devices.push(withTrust(cardFrom(d, self.deviceId, now), trust));
  }
  // هذا الجهاز أولاً، ثم العاملة، ثم الأحدث ظهوراً
  devices.sort((a, b) => Number(b.isThisDevice) - Number(a.isThisDevice) || Number(b.online) - Number(a.online) || String(b.lastSeenAt).localeCompare(String(a.lastSeenAt)));

  const rows = new Map<string, ProjectRow>();
  for (const dev of devices) {
    for (const p of dev.projects ?? []) {
      if (!p || typeof p.id !== 'string') continue;
      const row = rows.get(p.id) ?? { id: p.id, name: String(p.name ?? p.id), onDevices: {} };
      row.onDevices[dev.deviceId] = Boolean(p.present);
      rows.set(p.id, row);
    }
  }
  for (const row of rows.values()) {
    for (const dev of devices) if (!(dev.deviceId in row.onDevices)) row.onDevices[dev.deviceId] = dev.projects ? false : null;
  }
  const projects = [...rows.values()].sort((a, b) => a.name.localeCompare(b.name, 'ar'));
  return { devices, projects };
}
