/**
 * ============================================================================
 * الملف: tests/44-automation-alerts.test.ts
 * القسم: Tests (الاختبارات الدائمة الموثقة — القانون الثامن)
 * Hint بالعربي: اختبارات الأحداث والقواعد ومركز التنبيهات (المرحلة 4.1، الإصدار 4.6.0، docs/12 القسم 4.1):
 *               - القواعد السبع: الافتراضي «اقتراح»، والمستويات المتاحة لكل قاعدة، ولا «تلقائي»، والقائمة المقفلة.
 *               - كل حدث يصل إلى قاعدته بقالب ثابت (بلا ذكاء ولا أسماء ملفات حساسة)، والإجراء لمستوى «تنفيذ بموافقة» وحده.
 *               - جمع التكرار، و«مراقبة» مقروء، والقصّ. وناقل الأحداث: لا يرمي، وينتظر الخزنة، ويُفرَّغ.
 *               - أحداث المراقب، وفحص عمر النسخة والتمرين، وحالة المشروع، والمزامنة بين جهازين، والمسارات للقائد وحده.
 * ============================================================================
 */

import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { AddressInfo } from 'node:net';
import { loadSystemConfig, registerWatchedProject } from '../src/core/config-manager.ts';
import { validateAlert, validatePrefs } from '../src/features/automation/alert-types.ts';
import { MAX_ALERTS, checkBackupAge, handleEvent, readPrefs, recordAlert, saveRuleLevel, setAlertStatus, unreadCount } from '../src/features/automation/alerts-service.ts';
import { emitAutomationEvent, flushAutomationEvents, pendingAutomationEvents, resetAutomationEventsForTests, setAutomationHandler, type AutomationEvent } from '../src/features/automation/event-bus.ts';
import { DEFAULT_LEVEL, LOCKED_ACTION_KINDS, RULES, draftAlert, levelOf, setRuleLevel } from '../src/features/automation/rules-engine.ts';
import { startSecondBrainDesktopServer } from '../src/features/dashboard-app/desktop-server.ts';
import { resetSessionStateForTests } from '../src/features/dashboard-app/session-manager.ts';
import { isExpectedBackupEntry } from '../src/features/family-emergency/backup-service.ts';
import { deriveKnowledgeKey } from '../src/features/knowledge/knowledge-store.ts';
import { emitWatcherEvents } from '../src/features/project-indexer/project-watcher.ts';
import { compareSemver, MIN_SYNC_APP_VERSION, runSyncCycle } from '../src/features/sync/multi-writer-sync.ts';
import type { SyncContext } from '../src/features/sync/sync-context.ts';
import { deriveTaskKey, readTasks, resolveTasksDir } from '../src/features/tasks/task-store.ts';
import { createVault, unlockVault } from '../src/features/vault/vault-manager.ts';
import { postJson, rawRequest } from './06-security.test.ts';
import { ensureTestVault, writeFixtureFile } from './test-environment.ts';

const PASS = 'Automation-Test-Pass-01';

function makeSyncDevice(baseDir: string, name: string, syncRoot: string, vaultSource: string): SyncContext {
  const rootDir = path.join(baseDir, name);
  const dataDir = path.join(rootDir, 'Second-Brain-System', 'data');
  const vaultFile = path.join(dataDir, 'encrypted-vault', 'vault.aes256.json');
  fs.mkdirSync(path.dirname(vaultFile), { recursive: true });
  fs.copyFileSync(vaultSource, vaultFile);
  const ctx: SyncContext = {
    device: { deviceId: `id-${name}`, deviceName: name, platform: 'test' },
    syncRoot,
    rootDir,
    dataDir,
    vaultFile,
    obsidianDir: path.join(rootDir, 'Obsidian-Vault'),
    brandingPath: path.join(rootDir, 'config', 'branding.json'),
    settingsPath: path.join(rootDir, 'config', 'settings.json'),
  };
  writeFixtureFile(ctx.brandingPath, JSON.stringify({ appName: 'Second Brain' }));
  writeFixtureFile(ctx.settingsPath, JSON.stringify({ watchedProjects: [] }));
  fs.mkdirSync(ctx.obsidianDir, { recursive: true });
  return ctx;
}

/**
 * Hint بالعربي: دالة تشغيل اختبارات الأتمتة والتنبيهات وإرجاع نتائج الفحص.
 */
