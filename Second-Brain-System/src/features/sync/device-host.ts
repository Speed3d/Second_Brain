/**
 * ============================================================================
 * الملف: src/features/sync/device-host.ts
 * القسم: Features -> Sync (كشف هوية جهاز منسوخة، الإصدار 5.6.3 — ISS-078)
 * Hint بالعربي: هوية الجهاز (data/device.json) تحمل اسم الحاسوب الذي أُنشئت عليه (host).
 *               إن نُسخ مجلد data\ إلى حاسوب آخر وشُغّل الخادم هناك، يظهر اختلاف الاسم فتتوقف المزامنة على النسخة،
 *               فلا يكتب حاسوبان بالهوية نفسها (حادثة ربط المكتبي، 2026-12-13).
 *               هوية قديمة بلا host تُختم باسم الحاسوب الحالي عند أول تشغيل لـ 5.6.3 (كل جهاز يختم ملفه هو).
 * ============================================================================
 */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { readJsonFileSafe, writeFileAtomic } from '../../shared/file-helpers.ts';

/** اسم الحاسوب بصيغة ثابتة: أحرف صغيرة، بلا نطاق (MacBook-M5.local ← macbook-m5) */
export function normalizeHost(name: string): string {
  return String(name || '').trim().split('.')[0].toLowerCase();
}

/**
 * Hint بالعربي: فحص هوية هذا الجهاز. copiedFrom = اسم الحاسوب الأصلي إن كانت الهوية منسوخة، و stamped إن خُتمت الآن.
 */
export function checkDeviceHost(dataDir: string, hostname: string = os.hostname()): { copiedFrom: string | null; stamped: boolean } {
  const file = path.join(dataDir, 'device.json');
  if (!fs.existsSync(file)) return { copiedFrom: null, stamped: false };
  const raw = readJsonFileSafe<Record<string, unknown> | null>(file, null);
  if (!raw || typeof raw.deviceId !== 'string') return { copiedFrom: null, stamped: false };
  const me = normalizeHost(hostname);
  if (typeof raw.host === 'string' && raw.host) {
    return normalizeHost(raw.host) === me ? { copiedFrom: null, stamped: false } : { copiedFrom: raw.host, stamped: false };
  }
  try {
    writeFileAtomic(file, JSON.stringify({ ...raw, host: me }, null, 2));
    return { copiedFrom: null, stamped: true };
  } catch {
    return { copiedFrom: null, stamped: false };
  }
}
