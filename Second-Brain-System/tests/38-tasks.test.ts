/**
 * ============================================================================
 * الملف: tests/38-tasks.test.ts
 * القسم: Tests (الاختبارات الدائمة الموثقة — القانون الثامن)
 * Hint بالعربي: اختبارات المهام والأهداف وسجل الإنجازات (المرحلة 3.4، الإصدار 4.4.0، docs/12 القسم 3.4):
 *               - التكرار (يومي، وأسبوعي، وشهري بيوم الشهر الأصلي، وأيام محددة) والانتقال بعد اليوم.
 *               - المهام: التحقق، والإنجاز إلى سجل الإنجازات، والمتكررة إلى موعدها التالي، وإعادة الفتح، والحذف.
 *               - القوائم (المتأخرة، واليوم، وهذا الأسبوع، وتنتظر، ولاحقاً، وبلا موعد) والترتيب والملخص.
 *               - الأهداف (سنوي وشهري) ونسبة التقدّم، والحذف بلا حذف المهام.
 *               - التشفير والنسخ، والمزامنة بين جهازين، والمسارات للقائد وحده.
 * ============================================================================
 */

import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { AddressInfo } from 'node:net';
import { loadSystemConfig, registerWatchedProject } from '../src/core/config-manager.ts';
import { startSecondBrainDesktopServer } from '../src/features/dashboard-app/desktop-server.ts';
import { resetSessionStateForTests } from '../src/features/dashboard-app/session-manager.ts';
import { createEncryptedSystemBackup, isExpectedBackupEntry, openEncryptedBackup } from '../src/features/family-emergency/backup-service.ts';
import { deriveKnowledgeKey } from '../src/features/knowledge/knowledge-store.ts';
import { runSyncCycle, compareSemver, MIN_SYNC_APP_VERSION } from '../src/features/sync/multi-writer-sync.ts';
import type { SyncContext } from '../src/features/sync/sync-context.ts';
import { deriveTaskKey, listTaskFiles, readTasks, resolveTasksDir } from '../src/features/tasks/task-store.ts';
import { completeTask, deleteGoal, deleteTask, goalProgress, groupOf, groupTasks, reopenTask, saveGoal, saveTask, setTaskStatus, taskSummary } from '../src/features/tasks/task-service.ts';
import { advanceRecurring, isDay, nextOccurrence, weekdayOf } from '../src/features/tasks/task-types.ts';
import { dayAr, recurrenceAr } from '../src/features/dashboard-app/routes/task-routes.ts';
import { createVault, unlockVault } from '../src/features/vault/vault-manager.ts';
import { postJson, rawRequest } from './06-security.test.ts';
import { ensureTestVault, writeFixtureFile } from './test-environment.ts';

const PASS = 'Tasks-Sync-Test-Pass-01';
const TODAY = '2026-12-04'; // جمعة
const at = (iso: string) => new Date(iso);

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
 * Hint بالعربي: دالة تشغيل اختبارات المهام والأهداف وإرجاع نتائج الفحص.
 */
