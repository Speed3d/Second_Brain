/**
 * ============================================================================
 * الملف: src/features/sync/device-host.ts
 * القسم: Features -> Sync (كشف هوية جهاز منسوخة، الإصدار 5.6.3 — ISS-078)
 * Hint بالعربي: هوية الجهاز (data/device.json) تحمل اسم الحاسوب الذي أُنشئت عليه (host).
 *               إن نُسخ مجلد data\ إلى حاسوب آخر وشُغّل الخادم هناك، يظهر اختلاف الاسم فتتوقف المزامنة على النسخة،
 *               فلا يكتب حاسوبان بالهوية نفسها (حادثة ربط المكتبي، 2026-12-13).
 *               هوية قديمة بلا host تُختم باسم الحاسوب الحالي عند أول تشغيل لـ 5.6.3 (كل جهاز يختم ملفه هو).
 *               5.6.4 → 5.6.5 (ISS-080): الماك قد يعطي اسم شبكة متغيّراً (عنوان IP مثل 192.168.1.5 فخُتم «192»).
 *               فعلى الماك يُؤخذ الاسم الثابت (scutil --get LocalHostName)، والاسم الذي هو عنوان شبكة لا يُختم
 *               ولا يُقارن، والختم الرقمي الخاطئ يُصحَّح تلقائياً.
 * ============================================================================
 */

import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { readJsonFileSafe, writeFileAtomic } from '../../shared/file-helpers.ts';

/** هل الاسم عنوان شبكة لا اسم حاسوب (192.168.1.5، أو ::1، أو ختم رقمي قديم مثل «192»)؟ */
export function isAddressLike(name: string): boolean {
  const n = String(name || '').trim();
  return /^\d+(\.\d+)*$/.test(n) || n.includes(':');
}

/** اسم الحاسوب بصيغة ثابتة: أحرف صغيرة، بلا نطاق (MacBook-M5.local ← macbook-m5). عنوان الشبكة ← '' (غير معروف) */
export function normalizeHost(name: string): string {
  if (isAddressLike(name)) return '';
  return String(name || '').trim().split('.')[0].toLowerCase();
}

let cachedName: string | null = null;

/** اسم هذا الحاسوب الثابت: على الماك LocalHostName (لا يتغيّر بالشبكة)، وغيره os.hostname() */
export function machineName(platform: NodeJS.Platform = process.platform): string {
  if (cachedName !== null) return cachedName;
  let name = os.hostname();
  if (platform === 'darwin') {
    try {
      const local = execFileSync('scutil', ['--get', 'LocalHostName'], { encoding: 'utf8', timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
      if (local) name = local;
    } catch {
      // بلا scutil: os.hostname()
    }
  }
  cachedName = name;
  return name;
}

/**
 * Hint بالعربي: فحص هوية هذا الجهاز. copiedFrom = اسم الحاسوب الأصلي إن كانت الهوية منسوخة، و stamped إن خُتمت الآن.
 */
export function checkDeviceHost(dataDir: string, hostname: string = machineName()): { copiedFrom: string | null; stamped: boolean } {
  const file = path.join(dataDir, 'device.json');
  if (!fs.existsSync(file)) return { copiedFrom: null, stamped: false };
  const raw = readJsonFileSafe<Record<string, unknown> | null>(file, null);
  if (!raw || typeof raw.deviceId !== 'string') return { copiedFrom: null, stamped: false };
  const me = normalizeHost(hostname);
  if (!me) return { copiedFrom: null, stamped: false }; // اسم هذا الحاسوب الآن عنوان شبكة: لا حكم
  if (typeof raw.host === 'string' && raw.host && !isAddressLike(raw.host)) {
    return normalizeHost(raw.host) === me ? { copiedFrom: null, stamped: false } : { copiedFrom: raw.host, stamped: false };
  }
  try {
    writeFileAtomic(file, JSON.stringify({ ...raw, host: me }, null, 2));
    return { copiedFrom: null, stamped: true };
  } catch {
    return { copiedFrom: null, stamped: false };
  }
}
