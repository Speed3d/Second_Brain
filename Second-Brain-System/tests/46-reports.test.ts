/**
 * ============================================================================
 * الملف: tests/46-reports.test.ts
 * القسم: Tests (الاختبارات الدائمة الموثقة — القانون الثامن)
 * Hint بالعربي: اختبارات التقارير (المرحلة 4.2، الإصدار 4.7.0، docs/12 القسم 4.2):
 *               - الفترات: اليوم، والأسبوع من الأحد، والشهر، والفترة السابقة للجدولة.
 *               - البناء من البيانات الفعلية: لكل رقم مصدره، والناقص مكتوب صراحة («المصروفات غير مسجلة بعد»)، والتوصيات بقواعد.
 *               - القالب الثابت الحتمي، والحفظ بمعرّف حتمي، ونسخة Obsidian الاختيارية، والحذف، والتحقق (لا رقم بلا مصدر).
 *               - الجدولة (بعد 8 صباحاً، والمستحق وحده، وتنبيه «جاهز»)، والمزامنة بلا تعارض للتقرير نفسه على جهازين، والمسارات.
 * ============================================================================
 */

import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { AddressInfo } from 'node:net';
import { loadSystemConfig, registerWatchedProject } from '../src/core/config-manager.ts';
import { handleEvent } from '../src/features/automation/alerts-service.ts';
import { startSecondBrainDesktopServer } from '../src/features/dashboard-app/desktop-server.ts';
import { resetSessionStateForTests } from '../src/features/dashboard-app/session-manager.ts';
import { isExpectedBackupEntry } from '../src/features/family-emergency/backup-service.ts';
import { deriveKnowledgeKey } from '../src/features/knowledge/knowledge-store.ts';
import type { KnowledgeNode } from '../src/features/knowledge/knowledge-types.ts';
import { buildReport, previousPeriodRef, reportPeriod, type ReportInputs } from '../src/features/reports/report-builder.ts';
import { deleteReport, dueScheduledReports, generateReport, listReports, readReportPrefs, runReportSchedule, saveReportPrefs } from '../src/features/reports/report-service.ts';
import { renderReportText } from '../src/features/reports/report-template.ts';
import { validateReport } from '../src/features/reports/report-types.ts';
import { isGeneratedProjectDoc } from '../src/features/sync/records.ts';
import { compareSemver, MIN_SYNC_APP_VERSION, runSyncCycle } from '../src/features/sync/multi-writer-sync.ts';
import type { SyncContext } from '../src/features/sync/sync-context.ts';
import { completeTask, saveGoal, saveTask } from '../src/features/tasks/task-service.ts';
import { deriveTaskKey, readTasks, resolveTasksDir } from '../src/features/tasks/task-store.ts';
import { createVault, unlockVault } from '../src/features/vault/vault-manager.ts';
import { postJson, rawRequest } from './06-security.test.ts';
import { ensureTestVault, writeFixtureFile } from './test-environment.ts';

const PASS = 'Reports-Sync-Test-Pass-01';
const TODAY = '2026-12-05'; // سبت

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

const local = (day: string, h = 10) => {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(y, m - 1, d, h, 0, 0);
};

/**
 * Hint بالعربي: دالة تشغيل اختبارات التقارير وإرجاع نتائج الفحص.
 */
