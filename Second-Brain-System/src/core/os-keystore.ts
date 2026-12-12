/**
 * ============================================================================
 * الملف: src/core/os-keystore.ts
 * القسم: Core (مخزن مفاتيح النظام، الإصدار 5.1.0 — docs/12 القسم 2.2، وقرار القائد 2026-12-12)
 * Hint بالعربي: يحفظ سراً صغيراً (مثل المفتاح الخاص لهذا الجهاز) بحماية نظام التشغيل، فلا يعمل إن نُسخ ملفه إلى جهاز آخر:
 *               - Windows: DPAPI لحساب المستخدم الحالي (ProtectedData، CurrentUser) عبر PowerShell، والناتج في
 *                 data/keystore/<الاسم>.dpapi. السر يمر عبر stdin لا سطر الأوامر.
 *               - macOS: Keychain عبر `security -i` (الأوامر من stdin، فلا يظهر السر في قائمة العمليات).
 *               - غيرهما، أو SECOND_BRAIN_KEYSTORE=file (للاختبارات): ملف بصلاحية 600، ويُذكر ذلك بصدق في الحالة.
 *               الأسماء محصورة بـ [a-z0-9-] حتى لا يدخل شيء غريب إلى الأوامر.
 * ============================================================================
 */

import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { removePathSync, writeFileAtomic } from '../shared/file-helpers.ts';

const NAME = /^[a-z0-9-]{3,80}$/;
const KEYCHAIN_SERVICE_PREFIX = 'second-brain-';
const KEYCHAIN_ACCOUNT = 'second-brain';

export type KeystoreBackend = 'dpapi' | 'keychain' | 'file';

/**
 * Hint بالعربي: الطريقة المستعملة على هذا الجهاز.
 */
export function keystoreBackend(platform: NodeJS.Platform = process.platform): KeystoreBackend {
  if (process.env.SECOND_BRAIN_KEYSTORE === 'file') return 'file';
  if (platform === 'win32') return 'dpapi';
  if (platform === 'darwin') return 'keychain';
  return 'file';
}

function checkName(name: string): void {
  if (!NAME.test(name)) throw new Error('اسم غير صالح في مخزن المفاتيح.');
}

function run(cmd: string, args: string[], input: string): { ok: boolean; stdout: string; stderr: string } {
  const r = spawnSync(cmd, args, { input, encoding: 'utf-8', windowsHide: true, timeout: 20000, maxBuffer: 1024 * 1024 });
  return { ok: r.status === 0 && !r.error, stdout: String(r.stdout ?? ''), stderr: String(r.stderr ?? r.error?.message ?? '') };
}

const PS = ['-NoProfile', '-NonInteractive', '-Command'];
const PS_PROTECT =
  "Add-Type -AssemblyName System.Security; $b=[Convert]::FromBase64String([Console]::In.ReadToEnd().Trim()); [Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Protect($b,$null,'CurrentUser'))";
const PS_UNPROTECT =
  "Add-Type -AssemblyName System.Security; $b=[Convert]::FromBase64String([Console]::In.ReadToEnd().Trim()); [Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Unprotect($b,$null,'CurrentUser'))";

function fileFor(dir: string, name: string, backend: KeystoreBackend): string {
  return path.join(dir, `${name}.${backend === 'dpapi' ? 'dpapi' : 'key'}`);
}

/**
 * Hint بالعربي: دالة حفظ سر (يستبدل القديم). dir مجلد ملفات DPAPI أو الملف البديل (data/keystore).
 */
export function keystoreSave(name: string, secret: Buffer, dir: string): void {
  checkName(name);
  const backend = keystoreBackend();
  if (backend === 'keychain') {
    const service = KEYCHAIN_SERVICE_PREFIX + name;
    const r = run('security', ['-i'], `add-generic-password -U -a ${KEYCHAIN_ACCOUNT} -s ${service} -w ${secret.toString('hex')}\n`);
    if (!r.ok || /error/i.test(r.stderr)) throw new Error(`تعذّر الحفظ في Keychain: ${r.stderr.trim().slice(0, 160) || 'خطأ غير معروف'}`);
    return;
  }
  fs.mkdirSync(dir, { recursive: true });
  if (backend === 'dpapi') {
    const r = run('powershell.exe', [...PS, PS_PROTECT], secret.toString('base64'));
    const out = r.stdout.trim();
    if (!r.ok || !/^[A-Za-z0-9+/=]{20,}$/.test(out)) throw new Error(`تعذّر الحفظ بـ DPAPI: ${r.stderr.trim().slice(0, 160) || 'خطأ غير معروف'}`);
    writeFileAtomic(fileFor(dir, name, backend), out);
    return;
  }
  const file = fileFor(dir, name, backend);
  writeFileAtomic(file, secret.toString('hex'));
  if (process.platform !== 'win32') fs.chmodSync(file, 0o600);
}

/**
 * Hint بالعربي: دالة قراءة سر. null إن لم يوجد أو تعذّر فكّه (ملف منسوخ من جهاز أو حساب آخر).
 */
export function keystoreRead(name: string, dir: string): Buffer | null {
  checkName(name);
  const backend = keystoreBackend();
  if (backend === 'keychain') {
    const r = run('security', ['find-generic-password', '-a', KEYCHAIN_ACCOUNT, '-s', KEYCHAIN_SERVICE_PREFIX + name, '-w'], '');
    const hex = r.stdout.trim();
    return r.ok && /^[a-f0-9]+$/.test(hex) && hex.length % 2 === 0 ? Buffer.from(hex, 'hex') : null;
  }
  const file = fileFor(dir, name, backend);
  if (!fs.existsSync(file)) return null;
  const stored = fs.readFileSync(file, 'utf-8').trim();
  if (backend === 'dpapi') {
    const r = run('powershell.exe', [...PS, PS_UNPROTECT], stored);
    const out = r.stdout.trim();
    return r.ok && /^[A-Za-z0-9+/=]+$/.test(out) && out.length > 0 ? Buffer.from(out, 'base64') : null;
  }
  return /^[a-f0-9]+$/.test(stored) && stored.length % 2 === 0 ? Buffer.from(stored, 'hex') : null;
}

/**
 * Hint بالعربي: دالة حذف سر (لا ترمي إن لم يوجد).
 */
export function keystoreDelete(name: string, dir: string): void {
  checkName(name);
  const backend = keystoreBackend();
  if (backend === 'keychain') {
    run('security', ['delete-generic-password', '-a', KEYCHAIN_ACCOUNT, '-s', KEYCHAIN_SERVICE_PREFIX + name], '');
    return;
  }
  removePathSync(fileFor(dir, name, backend), { force: true });
}
