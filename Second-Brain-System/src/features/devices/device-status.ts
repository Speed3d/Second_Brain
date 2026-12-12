/**
 * ============================================================================
 * الملف: src/features/devices/device-status.ts
 * القسم: Features -> Devices (ملف حالة الجهاز المشفّر على Drive، الإصدار 5.0.0 — قرار القائد 2026-12-12)
 * Hint بالعربي: كل جهاز يكتب ملفه Second-Brain-Sync/devices/<id>.json كل دقيقتين (إشارة الحياة).
 *               كان نصاً مكشوفاً (الاسم والإصدار وآخر ظهور وعلامات المشاريع)، والآن:
 *               - المحتوى كله (الاسم، والمنصة، والإصدار، والمقاييس، والمشاريع ووجودها، والخزنة، والتعارضات) مختوم
 *                 بـ AES-256-GCM بمفتاح حالة الأجهزة (DSK) المشتق من مفتاح المعرفة (HKDF باتجاه واحد).
 *               - المفتاح: من الخزنة المفتوحة، أو من النسخة المحلية لمفتاح المعرفة (data/knowledge/device-key.json)
 *                 فتعمل إشارة الحياة والخزنة مقفلة. وإن عطّل القائد النسخة المحلية والخزنة مقفلة:
 *                 يُحدَّث «آخر ظهور» الظاهر وحده، ويبقى المختوم السابق كما هو.
 *               - خارج الختم: المعرّف (وهو اسم الملف أصلاً) وآخر ظهور وصيغة المزامنة، لا غير.
 *               - القراءة تقبل الملفات النصية القديمة (أجهزة 4.11.x قبل التحديث، وقفل الأجهزة القديمة).
 * ============================================================================
 */

import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { openWithKey, sealWithKey } from '../../core/crypto-engine.ts';
import { readJsonFileSafe, toSafeFileName, writeFileAtomic } from '../../shared/file-helpers.ts';
import type { SealedData } from '../../shared/types.ts';
import { readDeviceKnowledgeKey } from '../knowledge/knowledge-access.ts';
import { deriveKnowledgeKey } from '../knowledge/knowledge-store.ts';
import type { DeviceMetrics } from './device-metrics.ts';
import type { CommandLogEntry } from './device-commands.ts';

export const DEVICE_STATUS_FORMAT = 'second-brain-device-status';
const DSK_INFO = Buffer.from('second-brain-device-status-v1', 'utf-8');

/** مشروع كما يراه هذا الجهاز */
export interface DeviceProjectStatus {
  id: string;
  name: string;
  /** هل مجلده موجود على هذا الجهاز؟ */
  present: boolean;
  /** آخر تغيير في كود المشروع على هذا الجهاز (لملكية الوثائق المولّدة) */
  lastCodeChangeAt?: string;
}

/** المحتوى المختوم لملف حالة الجهاز */
export interface DeviceStatusPayload {
  deviceId: string;
  deviceName: string;
  platform: string;
  appVersion?: string;
  runningVersion?: string;
  restartRequired?: boolean;
  syncFormat?: number;
  lastSeenAt: string;
  lastMergeAt?: string;
  lastPublishAt?: string;
  openConflicts?: number;
  vaultUnlocked?: boolean;
  /** معرّف المشروع ← آخر تغيير كود (كما في 4.x، يقرؤه isGeneratedDocsOwner) */
  projectCodeChanges?: Record<string, string>;
  projects?: DeviceProjectStatus[];
  metrics?: DeviceMetrics | null;
  /** 5.1.0: آخر الأوامر التي نفّذها هذا الجهاز أو رفضها */
  commandLog?: CommandLogEntry[];
}

/** الملف كما يُكتب على Drive */
interface SealedStatusFile {
  format: typeof DEVICE_STATUS_FORMAT;
  version: 2;
  deviceId: string;
  lastSeenAt: string;
  syncFormat: number;
  sealed: SealedData;
}

/** جهاز كما يُقرأ: مفكوكاً، أو مختوماً بلا مفتاح، أو قديماً نصياً */
export interface DeviceStatusRead {
  deviceId: string;
  lastSeenAt?: string;
  syncFormat?: number;
  /** sealed: فُكّ بالمفتاح. locked: مختوم ولا مفتاح أو مفتاح آخر. legacy: نص قديم. */
  source: 'sealed' | 'locked' | 'legacy';
  status: Partial<DeviceStatusPayload> | null;
}

/**
 * Hint بالعربي: اشتقاق مفتاح حالة الأجهزة من مفتاح المعرفة (32 بايت).
 */
export function deriveDeviceStatusKey(kk: Buffer): Buffer {
  if (!Buffer.isBuffer(kk) || kk.length !== 32) throw new Error('حالة الأجهزة تحتاج مفتاح المعرفة.');
  return Buffer.from(crypto.hkdfSync('sha256', kk, Buffer.alloc(0), DSK_INFO, 32));
}

/**
 * Hint بالعربي: مفتاح المعرفة المتاح الآن: من الخزنة المفتوحة (مفتاح البيانات الكامل)، وإلا من نسخته المحلية. null إن لم يوجد.
 *               knowledgeDir للاختبارات ولسياق المزامنة.
 */
