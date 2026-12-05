/**
 * ============================================================================
 * الملف: tests/45-os-notifications.test.ts
 * القسم: Tests (الاختبارات الدائمة الموثقة — القانون الثامن)
 * Hint بالعربي: اختبارات إشعارات النظام (المرحلة 4.1، الإصدار 4.6.1، قرار القائد 2026-12-06):
 *               - الأمر بلا حقن: النص في متغيّرات البيئة (Windows) أو معاملات (الماك و Linux)، لا داخل السكربت.
 *               - النص العام بلا أسماء ملفات ولا مشاريع ولا أسباب، والتنقية.
 *               - السياسة: المهم وحده، ولا «مراقبة»، والإطفاء، وساعات الهدوء (والالتفاف بعد منتصف الليل)، ومرة لكل قاعدة كل 6 ساعات.
 *               - عند الإطلاق نفسه (على جهاز الحدث، والخزنة مقفلة)، لا عند تفريغ المنتظر، ولا يعطّل الحدث.
 *               - الإعدادات وقيمها، ومسار «جرّب إشعاراً» للقائد وحده. لا إشعار حقيقي في الاختبار (مشغّل وهمي).
 * ============================================================================
 */

import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { AddressInfo } from 'node:net';
import { loadSystemConfig, readRawSettings, updateSystemSettings } from '../src/core/config-manager.ts';
import { emitAutomationEvent, flushAutomationEvents, resetAutomationEventsForTests, setAutomationHandler, setAutomationNotifier, type AutomationEvent } from '../src/features/automation/event-bus.ts';
import { NOTIFY_THROTTLE_HOURS, isQuietHour, maybeNotify, osTextFor, setNotifyPrefsCache } from '../src/features/automation/notify-policy.ts';
import { buildOsNotification, cleanNotifyText, sendOsNotification, setNotifyRunnerForTests, type OsNotifyCommand } from '../src/features/automation/os-notify.ts';
import { startSecondBrainDesktopServer } from '../src/features/dashboard-app/desktop-server.ts';
import { resetSessionStateForTests } from '../src/features/dashboard-app/session-manager.ts';
import { postJson } from './06-security.test.ts';
import { ensureTestVault } from './test-environment.ts';

const at = (y: number, mo: number, d: number, h: number) => new Date(y, mo - 1, d, h, 0, 0);

/**
 * Hint بالعربي: دالة تشغيل اختبارات إشعارات النظام وإرجاع نتائج الفحص.
 */