export async function runReportsTests(): Promise<string[]> {
  const passedChecks: string[] = [];
  const base = path.join(loadSystemConfig().paths.rootDir, 'reports-sim');
  fs.mkdirSync(base, { recursive: true });
  resetSessionStateForTests();
  try {
    // ===================== 1. الفترات =====================
    assert.deepEqual([reportPeriod('daily', TODAY).from, reportPeriod('daily', TODAY).to], [TODAY, TODAY]);
    assert.deepEqual([reportPeriod('weekly', TODAY).from, reportPeriod('weekly', TODAY).to], ['2026-11-29', '2026-12-05'], 'الأسبوع من الأحد إلى السبت');
    assert.deepEqual([reportPeriod('weekly', '2026-11-29').from], ['2026-11-29'], 'الأحد أول أسبوعه');
    assert.deepEqual([reportPeriod('monthly', TODAY).from, reportPeriod('monthly', TODAY).to], ['2026-12-01', '2026-12-31']);
    assert.equal(reportPeriod('monthly', '2028-02-10').to, '2028-02-29', 'الشهر الكبيس');
    assert.equal(previousPeriodRef('daily', TODAY), '2026-12-04', 'أمس');
    assert.equal(reportPeriod('weekly', previousPeriodRef('weekly', '2026-12-06')).from, '2026-11-29', 'الأسبوع الماضي من يوم الأحد');
    assert.equal(reportPeriod('monthly', previousPeriodRef('monthly', '2027-01-01')).from, '2026-12-01', 'الشهر الماضي عبر السنة');
    assert.match(reportPeriod('daily', TODAY).labelAr, /^السبت 5 ديسمبر 2026$/);
    passedChecks.push('اختبار فترات التقارير (اليوم، والأسبوع من الأحد إلى السبت، والشهر والكبيس، والفترة السابقة للجدولة عبر السنة، والتسمية بالعربية) بنجاح.');

    // ===================== 2. البناء من البيانات =====================
    const real = ensureTestVault();
    const kk = deriveKnowledgeKey(unlockVault(real.masterPassword).dataKey);
    const tk = deriveTaskKey(kk);
    const dir = path.join(base, 'r1');
    const t1 = saveTask(tk, { title: 'تجديد النطاق', projectId: 'shop' }, dir, local(TODAY, 8), TODAY);
    completeTask(tk, t1.id, dir, local(TODAY, 9), TODAY);
    const t2 = saveTask(tk, { title: 'مراجعة يومية', recurrence: { kind: 'daily', every: 1 } }, dir, local('2026-12-03'), '2026-12-03');
    completeTask(tk, t2.id, dir, local(TODAY, 11), TODAY);
    saveTask(tk, { title: 'مهمة متأخرة', due: '2026-12-01', projectId: 'shop' }, dir, local('2026-11-30'), '2026-11-30');
    saveTask(tk, { title: 'مهمة اليوم', due: TODAY }, dir, local(TODAY), TODAY);
    saveGoal(tk, { title: 'إطلاق المتجر', level: 'month', period: '2026-12' }, dir, local(TODAY));
    handleEvent(tk, { type: 'project.changed', projectId: 'shop', projectName: 'متجر الورد', changes: ['commit جديد'] }, dir, local(TODAY, 12));
    handleEvent(tk, { type: 'sync.failed', reasonAr: 'x' }, dir, local(TODAY, 12));
    const decision = (id: string, day: string): KnowledgeNode => ({ id, type: 'decision', title: `قرار ${id}`, body: '', projectId: 'shop', source: 'manual', status: 'active', confidence: 'confirmed', createdAt: local(day).toISOString(), updatedAt: local(day).toISOString() });
    const inputs: ReportInputs = {
      tasks: readTasks(tk, dir),
      decisions: [decision('K-D1', TODAY), decision('K-D2', '2026-11-01')],
      projects: [
        { id: 'shop', name: 'متجر الورد', status: 'active', monthlyIncome: '500$' },
        { id: 'old', name: 'مشروع قديم', status: 'paused', monthlyIncome: '' },
      ],
      devices: null,
      syncConflicts: null,
      backupAgeDays: null,
      drillAgeDays: null,
    };
    const daily = buildReport('daily', TODAY, inputs, TODAY, local(TODAY, 13), 'Asus');
    const fig = (r: typeof daily, sec: string, key: string) => r.sections.find((s) => s.id === sec)!.figures.find((f) => f.key === key)?.value;
    assert.equal(daily.id, 'RP-daily-2026-12-05');
    assert.deepEqual([fig(daily, 'done', 'done'), fig(daily, 'done', 'recurring')], [2, 1], 'ما أُنجز اليوم من سجل الإنجازات');
    assert.equal(fig(daily, 'changes', 'projectsChanged'), 1, 'وما تغيّر من تنبيهات المراقب');
    assert.deepEqual([fig(daily, 'attention', 'overdue'), fig(daily, 'attention', 'dueToday'), fig(daily, 'attention', 'importantAlerts')], [1, 1, 1]);
    assert.ok(daily.sections.every((s) => s.figures.every((f) => f.sourceAr.length > 0)), 'لكل رقم مصدر');
    const att = daily.sections.find((s) => s.id === 'attention')!;
    assert.ok(att.missingAr.some((m) => m.includes('المزامنة')) && att.missingAr.some((m) => m.includes('نسخة احتياطية')), 'الناقص مكتوب صراحة');
    assert.equal(fig(daily, 'attention', 'syncConflicts'), undefined, 'ولا رقم مخترع لما لا بيانات عنه');
    const weekly = buildReport('weekly', TODAY, inputs, TODAY, local(TODAY, 13), 'Asus');
    assert.equal(fig(weekly, 'decisions', 'decisions'), 1, 'القرارات الجديدة في الفترة وحدها');
    assert.ok(weekly.sections.find((s) => s.id === 'progress')!.lines.some((l) => l.includes('متجر الورد: أُنجز 1، ومفتوح 1')));
    const monthly = buildReport('monthly', TODAY, inputs, TODAY, local(TODAY, 13), 'Asus');
    const income = monthly.sections.find((s) => s.id === 'income')!;
    assert.ok(income.missingAr.includes('المصروفات غير مسجلة بعد.'), 'قرار القائد: «المصروفات غير مسجلة بعد»');
    assert.ok(income.lines.includes('💰 متجر الورد: 500$') && income.lines.includes('💰 مشروع قديم: غير محدد بعد'));
    const recs = monthly.sections.find((s) => s.id === 'recommendations')!.lines.join(' | ');
    assert.ok(recs.includes('المتأخرة (1)') && recs.includes('نسخة احتياطية') && recs.includes('المتوقفة (1)') && recs.includes('تحت 50%'), 'توصيات بقواعد من الأرقام');
    assert.ok(monthly.sections.find((s) => s.id === 'stalled')!.lines.some((l) => l.includes('مشروع قديم (متوقف)')));
    passedChecks.push('اختبار بناء التقارير من البيانات (المنجز والمتكرر من سجل الإنجازات، والتغيّرات من تنبيهات المراقب، والمتأخر وما يخص اليوم والتنبيهات المهمة، ولكل رقم مصدر، والناقص مكتوب صراحة بلا رقم مخترع، والقرارات في فترتها، وتقدّم المشاريع، و«المصروفات غير مسجلة بعد»، والتوصيات والمتوقفة بقواعد) بنجاح.');

    // ===================== 3. القالب والحفظ =====================
    const text = renderReportText(daily);
    assert.equal(text, renderReportText({ ...daily }), 'القالب حتمي');
    assert.ok(text.startsWith('# 📊 التقرير اليومي — السبت 5 ديسمبر 2026'));
    assert.ok(text.includes('- **مهام أُنجزت:** 2') && text.includes('_المصادر: سجل الإنجازات._') && text.includes('بلا ذكاء'));
    const odir = path.join(base, 'obs');
    const dirs = { tasks: dir, knowledge: path.join(base, 'k'), obsidian: odir };
    const g1 = generateReport(tk, 'daily', TODAY, { inputs, dirs, now: local(TODAY, 13), today: TODAY, device: 'Asus' });
    assert.equal(g1.writtenBy, 'template');
    assert.equal(fs.existsSync(path.join(odir, '05-Reports', 'daily', `${TODAY}.md`)), false, 'لا نسخة Obsidian بلا طلب');
    saveReportPrefs(tk, { obsidian: true }, dir);
    const g2 = generateReport(tk, 'daily', TODAY, { inputs, dirs, now: local(TODAY, 14), today: TODAY, device: 'Asus' });
    assert.equal(g2.id, g1.id, 'الفترة نفسها معرّف واحد (يحلّ محل السابق)');
    assert.equal(listReports(tk, dir).length, 1);
    assert.ok(fs.readFileSync(path.join(odir, '05-Reports', 'daily', `${TODAY}.md`), 'utf8').startsWith('# 📊'), 'ونسخة Obsidian بالطلب');
    assert.throws(() => validateReport({ ...g1, sections: [{ id: 'x', titleAr: 'x', figures: [{ key: 'k', labelAr: 'x', value: 5, sourceAr: '' }], lines: [], missingAr: [] }] }), /بلا مصدر/, 'لا رقم بلا مصدر');
    assert.throws(() => validateReport({ ...g1, id: 'RP-weekly-2026-12-05' }), /لا يطابق/);
    assert.equal(deleteReport(tk, g1.id, dirs), true);
    assert.equal(fs.existsSync(path.join(odir, '05-Reports', 'daily', `${TODAY}.md`)), false, 'والحذف يحذف نسخة Obsidian');
    assert.ok(isExpectedBackupEntry('Second-Brain-System/data/tasks/reports/RP-weekly-2026-11-29.enc.json'), 'التقارير في النسخة');
    passedChecks.push('اختبار قالب التقارير وحفظها (حتمي بالعنوان والأرقام والمصادر وعبارة «بلا ذكاء»، والفترة نفسها معرّف واحد، ونسخة Obsidian بالطلب وحده وتُحذف مع التقرير، ولا رقم بلا مصدر، والمعرّف يطابق النوع، وفي النسخة) بنجاح.');

    // ===================== 4. الجدولة =====================
    const prefs = saveReportPrefs(tk, { schedule: { daily: true, monthly: true }, obsidian: false }, dir);
    assert.deepEqual(readReportPrefs(tk, dir).schedule, { daily: true, weekly: false, monthly: true });
    assert.deepEqual(dueScheduledReports(prefs, new Set(), local(TODAY, 7)), [], 'لا شيء قبل الثامنة');
    assert.deepEqual(dueScheduledReports(prefs, new Set(), local(TODAY, 9)), [{ kind: 'daily', ref: '2026-12-04' }, { kind: 'monthly', ref: '2026-11-30' }], 'أمس والشهر الماضي');
    assert.deepEqual(dueScheduledReports(prefs, new Set(['RP-daily-2026-12-04', 'RP-monthly-2026-11-01']), local(TODAY, 9)), [], 'ما وُلّد لا يُعاد');
    const made = runReportSchedule(tk, kk, dirs, local(TODAY, 9));
    assert.deepEqual(made.map((r) => r.id).sort(), ['RP-daily-2026-12-04', 'RP-monthly-2026-11-01']);
    const ready = [...readTasks(tk, dir).alerts.values()].filter((a) => a.ruleId === 'report-ready');
    assert.equal(ready.length, 2, 'وتنبيه «جاهز» لكل تقرير');
    assert.deepEqual(ready.map((a) => a.link?.view), ['reports', 'reports']);
    assert.deepEqual(runReportSchedule(tk, kk, dirs, local(TODAY, 10)), [], 'والدورة التالية لا تكرر');
    passedChecks.push('اختبار جدولة التقارير (التفضيلات، ولا شيء قبل الثامنة، وأمس والشهر الماضي للمفعّل وحده، وما وُلّد لا يُعاد، وتنبيه «جاهز» إلى صفحة التقارير) بنجاح.');

    // ===================== 5. المزامنة بلا تعارض =====================
    assert.ok(compareSemver(MIN_SYNC_APP_VERSION, '4.7.0') >= 0, 'الحد الأدنى للمزامنة 4.7.0');
    assert.ok(isGeneratedProjectDoc('task:report/RP-daily-2026-12-04') && isGeneratedProjectDoc('obs:05-Reports/daily/2026-12-04.md'), 'التقرير ونسخته وثيقتان مولّدتان');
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
    let clock = Date.parse('2026-12-05T12:00:00.000Z');
    const cycle = (ctx: SyncContext, v: typeof vA) => runSyncCycle(ctx, v, { now: (clock += 1000) });
    cycle(A, vA);
    cycle(B, vB);
    const empty: ReportInputs = { ...inputs, tasks: readTasks(tkS, path.join(A.dataDir, 'tasks')) };
    const dA = { tasks: path.join(A.dataDir, 'tasks'), knowledge: path.join(base, 'kA'), obsidian: A.obsidianDir };
    const dB = { tasks: path.join(B.dataDir, 'tasks'), knowledge: path.join(base, 'kB'), obsidian: B.obsidianDir };
    generateReport(tkS, 'weekly', TODAY, { inputs: empty, dirs: dA, now: local(TODAY, 9), today: TODAY, device: 'Asus' });
    generateReport(tkS, 'weekly', TODAY, { inputs: empty, dirs: dB, now: local(TODAY, 10), today: TODAY, device: 'Mac' });
    const c1 = cycle(A, vA);
    const c2 = cycle(B, vB);
    const c3 = cycle(A, vA);
    assert.equal(c1.conflicts + c2.conflicts + c3.conflicts, 0, 'التقرير نفسه على جهازين لا تعارض');
    assert.equal(readTasks(tkS, dA.tasks).reports.get('RP-weekly-2026-11-29')?.deviceName, 'Mac', 'والأحدث يبقى على الجهازين');
    passedChecks.push('اختبار مزامنة التقارير (الحد الأدنى 4.7.0، والتقرير ونسخته وثيقتان مولّدتان، والتقرير نفسه على جهازين بلا تعارض والأحدث يبقى) بنجاح.');

    // ===================== 6. المسارات =====================
    registerWatchedProject({ id: 'proj-r', name: 'مشروع التقارير', path: base, descriptionAr: '', wifeSummaryAr: '', monthlyIncome: '100$', billingNotes: '' });
    const server = await startSecondBrainDesktopServer(0);
    const port = (server.address() as AddressInfo).port;
    const get = async (p: string, cookie?: string) => {
      const r = await rawRequest(port, { path: p, headers: cookie ? { Cookie: cookie } : {} });
      return { status: r.status, body: r.body ? JSON.parse(r.body) : null };
    };
    try {
      assert.equal((await get('/api/reports/state')).status, 401);
      const famCookie = String((await postJson(port, '/api/vault/unlock', { key: real.emergencyKey })).headers['set-cookie'] ?? '').split(';')[0];
      assert.equal((await postJson(port, '/api/reports/generate', { kind: 'daily' }, famCookie)).status, 403, 'العائلة لا ترى التقارير');
      resetSessionStateForTests();
      const cookie = String((await postJson(port, '/api/vault/unlock', { key: real.masterPassword })).headers['set-cookie'] ?? '').split(';')[0];
      assert.equal((await postJson(port, '/api/reports/generate', { kind: 'yearly' }, cookie)).status, 400);
      assert.equal((await postJson(port, '/api/reports/generate', { kind: 'daily', day: '2026-13-01' }, cookie)).status, 400);
      const g = await postJson(port, '/api/reports/generate', { kind: 'monthly', day: TODAY }, cookie);
      assert.equal(g.status, 200, g.body);
      const id = JSON.parse(g.body).report.id as string;
      assert.equal(id, 'RP-monthly-2026-12-01');
      const st = (await get('/api/reports/state', cookie)).body as { reports: Array<Record<string, unknown>> };
      assert.ok(st.reports.some((r) => r.id === id) && st.reports.every((r) => !('textAr' in r) && !('sections' in r)), 'القائمة بلا نص التقارير');
      const v = (await get('/api/reports/view?id=' + id, cookie)).body as { report: { textAr: string } };
      assert.match(v.report.textAr, /💰 مشروع التقارير: 100\$/);
      assert.equal((await get('/api/reports/view?id=../x', cookie)).status, 400);
      const pr = await postJson(port, '/api/reports/prefs', { schedule: { weekly: true } }, cookie);
      assert.match(JSON.parse(pr.body).messageAr, /الأسبوعي/);
      assert.equal((await postJson(port, '/api/reports/delete', { id }, cookie)).status, 200);
      assert.equal((await postJson(port, '/api/reports/delete', { id }, cookie)).status, 404);
    } finally {
      resetSessionStateForTests();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
    passedChecks.push('اختبار مسارات التقارير (بلا جلسة 401 والعائلة 403، ورفض النوع واليوم غير الصالحين، والتوليد بمعرّف حتمي، والقائمة بلا النص، والعرض بالدخل المسجّل، والجدولة، والحذف) بنجاح.');
  } finally {
    resetSessionStateForTests();
    fs.rmSync(base, { recursive: true, force: true });
    fs.rmSync(resolveTasksDir(), { recursive: true, force: true });
  }
  return passedChecks;
}