export function resolveKnowledgeKeyFor(vault: { dataKey: Buffer } | null | undefined, knowledgeDir?: string): Buffer | null {
  try {
    // مفتاح البيانات الكامل وحده (فتح العائلة بلا مفتاح بيانات ← النسخة المحلية)
    if (Buffer.isBuffer(vault?.dataKey) && vault.dataKey.length === 32) return deriveKnowledgeKey(vault.dataKey);
  } catch {
    // ننتقل إلى النسخة المحلية
  }
  try {
    return knowledgeDir ? readDeviceKnowledgeKey(knowledgeDir) : readDeviceKnowledgeKey();
  } catch {
    return null;
  }
}

/**
 * Hint بالعربي: مفتاح حالة الأجهزة المتاح الآن: من الخزنة المفتوحة، وإلا من النسخة المحلية لمفتاح المعرفة. null إن لم يوجد.
 */
export function resolveDeviceStatusKey(vault: { dataKey: Buffer } | null | undefined, knowledgeDir?: string): Buffer | null {
  const kk = resolveKnowledgeKeyFor(vault, knowledgeDir);
  return kk ? deriveDeviceStatusKey(kk) : null;
}

export function deviceStatusFile(syncRoot: string, deviceId: string): string {
  return path.join(syncRoot, 'devices', `${toSafeFileName(deviceId, 'device')}.json`);
}

/**
 * Hint بالعربي: دالة كتابة ملف حالة هذا الجهاز. بالمفتاح: يُختم المحتوى كله.
 *               بلا مفتاح: يُحدَّث «آخر ظهور» الظاهر في الملف المختوم السابق (ولا يُكتب نص مكشوف أبداً).
 *               المخرجات: 'sealed' أو 'heartbeat' (آخر ظهور فقط) أو 'skipped' (لا مفتاح ولا ملف سابق).
 */
export function writeDeviceStatus(syncRoot: string, payload: DeviceStatusPayload, dsk: Buffer | null): 'sealed' | 'heartbeat' | 'skipped' {
  const file = deviceStatusFile(syncRoot, payload.deviceId);
  if (dsk) {
    const out: SealedStatusFile = {
      format: DEVICE_STATUS_FORMAT,
      version: 2,
      deviceId: payload.deviceId,
      lastSeenAt: payload.lastSeenAt,
      syncFormat: payload.syncFormat ?? 2,
      sealed: sealWithKey(JSON.stringify(payload), dsk),
    };
    writeFileAtomic(file, JSON.stringify(out, null, 2));
    return 'sealed';
  }
  const prev = readJsonFileSafe<SealedStatusFile | null>(file, null);
  if (prev && prev.format === DEVICE_STATUS_FORMAT && prev.version === 2 && prev.sealed) {
    writeFileAtomic(file, JSON.stringify({ ...prev, lastSeenAt: payload.lastSeenAt }, null, 2));
    return 'heartbeat';
  }
  // لا مفتاح ولا ملف مختوم سابق: لا نكتب شيئاً مكشوفاً (والملف النصي القديم، إن وُجد، يُستبدل عند أول مفتاح)
  return 'skipped';
}

/**
 * Hint بالعربي: دالة قراءة ملف حالة واحد (أي صيغة). null إن لم يكن ملف حالة.
 */
export function readDeviceStatusFile(file: string, dsk: Buffer | null): DeviceStatusRead | null {
  const raw = readJsonFileSafe<Record<string, unknown> | null>(file, null);
  if (!raw || typeof raw.deviceId !== 'string') return null;
  const base = { deviceId: raw.deviceId, lastSeenAt: typeof raw.lastSeenAt === 'string' ? raw.lastSeenAt : undefined, syncFormat: typeof raw.syncFormat === 'number' ? raw.syncFormat : undefined };
  if (raw.format === DEVICE_STATUS_FORMAT && raw.version === 2) {
    if (!dsk) return { ...base, source: 'locked', status: null };
    try {
      const status = JSON.parse(openWithKey(raw.sealed as SealedData, dsk).toString('utf-8')) as Partial<DeviceStatusPayload>;
      // المعرّف من الختم يجب أن يطابق الظاهر، وإلا فالملف منقول من جهاز آخر
      if (status.deviceId !== raw.deviceId) return { ...base, source: 'locked', status: null };
      return { ...base, source: 'sealed', status };
    } catch {
      return { ...base, source: 'locked', status: null };
    }
  }
  return { ...base, source: 'legacy', status: raw as Partial<DeviceStatusPayload> };
}

/**
 * Hint بالعربي: دالة قراءة ملفات حالة كل الأجهزة على مجلد المزامنة، الأحدث ظهوراً أولاً.
 */
export function readDeviceStatuses(syncRoot: string, dsk: Buffer | null): DeviceStatusRead[] {
  const dir = path.join(syncRoot, 'devices');
  if (!fs.existsSync(dir)) return [];
  const out: DeviceStatusRead[] = [];
  for (const name of fs.readdirSync(dir)) {
    if (!name.endsWith('.json')) continue;
    const d = readDeviceStatusFile(path.join(dir, name), dsk);
    if (d) out.push(d);
  }
  return out.sort((a, b) => String(b.lastSeenAt).localeCompare(String(a.lastSeenAt)));
}