export async function runTasksTests(): Promise<string[]> {
  const passedChecks: string[] = [];
  const base = path.join(loadSystemConfig().paths.rootDir, 'tasks-sim');
  fs.mkdirSync(base, { recursive: true });
  resetSessionStateForTests();
  try {
    // ===================== 1. التكرار =====================
    assert.equal(weekdayOf(TODAY), 5, '2026-12-04 جمعة');
    assert.equal(nextOccurrence('2026-12-04', { kind: 'daily', every: 1 }), '2026-12-05');
    assert.equal(nextOccurrence('2026-12-04', { kind: 'daily', every: 3 }), '2026-12-07');
    assert.equal(nextOccurrence('2026-12-28', { kind: 'weekly', every: 1 }), '2027-01-04', 'عبر السنة');
    assert.equal(nextOccurrence('2026-01-31', { kind: 'monthly', every: 1, monthDay: 31 }), '2026-02-28', 'شهر قصير: آخره');
    assert.equal(nextOccurrence('2026-02-28', { kind: 'monthly', every: 1, monthDay: 31 }), '2026-03-31', 'ثم يعود إلى يومه الأصلي');
    assert.equal(nextOccurrence('2028-01-29', { kind: 'monthly', every: 1, monthDay: 29 }), '2028-02-29', 'سنة كبيسة');
    assert.equal(nextOccurrence('2026-11-15', { kind: 'monthly', every: 3, monthDay: 15 }), '2027-02-15', 'كل 3 أشهر عبر السنة');
    assert.equal(nextOccurrence('2026-12-03', { kind: 'weekdays', every: 1, days: [0, 4] }), '2026-12-06', 'الخميس ← الأحد');
    assert.equal(nextOccurrence('2026-12-06', { kind: 'weekdays', every: 1, days: [0, 4] }), '2026-12-10', 'الأحد ← الخميس');
    assert.equal(advanceRecurring('2026-11-28', { kind: 'daily', every: 1 }, TODAY), '2026-12-05', 'المتأخرة أياماً تنتقل إلى ما بعد اليوم (لا يتراكم المتأخر)');
    assert.equal(advanceRecurring('2026-12-10', { kind: 'weekly', every: 1 }, TODAY), '2026-12-17', 'المبكرة تنتقل موعداً واحداً');
    assert.equal(isDay('2026-02-29'), false);
    assert.equal(isDay('2028-02-29'), true);
    assert.equal(recurrenceAr({ kind: 'daily', every: 1 }), '🔁 كل يوم');
    assert.equal(recurrenceAr({ kind: 'weekly', every: 2 }), '🔁 كل أسبوعين');
    assert.equal(recurrenceAr({ kind: 'monthly', every: 3 }), '🔁 كل 3 أشهر');
    assert.equal(recurrenceAr({ kind: 'weekdays', every: 1, days: [0, 4] }), '🔁 كل الأحد والخميس');
    assert.equal(dayAr('2026-12-05'), 'السبت 5 ديسمبر', 'اليوم بالعربية في رسالة الإنجاز');
    passedChecks.push('اختبار التكرار (يومي وبفاصل، وأسبوعي عبر السنة، وشهري بيوم الشهر الأصلي بعد شهر قصير وفي السنة الكبيسة وعبر السنة، وأيام محددة، والمتأخرة تنتقل إلى ما بعد اليوم، والتواريخ غير الصالحة، والوصف بالعربية) بنجاح.');

    // ===================== 2. المهام وسجل الإنجازات =====================
    const real = ensureTestVault();
    const kk = deriveKnowledgeKey(unlockVault(real.masterPassword).dataKey);
    const tk = deriveTaskKey(kk);
    const dir = path.join(base, 't1');
    const now = at('2026-12-04T10:00:00.000Z');
    assert.throws(() => saveTask(tk, { title: '  ' }, dir, now, TODAY), /عنوان المهمة مطلوب/);
    assert.throws(() => saveTask(tk, { title: 'x', start: '2026-12-10', due: '2026-12-05' }, dir, now, TODAY), /البدء بعد الاستحقاق/);
    assert.throws(() => saveTask(tk, { title: 'x', due: '2026-13-01' }, dir, now, TODAY), /تاريخ غير صالح/);
    assert.throws(() => saveTask(tk, { title: 'x', status: 'done' }, dir, now, TODAY), /أنجزت/, '«منجزة» لا تُضبط بالحفظ');
    assert.throws(() => saveTask(tk, { title: 'x', goalId: 'GL-000000000000' }, dir, now, TODAY), /الهدف غير موجود/);
    assert.throws(() => saveTask(tk, { title: 'x', recurrence: { kind: 'weekdays', days: [] } }, dir, now, TODAY), /يوماً واحداً/);
    const once = saveTask(tk, { title: 'تجديد النطاق', due: '2026-12-10', priority: 'high' }, dir, now, TODAY);
    const daily = saveTask(tk, { title: 'مراجعة البريد', recurrence: { kind: 'daily', every: 1 } }, dir, now, TODAY);
    assert.equal(daily.due, TODAY, 'المتكررة بلا موعد تبدأ اليوم');
    const monthly = saveTask(tk, { title: 'فاتورة الخادم', due: '2026-01-31', recurrence: { kind: 'monthly', every: 1 } }, dir, now, TODAY);
    assert.equal(monthly.recurrence?.monthDay, 31, 'الشهرية تحفظ يوم شهرها');
    const gym = saveTask(tk, { title: 'النادي', recurrence: { kind: 'weekdays', days: [0, 3] } }, dir, now, TODAY);
    assert.equal(gym.due, '2026-12-06', 'أيام محددة: الموعد الأول على أحد أيامها (الأحد، لا الجمعة)');
    const secret = 'sk-ant-' + 'a1B2c3D4e5F6g7H8i9J0kLmN';
    assert.ok(!saveTask(tk, { title: 'المفتاح ' + secret }, dir, now, TODAY).title.includes(secret), 'الأسرار تُحذف من النص');

    const r1 = completeTask(tk, once.id, dir, at('2026-12-04T11:00:00.000Z'), TODAY);
    assert.equal(r1.task.status, 'done');
    assert.ok(r1.task.completedAt);
    assert.equal(r1.done.title, 'تجديد النطاق');
    assert.equal(r1.done.occurrence, '2026-12-10');
    assert.equal(r1.done.recurring, false);
    assert.throws(() => completeTask(tk, once.id, dir, now, TODAY), /أُنجزت/, 'لا إنجاز مرتين');
    const reopened = reopenTask(tk, once.id, dir, now);
    assert.equal(reopened.status, 'todo');
    assert.equal(reopened.completedAt, null);
    assert.equal(readTasks(tk, dir).done.size, 1, 'وإنجازها السابق يبقى في السجل');
    const r2 = completeTask(tk, daily.id, dir, now, TODAY);
    assert.equal(r2.task.status, 'todo', 'المتكررة تعود «للتنفيذ»');
    assert.equal(r2.task.due, '2026-12-05', 'وتنتقل إلى موعدها التالي');
    assert.equal(r2.task.doneCount, 1);
    assert.equal(r2.done.occurrence, TODAY, 'والإنجاز بموعد هذه المرة');
    assert.equal(r2.done.recurring, true);
    const r3 = completeTask(tk, monthly.id, dir, now, TODAY);
    assert.equal(r3.task.due, '2026-12-31', 'الشهرية المتأخرة منذ يناير تنتقل إلى 31 ديسمبر');
    assert.equal(setTaskStatus(tk, once.id, 'doing', dir, now).status, 'doing');
    assert.throws(() => setTaskStatus(tk, once.id, 'done', dir, now), /الحالة/);
    assert.equal(deleteTask(daily.id, dir), true);
    assert.equal(readTasks(tk, dir).tasks.has(daily.id), false);
    assert.equal([...readTasks(tk, dir).done.values()].filter((d) => d.taskId === daily.id).length, 1, 'حذف المهمة لا يحذف إنجازاتها');
    passedChecks.push('اختبار المهام وسجل الإنجازات (العنوان والتواريخ والأيام والهدف تُتحقق، و«منجزة» عبر الإنجاز وحده، والمتكررة بلا موعد تبدأ اليوم والشهرية تحفظ يومها وذات الأيام المحددة تبدأ على أحدها، والأسرار تُحذف، والإنجاز يُغلق ويُسجَّل مرة واحدة، وإعادة الفتح تُبقي السجل، والمتكررة إلى موعدها التالي بعد اليوم بعدد مراتها، والحالات، والحذف يُبقي الإنجازات) بنجاح.');

    // ===================== 3. القوائم =====================
    const dir2 = path.join(base, 't2');
    const mk = (title: string, extra: Record<string, unknown> = {}) => saveTask(tk, { title, ...extra }, dir2, now, TODAY);
    const late = mk('متأخرة', { due: '2026-12-01' });
    const today = mk('اليوم', { due: TODAY });
    const todayImportant = mk('اليوم المهمة', { due: TODAY, important: true });
    const todayHigh = mk('اليوم العالية', { due: TODAY, priority: 'high' });
    const week = mk('الأسبوع', { due: '2026-12-10' });
    const waiting = mk('تنتظر أحمد', { waitingFor: 'أحمد', due: '2026-12-09' });
    const lateWaiting = mk('تنتظر ومتأخرة', { waitingFor: 'سارة', due: '2026-12-02' });
    const later = mk('لاحقاً بالبدء', { start: '2026-12-20', due: '2026-12-30' });
    const farDue = mk('موعد بعيد', { due: '2027-03-01' });
    const nodue = mk('بلا موعد');
    const proj = mk('للمشروع', { projectId: 'p1' });
    const g = groupTasks(readTasks(tk, dir2), TODAY);
    const ids = (k: keyof typeof g) => g[k].map((t) => t.id);
    assert.deepEqual(ids('overdue').sort(), [late.id, lateWaiting.id].sort(), 'المتأخرة تتقدّم حتى على «تنتظر»');
    assert.deepEqual(ids('today'), [todayImportant.id, todayHigh.id, today.id], 'المهمة أولاً، ثم الأولوية');
    assert.deepEqual(ids('week'), [week.id]);
    assert.deepEqual(ids('waiting'), [waiting.id]);
    assert.deepEqual(ids('later').sort(), [later.id, farDue.id].sort());
    assert.deepEqual(ids('nodue').sort(), [nodue.id, proj.id].sort());
    assert.equal(groupOf({ ...today, status: 'waiting' }, TODAY), 'waiting', 'حالة «بانتظار» كذلك');
    assert.deepEqual(Object.values(groupTasks(readTasks(tk, dir2), TODAY, 'p1')).flat().map((t) => t.id), [proj.id], 'تصفية بالمشروع');
    completeTask(tk, week.id, dir2, now, TODAY);
    assert.equal(groupTasks(readTasks(tk, dir2), TODAY).week.length, 0, 'المنجزة خارج القوائم');
    assert.deepEqual(taskSummary(readTasks(tk, dir2), TODAY), { overdue: 2, today: 3, open: 10 });
    passedChecks.push('اختبار القوائم (المتأخرة تتقدّم حتى على «تنتظر»، واليوم بالمهمة ثم الأولوية، وهذا الأسبوع، وتنتظر شخصاً أو حالتها، ولاحقاً بالبدء أو الموعد البعيد، وبلا موعد، والتصفية بالمشروع، والمنجزة خارجها، والملخص) بنجاح.');

    // ===================== 4. الأهداف =====================
    const dir3 = path.join(base, 't3');
    const year = saveGoal(tk, { title: 'إطلاق Second Brain', level: 'year', period: '2026' }, dir3, now);
    assert.throws(() => saveGoal(tk, { title: 'x', level: 'year', period: '2026-01' }, dir3, now), /سنة/);
    assert.throws(() => saveGoal(tk, { title: 'x', level: 'month', period: '2027-01', parentId: year.id }, dir3, now), /خارج سنة/);
    assert.throws(() => saveGoal(tk, { title: 'x', level: 'year', period: '2026', parentId: year.id }, dir3, now), /الشهري وحده/);
    const month = saveGoal(tk, { title: 'المهام والأهداف', level: 'month', period: '2026-12', parentId: year.id }, dir3, now);
    const a = saveTask(tk, { title: 'المخزن', goalId: month.id }, dir3, now, TODAY);
    saveTask(tk, { title: 'الواجهة', goalId: month.id }, dir3, now, TODAY);
    saveTask(tk, { title: 'مراجعة يومية', goalId: month.id, recurrence: { kind: 'daily', every: 1 } }, dir3, now, TODAY);
    let data = readTasks(tk, dir3);
    assert.equal(goalProgress(data, month.id), 0);
    completeTask(tk, a.id, dir3, now, TODAY);
    data = readTasks(tk, dir3);
    assert.equal(goalProgress(data, month.id), 50, 'مهمة من اثنتين (والمتكررة لا تدخل النسبة)');
    assert.equal(goalProgress(data, year.id), 50, 'السنوي بمتوسط أهدافه الشهرية');
    saveGoal(tk, { id: month.id, status: 'done' }, dir3, now);
    assert.equal(goalProgress(readTasks(tk, dir3), year.id), 100, 'الشهري المتحقّق 100');
    assert.equal(deleteGoal(tk, year.id, dir3, now), true);
    data = readTasks(tk, dir3);
    assert.equal(data.goals.get(month.id)?.parentId, null, 'حذف السنوي يُبقي الشهري بلا أب');
    assert.equal(deleteGoal(tk, month.id, dir3, now), true);
    data = readTasks(tk, dir3);
    assert.equal(data.tasks.size, 3, 'ولا يحذف المهام');
    assert.ok([...data.tasks.values()].every((t) => t.goalId === null), 'بل يفكّ ربطها');
    passedChecks.push('اختبار الأهداف (الفترة حسب المستوى، والشهري تحت سنوي من سنته، ونسبة التقدّم بالمهام غير المتكررة وبمتوسط الأهداف الفرعية، والمتحقّق 100، والحذف يُبقي الأهداف الفرعية والمهام ويفكّ ربطها) بنجاح.');

    // ===================== 5. التشفير والنسخ =====================
    const realDir = resolveTasksDir();
    const t5 = saveTask(tk, { title: 'مهمة سرية الاسم', notes: 'ملاحظة خاصة' }, realDir, now, TODAY);
    completeTask(tk, t5.id, realDir, now, TODAY);
    saveGoal(tk, { title: 'هدف خاص', level: 'year', period: '2026' }, realDir, now);
    const files = listTaskFiles(realDir);
    assert.equal(files.length, 3);
    for (const f of files) {
      const raw = fs.readFileSync(f.file, 'utf8');
      for (const plain of ['مهمة سرية الاسم', 'ملاحظة خاصة', 'هدف خاص']) assert.ok(!raw.includes(plain), `لا نص مقروء في ${path.basename(f.file)}`);
    }
    assert.ok(!tk.equals(kk), 'مفتاح المهام غير مفتاح المعرفة');
    assert.equal(readTasks(kk, realDir).unreadable, 3, 'ولا يفتحها مفتاح المعرفة نفسه');
    assert.ok(isExpectedBackupEntry('Second-Brain-System/data/tasks/tasks/TS-0123456789ab.enc.json'));
    assert.ok(isExpectedBackupEntry('Second-Brain-System/data/tasks/done/AC-0123456789abcdef.enc.json'));
    assert.equal(isExpectedBackupEntry('Second-Brain-System/data/tasks/tasks/evil.cmd'), false);
    const full = openEncryptedBackup(createEncryptedSystemBackup(unlockVault(real.masterPassword), { outputDir: path.join(base, 'backups'), extraOutputDir: '' }).backupFilePath, real.masterPassword);
    assert.equal(Object.keys(full.filesMap).filter((k) => k.includes('/data/tasks/')).length, 3, 'المهام في النسخة الكاملة');
    const fam = openEncryptedBackup(createEncryptedSystemBackup(unlockVault(real.masterPassword), { outputDir: path.join(base, 'backups2'), extraOutputDir: '' }).backupFilePath, real.emergencyKey);
    assert.ok(!Object.keys(fam.filesMap).some((k) => k.includes('/data/tasks/')), 'ولا شيء منها في الجزء العائلي');
    passedChecks.push('اختبار تشفير المهام ونسخها (لا عنوان ولا ملاحظة مقروءة في ملفاتها، ومفتاحها غير مفتاح المعرفة ولا يفتحها هذا، والنسخة الكاملة تحملها والعائلية لا، ومسارات الاستعادة المسموحة فقط) بنجاح.');

    // ===================== 6. المزامنة بين جهازين =====================
    assert.ok(compareSemver(MIN_SYNC_APP_VERSION, '4.4.0') >= 0, 'الحد الأدنى للمزامنة 4.4.0 أو أعلى (نوع سجل جديد)');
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
    let clock = Date.parse('2026-12-04T12:00:00.000Z');
    const cycle = (ctx: SyncContext, v: typeof vA) => runSyncCycle(ctx, v, { now: (clock += 1000) });
    cycle(A, vA);
    cycle(B, vB);
    const dA = path.join(A.dataDir, 'tasks');
    const dB = path.join(B.dataDir, 'tasks');
    const synced = saveTask(tkS, { title: 'مهمة من اللابتوب', due: TODAY, recurrence: { kind: 'weekly', every: 1 } }, dA, now, TODAY);
    const goalS = saveGoal(tkS, { title: 'هدف مشترك', level: 'year', period: '2026' }, dA, now);
    cycle(A, vA);
    cycle(B, vB);
    let onB = readTasks(tkS, dB);
    assert.equal(onB.tasks.get(synced.id)?.title, 'مهمة من اللابتوب', 'المهمة وصلت إلى الماك');
    assert.equal(onB.goals.get(goalS.id)?.title, 'هدف مشترك', 'والهدف');
    completeTask(tkS, synced.id, dB, now, TODAY);
    cycle(B, vB);
    cycle(A, vA);
    const onA = readTasks(tkS, dA);
    assert.equal(onA.tasks.get(synced.id)?.due, '2026-12-11', 'الإنجاز على الماك نقل موعدها على اللابتوب');
    assert.equal([...onA.done.values()].filter((d) => d.taskId === synced.id).length, 1, 'وسجل الإنجاز وصل');
    deleteTask(synced.id, dA);
    cycle(A, vA);
    cycle(B, vB);
    onB = readTasks(tkS, dB);
    assert.equal(onB.tasks.has(synced.id), false, 'الحذف وصل');
    assert.equal(onB.done.size, 1, 'والإنجاز باقٍ');
    passedChecks.push('اختبار مزامنة المهام بين جهازين (الحد الأدنى 4.4.0، والمهمة المتكررة والهدف يصلان، والإنجاز على الجهاز الآخر ينقل الموعد ويصل سجله، والحذف يصل والإنجاز يبقى) بنجاح.');

    // ===================== 7. المسارات =====================
    registerWatchedProject({ id: 'proj-t', name: 'مشروع المهام', path: base, descriptionAr: '', wifeSummaryAr: '', monthlyIncome: '0', billingNotes: '' });
    const server = await startSecondBrainDesktopServer(0);
    const port = (server.address() as AddressInfo).port;
    try {
      const get = async (p: string, cookie?: string) => {
        const r = await rawRequest(port, { path: p, headers: cookie ? { Cookie: cookie } : {} });
        return { status: r.status, body: r.body ? JSON.parse(r.body) : null };
      };
      assert.equal((await get('/api/tasks/state')).status, 401);
      const famCookie = String((await postJson(port, '/api/vault/unlock', { key: real.emergencyKey })).headers['set-cookie'] ?? '').split(';')[0];
      assert.equal((await get('/api/tasks/state', famCookie)).status, 403, 'العائلة لا ترى المهام');
      assert.equal((await postJson(port, '/api/tasks/save', { title: 'x' }, famCookie)).status, 403);
      resetSessionStateForTests();
      const cookie = String((await postJson(port, '/api/vault/unlock', { key: real.masterPassword })).headers['set-cookie'] ?? '').split(';')[0];
      const created = await postJson(port, '/api/tasks/save', { title: 'من الواجهة', due: '2026-12-01', projectId: 'proj-t' }, cookie);
      assert.equal(created.status, 200, created.body);
      const id = JSON.parse(created.body).task.id as string;
      assert.equal((await postJson(port, '/api/tasks/save', { title: 'x', projectId: 'nope' }, cookie)).status, 400, 'المشروع من الرادار فقط');
      const st = (await get('/api/tasks/state?today=' + TODAY + '&project=proj-t', cookie)).body as { groups: Array<{ id: string; tasks: Array<{ id: string; projectName: string; group: string }> }>; summary: { overdue: number }; summaryAr: string };
      const overdue = st.groups.find((x) => x.id === 'overdue')!;
      assert.equal(overdue.tasks[0].id, id);
      assert.equal(overdue.tasks[0].projectName, 'مشروع المهام');
      assert.match(st.summaryAr, /متأخرة/);
      assert.equal((await get('/api/tasks/state?today=2026-02-30', cookie)).status, 400);
      assert.ok(((await get('/api/tasks/summary?today=' + TODAY, cookie)).body as { overdue: number }).overdue >= 1);
      assert.equal((await postJson(port, '/api/tasks/status', { id, status: 'doing' }, cookie)).status, 200);
      const done = await postJson(port, '/api/tasks/complete', { id }, cookie);
      assert.equal(done.status, 200, done.body);
      assert.match(JSON.parse(done.body).messageAr, /سجل الإنجازات/);
      assert.equal((await postJson(port, '/api/tasks/complete', { id }, cookie)).status, 400, 'لا إنجاز مرتين');
      assert.equal((await postJson(port, '/api/tasks/reopen', { id }, cookie)).status, 200);
      const ach = (await get('/api/tasks/achievements', cookie)).body as { items: Array<{ taskId: string; projectName: string }> };
      assert.ok(ach.items.some((x) => x.taskId === id && x.projectName === 'مشروع المهام'), 'سجل الإنجازات');
      const goal = await postJson(port, '/api/goals/save', { title: 'هدف من الواجهة', level: 'year', period: '2026' }, cookie);
      assert.equal(goal.status, 200, goal.body);
      const gid = JSON.parse(goal.body).goal.id as string;
      assert.equal((await postJson(port, '/api/tasks/save', { id, goalId: gid }, cookie)).status, 200);
      const st2 = (await get('/api/tasks/state?today=' + TODAY, cookie)).body as { goals: Array<{ id: string; progress: number; taskCount: number }> };
      assert.equal(st2.goals.find((x) => x.id === gid)!.taskCount, 1);
      assert.equal((await postJson(port, '/api/goals/delete', { id: gid }, cookie)).status, 200);
      assert.equal((await postJson(port, '/api/tasks/delete', { id }, cookie)).status, 200);
      assert.equal((await postJson(port, '/api/tasks/delete', { id }, cookie)).status, 404);
      assert.equal((await postJson(port, '/api/tasks/complete', { id: '../x' }, cookie)).status, 400);
    } finally {
      resetSessionStateForTests();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
    passedChecks.push('اختبار مسارات المهام (بلا جلسة 401 والعائلة 403، والإضافة بمشروع من الرادار، والقوائم بيوم محدد والمشروع واسمه، والملخص، والحالة، والإنجاز مرة واحدة وإعادة الفتح، وسجل الإنجازات، والأهداف وربط المهمة، والحذف، ورفض اليوم والمعرّف غير الصالحين) بنجاح.');
  } finally {
    resetSessionStateForTests();
    fs.rmSync(base, { recursive: true, force: true });
    fs.rmSync(resolveTasksDir(), { recursive: true, force: true });
  }
  return passedChecks;
}
