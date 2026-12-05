/**
 * ============================================================================
 * الملف: src/features/automation/os-notify.ts
 * القسم: Features -> Automation (إشعارات النظام، الإصدار 4.6.1 — docs/12 القسم 4.1)
 * Hint بالعربي: إرسال إشعار إلى نظام التشغيل، بلا أي حقن ممكن:
 *               - Windows 10/11: Toast عبر Windows PowerShell 5.1 (أنواع WinRT). النص لا يُكتب داخل السكربت أبداً: يمرّ
 *                 في متغيّرَي بيئة، ويُهرَّب لـ XML بـ SecurityElement::Escape. ومعرّف التطبيق معرّف PowerShell المسجّل
 *                 في النظام (فيظهر المصدر «Windows PowerShell»؛ اختصار البرنامج لا يسجّل معرّفاً خاصاً).
 *               - الماك: osascript بـ «on run argv»، والنص معاملات (argv) لا جزء من السكربت.
 *               - Linux: notify-send بمعاملين.
 *               spawn بلا shell، ومهلة 15 ثانية، ونافذة مخفية. والمشغّل قابل للاستبدال في الاختبارات (لا إشعار حقيقي فيها).
 * ============================================================================
 */

import { spawn } from 'node:child_process';

export interface OsNotifyCommand {
  cmd: string;
  args: string[];
  env: Record<string, string>;
}

export type NotifyRunner = (c: OsNotifyCommand) => Promise<{ ok: boolean; errorAr?: string }>;

const MAX_TEXT = 200;

/** نص آمن للعرض: بلا رموز تحكم، وسطر واحد، وبطول محدود */
export function cleanNotifyText(s: string): string {
  const t = s.replace(/[\u0000-\u001f\u007f‪-‮⁦-⁩]/g, ' ').replace(/\s+/g, ' ').trim();
  return t.length > MAX_TEXT ? t.slice(0, MAX_TEXT - 1) + '…' : t;
}

const WIN_SCRIPT = [
  '$ErrorActionPreference = "Stop"',
  '[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null',
  '[Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] | Out-Null',
  '$t = [Security.SecurityElement]::Escape($env:SB_NOTIFY_TITLE)',
  '$b = [Security.SecurityElement]::Escape($env:SB_NOTIFY_BODY)',
  '$x = New-Object Windows.Data.Xml.Dom.XmlDocument',
  '$x.LoadXml("<toast><visual><binding template=\'ToastGeneric\'><text>$t</text><text>$b</text></binding></visual></toast>")',
  '$id = "{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe"',
  '[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($id).Show([Windows.UI.Notifications.ToastNotification]::new($x))',
].join('; ');

/**
 * Hint بالعربي: بناء أمر الإشعار للنظام، أو null لنظام غير مدعوم. العنوان والنص لا يدخلان أي سكربت.
 */
export function buildOsNotification(title: string, body: string, platform: NodeJS.Platform = process.platform): OsNotifyCommand | null {
  const t = cleanNotifyText(title);
  const b = cleanNotifyText(body);
  if (platform === 'win32') {
    return { cmd: 'powershell.exe', args: ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-Command', WIN_SCRIPT], env: { SB_NOTIFY_TITLE: t, SB_NOTIFY_BODY: b } };
  }
  if (platform === 'darwin') {
    return { cmd: '/usr/bin/osascript', args: ['-e', 'on run argv', '-e', 'display notification (item 2 of argv) with title (item 1 of argv)', '-e', 'end run', t, b], env: {} };
  }
  if (platform === 'linux') return { cmd: 'notify-send', args: ['--app-name=Second Brain', t, b], env: {} };
  return null;
}

const defaultRunner: NotifyRunner = (c) =>
  new Promise((resolve) => {
    let done = false;
    const finish = (r: { ok: boolean; errorAr?: string }) => {
      if (!done) {
        done = true;
        resolve(r);
      }
    };
    try {
      const child = spawn(c.cmd, c.args, { env: { ...process.env, ...c.env }, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'], shell: false });
      let err = '';
      child.stderr?.on('data', (d: Buffer) => (err += d.toString('utf8').slice(0, 500)));
      const timer = setTimeout(() => {
        child.kill();
        finish({ ok: false, errorAr: 'انتهت مهلة إشعار النظام.' });
      }, 15_000);
      child.on('error', (e) => {
        clearTimeout(timer);
        finish({ ok: false, errorAr: `تعذر تشغيل أداة الإشعار: ${e.message}` });
      });
      child.on('close', (code) => {
        clearTimeout(timer);
        finish(code === 0 ? { ok: true } : { ok: false, errorAr: `فشل إشعار النظام (${code}): ${err.trim().slice(0, 200)}` });
      });
    } catch (e) {
      finish({ ok: false, errorAr: e instanceof Error ? e.message : String(e) });
    }
  });

let runner: NotifyRunner = defaultRunner;

export function setNotifyRunnerForTests(r: NotifyRunner | null): void {
  runner = r ?? defaultRunner;
}

/** إرسال إشعار للنظام. لا يرمي أبداً */
export async function sendOsNotification(title: string, body: string, platform: NodeJS.Platform = process.platform): Promise<{ ok: boolean; errorAr?: string }> {
  const c = buildOsNotification(title, body, platform);
  if (!c) return { ok: false, errorAr: 'إشعارات هذا النظام غير مدعومة.' };
  try {
    return await runner(c);
  } catch (e) {
    return { ok: false, errorAr: e instanceof Error ? e.message : String(e) };
  }
}