export async function runOsNotificationTests(): Promise<string[]> {
  const passedChecks: string[] = [];
  const stateFile = path.join(loadSystemConfig().paths.rootDir, 'Second-Brain-System', 'data', 'automation-notify.json');
  const original = readRawSettings().notifications;
  resetAutomationEventsForTests();
  try {
    // ===================== 1. الأمر بلا حقن =====================
    const evil = 'عنوان"; Remove-Item C:\\ -Recurse; $(calc) `whoami` \' & rm -rf /';
    const win = buildOsNotification(evil, 'نص', 'win32')!;
    assert.equal(win.cmd, 'powershell.exe');
    const script = win.args[win.args.length - 1];
    assert.ok(!script.includes('Remove-Item') && !script.includes('عنوان'), 'النص لا يدخل سكربت PowerShell');
    assert.ok(script.includes('$env:SB_NOTIFY_TITLE') && script.includes('SecurityElement]::Escape'), 'بل يُقرأ من البيئة ويُهرَّب لـ XML');
    assert.equal(win.env.SB_NOTIFY_TITLE, cleanNotifyText(evil));
    const mac = buildOsNotification(evil, 'نص', 'darwin')!;
    assert.equal(mac.cmd, '/usr/bin/osascript');
    assert.deepEqual(mac.args.slice(0, 6), ['-e', 'on run argv', '-e', 'display notification (item 2 of argv) with title (item 1 of argv)', '-e', 'end run'], 'السكربت ثابت');
    assert.deepEqual(mac.args.slice(6), [cleanNotifyText(evil), 'نص'], 'والنص معاملات');
    assert.deepEqual(buildOsNotification('أ', 'ب', 'linux')!.args, ['--app-name=Second Brain', 'أ', 'ب']);
    assert.equal(buildOsNotification('أ', 'ب', 'aix'), null);
    assert.equal(cleanNotifyText('سطر\nثانٍ\u202eمقلوب'), 'سطر ثانٍ مقلوب', 'بلا أسطر ولا رموز قلب الاتجاه');
    assert.equal(cleanNotifyText('x'.repeat(500)).length, 200);
    passedChecks.push('اختبار أمر إشعار النظام بلا حقن (النص في البيئة على Windows ويُهرَّب لـ XML، ومعاملات على الماك و Linux، والسكربت ثابت، ونظام غير مدعوم بلا أمر، والتنقية من الأسطر وقلب الاتجاه والطول) بنجاح.');

    // ===================== 2. النص العام =====================
    const secret = osTextFor({ type: 'secret.found', projectId: 'shop', projectName: 'متجر الورد السري', newFiles: 2, trackedByGit: 1 })!;
    assert.ok(!JSON.stringify(secret).includes('متجر') && !JSON.stringify(secret).includes('.env'), 'بلا اسم المشروع ولا الملف');
    assert.ok(!JSON.stringify(osTextFor({ type: 'sync.failed', reasonAr: 'C:\\Users\\سنان\\Drive لا يُقرأ' })).includes('Users'), 'بلا السبب التقني');
    assert.equal(osTextFor({ type: 'backup.overdue', ageDays: 9 })!.body, 'مرّ 9 أيام على آخر نسخة احتياطية.');
    assert.equal(osTextFor({ type: 'project.changed', projectId: 'p', projectName: 'p', changes: ['x'] }), null);
    assert.equal(osTextFor({ type: 'drill.overdue', ageDays: 40 }), null, 'التمرين لا يُشعَر به (تنبيه داخل البرنامج يكفي)');
    passedChecks.push('اختبار نص الإشعار العام (بلا اسم مشروع ولا ملف ولا سبب تقني، والأيام بصيغة عربية، وغير المهم والتمرين بلا إشعار) بنجاح.');

    // ===================== 3. السياسة =====================
    assert.deepEqual([isQuietHour(23, 23, 7), isQuietHour(2, 23, 7), isQuietHour(7, 23, 7), isQuietHour(12, 23, 7), isQuietHour(3, 1, 5), isQuietHour(6, 1, 5), isQuietHour(10, 22, 22)], [true, true, false, false, true, false, false], 'ساعات الهدوء والالتفاف بعد منتصف الليل');
    const sent: string[] = [];
    const send = async (t: string) => (sent.push(t), { ok: true });
    fs.rmSync(stateFile, { force: true });
    setNotifyPrefsCache(null);
    updateSystemSettings({ notifications: { enabled: true, quietStart: 23, quietEnd: 7 } });
    const sync: AutomationEvent = { type: 'sync.failed', reasonAr: 'x' };
    const backup: AutomationEvent = { type: 'backup.overdue', ageDays: 8 };
    assert.equal(maybeNotify({ type: 'project.changed', projectId: 'p', projectName: 'p', changes: ['x'] }, at(2026, 12, 6, 12), send), 'not-important');
    assert.equal(maybeNotify(sync, at(2026, 12, 6, 2), send), 'quiet', 'لا شيء في ساعات الهدوء');
    assert.equal(maybeNotify(sync, at(2026, 12, 6, 12), send), 'sent');
    assert.equal(maybeNotify({ type: 'sync.conflict', count: 1 }, at(2026, 12, 6, 13), send), 'throttled', 'القاعدة نفسها (المزامنة) مرة كل 6 ساعات');
    assert.equal(maybeNotify(backup, at(2026, 12, 6, 13), send), 'sent', 'وقاعدة أخرى تُرسل');
    assert.equal(maybeNotify(sync, at(2026, 12, 6, 12 + NOTIFY_THROTTLE_HOURS), send), 'sent', 'وبعد 6 ساعات يُرسل ثانية');
    setNotifyPrefsCache({ id: 'PF-automation', rules: { 'secret-found': 'watch' }, updatedAt: new Date().toISOString() });
    assert.equal(maybeNotify({ type: 'secret.found', projectId: 'p', projectName: 'p', newFiles: 1, trackedByGit: 0 }, at(2026, 12, 6, 14), send), 'watch', '«مراقبة» بلا إشعار');
    setNotifyPrefsCache(null);
    updateSystemSettings({ notifications: { enabled: false, quietStart: 23, quietEnd: 7 } });
    assert.equal(maybeNotify({ type: 'secret.found', projectId: 'p', projectName: 'p', newFiles: 1, trackedByGit: 0 }, at(2026, 12, 6, 14), send), 'disabled');
    assert.equal(sent.length, 3);
    passedChecks.push('اختبار سياسة الإشعار (المهم وحده، وساعات الهدوء، ومرة لكل قاعدة كل 6 ساعات وقاعدة أخرى تُرسل، و«مراقبة» والإطفاء بلا إشعار) بنجاح.');

    // ===================== 4. عند الإطلاق نفسه =====================
    resetAutomationEventsForTests();
    const notified: string[] = [];
    setAutomationNotifier((e) => notified.push(e.type));
    emitAutomationEvent(sync);
    assert.deepEqual(notified, ['sync.failed'], 'الإشعار عند الإطلاق والخزنة مقفلة (بلا معالج)');
    setAutomationHandler(() => true);
    assert.equal(flushAutomationEvents(), 1);
    assert.deepEqual(notified, ['sync.failed'], 'ولا إشعار ثانٍ عند تفريغ المنتظر');
    setAutomationNotifier(() => {
      throw new Error('boom');
    });
    let handled = 0;
    setAutomationHandler(() => (handled++, true));
    assert.doesNotThrow(() => emitAutomationEvent(backup));
    assert.equal(handled, 1, 'وفشل الإشعار لا يمنع التنبيه');
    resetAutomationEventsForTests();
    setNotifyRunnerForTests(async () => {
      throw new Error('powershell missing');
    });
    assert.deepEqual(await sendOsNotification('أ', 'ب', 'win32'), { ok: false, errorAr: 'powershell missing' }, 'الإرسال لا يرمي');
    assert.deepEqual(await sendOsNotification('أ', 'ب', 'aix'), { ok: false, errorAr: 'إشعارات هذا النظام غير مدعومة.' });
    passedChecks.push('اختبار توقيت الإشعار (عند الإطلاق نفسه والخزنة مقفلة، ولا يتكرر عند تفريغ المنتظر، وفشله لا يمنع التنبيه، والإرسال لا يرمي) بنجاح.');

    // ===================== 5. الإعدادات والمسار =====================
    updateSystemSettings({ notifications: { enabled: true, quietStart: 99, quietEnd: '7' as unknown as number } });
    assert.deepEqual(loadSystemConfig().notifications, { enabled: true, quietStart: 23, quietEnd: 7 }, 'قيمة غير صالحة تعود للافتراضي');
    const real = ensureTestVault();
    const commands: OsNotifyCommand[] = [];
    setNotifyRunnerForTests(async (c) => (commands.push(c), { ok: true }));
    const server = await startSecondBrainDesktopServer(0);
    const port = (server.address() as AddressInfo).port;
    try {
      assert.equal((await postJson(port, '/api/notifications/test', {})).status, 401);
      const famCookie = String((await postJson(port, '/api/vault/unlock', { key: real.emergencyKey })).headers['set-cookie'] ?? '').split(';')[0];
      assert.equal((await postJson(port, '/api/notifications/test', {}, famCookie)).status, 403, 'العائلة لا تجرّب');
      resetSessionStateForTests();
      const cookie = String((await postJson(port, '/api/vault/unlock', { key: real.masterPassword })).headers['set-cookie'] ?? '').split(';')[0];
      const r = await postJson(port, '/api/notifications/test', {}, cookie);
      assert.equal(r.status, 200, r.body);
      assert.match(JSON.parse(r.body).messageAr, /أُرسل إشعار تجريبي/);
      assert.equal(commands.length, 1, 'أمر واحد للنظام');
    } finally {
      resetSessionStateForTests();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
    passedChecks.push('اختبار إعدادات الإشعار ومساره (القيمة غير الصالحة تعود للافتراضي، و«جرّب إشعاراً» بلا جلسة 401 والعائلة 403 وللقائد أمر واحد) بنجاح.');
  } finally {
    setNotifyRunnerForTests(null);
    setNotifyPrefsCache(null);
    resetAutomationEventsForTests();
    updateSystemSettings({ notifications: original ?? { enabled: true, quietStart: 23, quietEnd: 7 } });
    fs.rmSync(stateFile, { force: true });
  }
  return passedChecks;
}