export async function runAutomationAlertsTests(): Promise<string[]> {
  const passedChecks: string[] = [];
  const base = path.join(loadSystemConfig().paths.rootDir, 'automation-sim');
  fs.mkdirSync(base, { recursive: true });
  resetSessionStateForTests();
  resetAutomationEventsForTests();
  try {
    // ===================== 1. القواعد =====================
    assert.equal(RULES.length, 8, 'القواعد السبع من ملف القائد، وقاعدة «مدير العمل» (5.6.0)');
    assert.equal(DEFAULT_LEVEL, 'suggest');
    assert.ok(RULES.every((r) => levelOf(r, null) === 'suggest'), 'كل قاعدة تبدأ «اقتراح»');
    assert.deepEqual(RULES.filter((r) => r.levels.includes('approve')).map((r) => r.id).sort(), ['backup-overdue', 'project-completed'], '«تنفيذ بموافقة» لمن له إجراء وحده');
    assert.throws(() => setRuleLevel(null, 'secret-found', 'approve'), /مستويات/, 'مستوى غير متاح للقاعدة');
    assert.throws(() => setRuleLevel(null, 'backup-overdue', 'auto'), /مستويات/, 'لا مستوى «تلقائي» أصلاً');
    assert.throws(() => setRuleLevel(null, 'nope', 'watch'), /غير معروفة/);
    assert.deepEqual(validatePrefs({ id: 'PF-automation', rules: { 'backup-overdue': 'auto', 'secret-found': 'watch', 'X!': 'watch' }, updatedAt: new Date().toISOString() }).rules, { 'secret-found': 'watch' }, '«تلقائي» المكتوب يدوياً في السجل يُسقط');
    assert.deepEqual([...LOCKED_ACTION_KINDS].sort(), ['delete', 'device-modify', 'publish']);
    assert.throws(() => validateAlert({ id: 'AL-0123456789ab', ruleId: 'x', event: 'x', level: 'approve', titleAr: 'x', link: null, action: { kind: 'delete', labelAr: 'x' }, status: 'unread', dedupeKey: 'x', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() }), /نوع الإجراء/, 'إجراء من القائمة المقفلة لا يُقبل في تنبيه');
    passedChecks.push('اختبار القواعد السبع (الافتراضي «اقتراح»، و«تنفيذ بموافقة» لمن له إجراء وحده، ولا مستوى «تلقائي» ولو كُتب يدوياً، والقائمة المقفلة لا تُقبل في تنبيه) بنجاح.');

    // ===================== 2. الأحداث إلى قواعدها =====================
    const approve = { id: 'PF-automation', rules: { 'backup-overdue': 'approve' as const, 'project-completed': 'approve' as const }, updatedAt: new Date().toISOString() };
    const ev: AutomationEvent[] = [
      { type: 'project.changed', projectId: 'p1', projectName: 'متجر الورد', changes: ['commit جديد `abc1234`: إصلاح'] },
      { type: 'secret.found', projectId: 'p1', projectName: 'متجر الورد', newFiles: 2, trackedByGit: 1 },
      { type: 'sync.failed', reasonAr: 'مجلد Drive غير متاح' },
      { type: 'sync.conflict', count: 3 },
      { type: 'backup.overdue', ageDays: 9 },
      { type: 'drill.overdue', ageDays: null },
      { type: 'project.completed', projectId: 'p1', projectName: 'متجر الورد' },
      { type: 'task.completed', taskId: 'TS-0123456789ab', title: 'نشر الصفحة', projectId: 'p1', projectName: 'متجر الورد' },
      { type: 'device.problem', deviceName: 'Desktop', problemAr: 'الكرت حار' },
    ];
    const rules = ev.map((e) => draftAlert(e, null)!.ruleId);
    assert.deepEqual(rules, ['project-changed', 'secret-found', 'sync-failed', 'sync-failed', 'backup-overdue', 'backup-overdue', 'project-completed', 'task-completed', 'device-problem'], 'كل حدث يصل إلى قاعدته');
    const secret = draftAlert(ev[1], null)!;
    assert.equal(secret.severity, 'danger', 'المرفوع على Git خطر');
    assert.ok(!secret.bodyAr.includes('`'), 'بلا أسماء ملفات حساسة');
    assert.equal(draftAlert(ev[3], null)!.bodyAr.startsWith('3 تعارضات بانتظار قرارك'), true, 'العدد بصيغة عربية');
    assert.match(draftAlert(ev[4], null)!.bodyAr, /9 أيام/);
    assert.equal(draftAlert(ev[4], null)!.action, null, 'لا إجراء بمستوى «اقتراح»');
    assert.equal(draftAlert(ev[4], approve)!.action?.kind, 'create-backup', 'والإجراء بمستوى «تنفيذ بموافقة»');
    assert.equal(draftAlert(ev[6], approve)!.action?.title, 'توثيق إصدار «متجر الورد»');
    assert.equal(draftAlert({ type: 'project.changed', projectId: 'p', projectName: 'p', changes: ['أول فحص للمشروع'] }, null), null, 'أول فحص ليس تغيّراً');
    assert.equal(draftAlert({ ...(ev[7] as Extract<AutomationEvent, { type: 'task.completed' }>), projectId: null }, null), null, 'مهمة بلا مشروع لا تنبيه لها');
    passedChecks.push('اختبار وصول الأحداث إلى قواعدها (تسعة أحداث إلى سبع قواعد، وقوالب ثابتة بأعداد عربية، وبلا أسماء ملفات حساسة، والإجراء بمستوى «تنفيذ بموافقة» وحده، وأول فحص ومهمة بلا مشروع بلا تنبيه) بنجاح.');

    // ===================== 3. التسجيل وجمع التكرار =====================
    const real = ensureTestVault();
    const kk = deriveKnowledgeKey(unlockVault(real.masterPassword).dataKey);
    const tk = deriveTaskKey(kk);
    const dir = path.join(base, 'a1');
    const t0 = new Date('2026-12-06T08:00:00.000Z');
    const a1 = handleEvent(tk, ev[2], dir, t0, 'Asus')!;
    const a2 = handleEvent(tk, { type: 'sync.failed', reasonAr: 'سبب آخر' }, dir, new Date('2026-12-06T09:00:00.000Z'), 'Asus')!;
    assert.equal(a2.id, a1.id, 'الحدث نفسه يُجمع في تنبيه واحد');
    assert.deepEqual([a2.count, a2.bodyAr], [2, 'السبب: سبب آخر']);
    setAlertStatus(tk, a1.id, 'read', dir, new Date('2026-12-06T09:30:00.000Z'));
    const a3 = handleEvent(tk, ev[2], dir, new Date('2026-12-06T20:00:00.000Z'), 'Asus')!;
    assert.notEqual(a3.id, a1.id, 'المقروء بعد نافذة التكرار: تنبيه جديد');
    const b1 = handleEvent(tk, ev[4], dir, t0)!;
    const b2 = handleEvent(tk, ev[4], dir, new Date('2026-12-09T08:00:00.000Z'))!;
    assert.equal(b2.id, b1.id, 'غير المقروء يُجمع فيه أياً كان عمره (لا تتراكم التذكيرات)');
    saveRuleLevel(tk, 'project-changed', 'watch', dir, t0);
    assert.equal(readPrefs(tk, dir)?.rules['project-changed'], 'watch');
    const w = handleEvent(tk, ev[0], dir, t0)!;
    assert.equal(w.status, 'read', '«مراقبة» يُسجَّل مقروءاً بلا شارة');
    assert.deepEqual(unreadCount(tk, dir), { unread: 2, important: 2 });
    assert.equal(setAlertStatus(tk, 'all', 'read', dir), 2);
    assert.throws(() => setAlertStatus(tk, 'AL-000000000000', 'read', dir), /غير موجود/);
    const dir2 = path.join(base, 'a2');
    for (let i = 0; i < MAX_ALERTS + 5; i++) {
      const r = recordAlert(tk, { ...draftAlert(ev[7], null)!, dedupeKey: `k${i}` }, dir2, new Date(t0.getTime() + i * 1000));
      if (i < MAX_ALERTS + 4) setAlertStatus(tk, r.id, 'read', dir2);
    }
    assert.equal(readTasks(tk, dir2).alerts.size, MAX_ALERTS, 'يُقصّ الأقدم المقروء فوق الحد');
    passedChecks.push('اختبار تسجيل التنبيهات (جمع الحدث نفسه بعدده وآخر نصه، والمقروء بعد النافذة جديد، وغير المقروء يجمع أياً كان عمره، و«مراقبة» مقروء، وعدد غير المقروء والمهم، وتعليم الكل، والقصّ فوق الحد) بنجاح.');

    // ===================== 4. ناقل الأحداث والمصادر =====================
    resetAutomationEventsForTests();
    emitAutomationEvent(ev[2]);
    assert.equal(pendingAutomationEvents(), 1, 'بلا معالج ينتظر الحدث');
    let locked = true;
    const handled: string[] = [];
    setAutomationHandler((e) => {
      if (locked) return false;
      handled.push(e.type);
      return true;
    });
    emitAutomationEvent(ev[3]);
    assert.equal(pendingAutomationEvents(), 2, 'والخزنة مقفلة ينتظر');
    setAutomationHandler(() => {
      throw new Error('boom');
    });
    assert.doesNotThrow(() => emitAutomationEvent(ev[4]), 'الإطلاق لا يرمي أبداً');
    setAutomationHandler((e) => (locked ? false : (handled.push(e.type), true)));
    locked = false;
    assert.equal(flushAutomationEvents(), 3);
    assert.deepEqual(handled, ['sync.failed', 'sync.conflict', 'backup.overdue'], 'بالترتيب عند فتح الخزنة');
    handled.length = 0;
    emitWatcherEvents([
      { id: 'p1', name: 'متجر الورد', critical: 2, secured: 1, trackedByGit: [], changes: ['ملفات حساسة جديدة: `.env`، `key.jks`.', '⚠️ ملفات حساسة أصبحت مرفوعة على Git: `.env`.'] },
      { id: 'p2', name: 'جديد', critical: 0, secured: 0, trackedByGit: [], changes: ['أول فحص للمشروع — التقنيات: (node)'] },
      { id: 'p3', name: 'هادئ', critical: 0, secured: 0, trackedByGit: [], changes: [] },
    ]);
    assert.deepEqual(handled, ['project.changed', 'secret.found'], 'المراقب: التغيّر والملف الحساس، لا أول فحص ولا الهادئ');
    let secretEv: AutomationEvent | null = null;
    setAutomationHandler((e) => ((secretEv = e.type === 'secret.found' ? e : secretEv), true));
    emitWatcherEvents([{ id: 'p1', name: 'متجر الورد', critical: 2, secured: 1, trackedByGit: [], changes: ['ملفات حساسة جديدة: `.env`، `key.jks`.', '⚠️ ملفات حساسة أصبحت مرفوعة على Git: `.env`.'] }]);
    assert.deepEqual(secretEv, { type: 'secret.found', projectId: 'p1', projectName: 'متجر الورد', newFiles: 2, trackedByGit: 1 }, 'الأعداد لا الأسماء');
    // فحص عمر النسخة والتمرين
    const backupsDir = loadSystemConfig().paths.encryptedBackupsDir;
    const seen: AutomationEvent[] = [];
    setAutomationHandler((e) => (seen.push(e), true));
    fs.rmSync(backupsDir, { recursive: true, force: true });
    checkBackupAge();
    assert.deepEqual(seen.map((e) => e.type), ['backup.overdue'], 'لا نسخة: تذكير بالنسخة، ولا تمرين بلا نسخة');
    fs.mkdirSync(backupsDir, { recursive: true });
    const old = path.join(backupsDir, 'Second-Brain-Backup-2026-11-01T00-00-00.enc.json');
    fs.writeFileSync(old, 'x');
    const tenDaysAgo = (Date.now() - 10 * 24 * 3600 * 1000) / 1000;
    fs.utimesSync(old, tenDaysAgo, tenDaysAgo);
    seen.length = 0;
    const ages = checkBackupAge();
    assert.equal(ages.backupDays, 10);
    assert.deepEqual(seen.map((e) => e.type), ['backup.overdue', 'drill.overdue'], 'نسخة قديمة وبلا تمرين');
    fs.utimesSync(old, Date.now() / 1000, Date.now() / 1000);
    seen.length = 0;
    checkBackupAge();
    assert.deepEqual(seen.map((e) => e.type), ['drill.overdue'], 'النسخة حديثة: التمرين وحده');
    fs.rmSync(backupsDir, { recursive: true, force: true });
    resetAutomationEventsForTests();
    passedChecks.push('اختبار ناقل الأحداث ومصادرها (ينتظر بلا معالج أو والخزنة مقفلة، ولا يرمي أبداً، ويُفرَّغ بالترتيب، والمراقب يطلق التغيّر والملف الحساس بأعداده لا أسمائه بلا أول فحص، وفحص عمر النسخة والتمرين بحدّيهما) بنجاح.');

    // ===================== 5. التشفير والمزامنة =====================
    assert.ok(isExpectedBackupEntry('Second-Brain-System/data/tasks/alerts/AL-0123456789ab.enc.json') && isExpectedBackupEntry('Second-Brain-System/data/tasks/prefs/PF-automation.enc.json'), 'التنبيهات والتفضيلات في النسخة');
    assert.ok(compareSemver(MIN_SYNC_APP_VERSION, '4.6.0') >= 0, 'الحد الأدنى للمزامنة 4.6.0');
    const syncRoot = path.join(base, 'Drive', 'Second-Brain-Sync');
    fs.mkdirSync(syncRoot, { recursive: true });
    const seed = path.join(base, 'seed', 'vault.aes256.json');
    fs.mkdirSync(path.dirname(seed), { recursive: true });
    createVault(PASS, seed);
    const A = makeSyncDevice(base, 'Asus', syncRoot, seed);
    const B = makeSyncDevice(base, 'Mac', syncRoot, seed);
    const vA = unlockVault(PASS, A.vaultFile);
    const vB = unlockVault(PASS, B.vaultFile);
    const tkS = deriveTaskKey(deriveKnowledgeKey(vA.dataKey));
    let clock = Date.parse('2026-12-06T12:00:00.000Z');
    const cycle = (ctx: SyncContext, v: typeof vA) => runSyncCycle(ctx, v, { now: (clock += 1000) });
    cycle(A, vA);
    cycle(B, vB);
    const dA = path.join(A.dataDir, 'tasks');
    const dB = path.join(B.dataDir, 'tasks');
    const fromMac = handleEvent(tkS, { type: 'sync.failed', reasonAr: 'Drive غير متاح' }, dB, new Date(), 'Mac')!;
    saveRuleLevel(tkS, 'backup-overdue', 'approve', dB);
    cycle(B, vB);
    cycle(A, vA);
    assert.equal(readTasks(tkS, dA).alerts.get(fromMac.id)?.deviceName, 'Mac', 'تنبيه الماك يصل إلى اللابتوب باسم جهازه');
    assert.equal(readPrefs(tkS, dA)?.rules['backup-overdue'], 'approve', 'وضبط القواعد واحد على الجهازين');
    setAlertStatus(tkS, fromMac.id, 'read', dA);
    cycle(A, vA);
    cycle(B, vB);
    assert.equal(readTasks(tkS, dB).alerts.get(fromMac.id)?.status, 'read', 'والقراءة تصل');
    passedChecks.push('اختبار مزامنة التنبيهات (في النسخة، والحد الأدنى 4.6.0، وتنبيه جهاز يصل إلى الآخر باسم جهازه، وضبط القواعد واحد، والقراءة تصل) بنجاح.');

    // ===================== 6. المسارات وحالة المشروع =====================
    registerWatchedProject({ id: 'proj-auto', name: 'مشروع الأتمتة', path: base, descriptionAr: '', wifeSummaryAr: '', monthlyIncome: '0', billingNotes: '' });
    const server = await startSecondBrainDesktopServer(0);
    const port = (server.address() as AddressInfo).port;
    const get = async (p: string, cookie?: string) => {
      const r = await rawRequest(port, { path: p, headers: cookie ? { Cookie: cookie } : {} });
      return { status: r.status, body: r.body ? JSON.parse(r.body) : null };
    };
    try {
      assert.equal((await get('/api/alerts/state')).status, 401);
      const famCookie = String((await postJson(port, '/api/vault/unlock', { key: real.emergencyKey })).headers['set-cookie'] ?? '').split(';')[0];
      assert.equal((await get('/api/alerts/count', famCookie)).status, 403, 'العائلة لا ترى التنبيهات');
      assert.equal((await postJson(port, '/api/automation/rules', { ruleId: 'secret-found', level: 'watch' }, famCookie)).status, 403);
      resetSessionStateForTests();
      const cookie = String((await postJson(port, '/api/vault/unlock', { key: real.masterPassword })).headers['set-cookie'] ?? '').split(';')[0];
      const rules = (await get('/api/automation/rules', cookie)).body as { rules: Array<{ id: string; level: string; levels: unknown[] }>; lockedAr: string };
      assert.equal(rules.rules.length, 8);
      assert.match(rules.lockedAr, /الحذف والنشر وتعديل الأجهزة/);
      assert.equal((await postJson(port, '/api/automation/rules', { ruleId: 'project-completed', level: 'approve' }, cookie)).status, 200);
      assert.equal((await postJson(port, '/api/automation/rules', { ruleId: 'secret-found', level: 'approve' }, cookie)).status, 400);
      // الأحداث من المسارات تصل إلى المعالج (كما في الخادم الحقيقي بـ startAutomation)
      const realTk = tk;
      setAutomationHandler((e, at) => (handleEvent(realTk, e, resolveTasksDir(), new Date(at), 'Asus'), true));
      assert.equal((await postJson(port, '/api/projects/proj-auto/update', { status: 'nope' }, cookie)).status, 400);
      const upd = await postJson(port, '/api/projects/proj-auto/update', { descriptionAr: 'x', wifeSummaryAr: '', monthlyIncome: '', billingNotes: '', summaryAr: '', status: 'completed' }, cookie);
      assert.equal(upd.status, 200, upd.body);
      assert.equal(loadSystemConfig().watchedProjects.find((p) => p.id === 'proj-auto')?.status, 'completed', 'الحالة محفوظة');
      const t = JSON.parse((await postJson(port, '/api/tasks/save', { title: 'مهمة الأتمتة', projectId: 'proj-auto' }, cookie)).body).task.id as string;
      await postJson(port, '/api/tasks/complete', { id: t }, cookie);
      const st = (await get('/api/alerts/state', cookie)).body as { alerts: Array<{ id: string; ruleId: string; action: { kind: string } | null; level: string }>; unread: number };
      const done = st.alerts.find((a) => a.ruleId === 'project-completed')!;
      assert.equal(done.action?.kind, 'create-task', '«اكتمل المشروع» بإجراء موافقة');
      assert.ok(st.alerts.some((a) => a.ruleId === 'task-completed'), 'وإنجاز مهمة المشروع تنبيه');
      const act = await postJson(port, '/api/alerts/act', { id: done.id }, cookie);
      assert.equal(act.status, 200, act.body);
      assert.match(JSON.parse(act.body).messageAr, /توثيق إصدار «مشروع الأتمتة»/);
      assert.equal((await postJson(port, '/api/alerts/act', { id: done.id }, cookie)).status, 400, 'لا تنفيذ مرتين');
      const plain = st.alerts.find((a) => a.ruleId === 'task-completed')!;
      assert.equal((await postJson(port, '/api/alerts/act', { id: plain.id }, cookie)).status, 400, 'لا إجراء بلا مستوى «تنفيذ بموافقة»');
      assert.equal((await postJson(port, '/api/alerts/dismiss', { id: plain.id }, cookie)).status, 200);
      assert.equal((await postJson(port, '/api/alerts/read', { id: 'all' }, cookie)).status, 200);
      assert.equal(((await get('/api/alerts/count', cookie)).body as { unread: number }).unread, 0);
      assert.equal((await postJson(port, '/api/alerts/read', { id: '../x' }, cookie)).status, 400);
      const keep = await postJson(port, '/api/projects/proj-auto/update', { descriptionAr: 'y', wifeSummaryAr: '', monthlyIncome: '', billingNotes: '', summaryAr: '' }, cookie);
      assert.equal(keep.status, 200);
      assert.equal(loadSystemConfig().watchedProjects.find((p) => p.id === 'proj-auto')?.status, 'completed', 'التعديل بلا حالة يُبقيها');
      await postJson(port, '/api/projects/proj-auto/update', { descriptionAr: 'y', wifeSummaryAr: '', monthlyIncome: '', billingNotes: '', summaryAr: '', status: 'active' }, cookie);
      assert.equal(loadSystemConfig().watchedProjects.find((p) => p.id === 'proj-auto')?.status, undefined, '«نشط» لا يُكتب');
    } finally {
      resetAutomationEventsForTests();
      resetSessionStateForTests();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
    passedChecks.push('اختبار مسارات التنبيهات وحالة المشروع (بلا جلسة 401 والعائلة 403، والقواعد ومستوياتها ورفض غير المتاح، وحالة المشروع وحفظها وبقاؤها و«نشط» لا يُكتب، و«اكتمل المشروع» وإنجاز مهمته تنبيهان، والتنفيذ بموافقة مرة واحدة ولمستواه وحده، والإخفاء والقراءة) بنجاح.');
  } finally {
    resetAutomationEventsForTests();
    resetSessionStateForTests();
    fs.rmSync(base, { recursive: true, force: true });
    fs.rmSync(resolveTasksDir(), { recursive: true, force: true });
  }
  return passedChecks;
}
