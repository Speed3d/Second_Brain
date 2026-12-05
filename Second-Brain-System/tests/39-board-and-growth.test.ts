/**
 * ============================================================================
 * الملف: tests/39-board-and-growth.test.ts
 * القسم: Tests (الاختبارات الدائمة الموثقة — القانون الثامن)
 * Hint بالعربي: اختبارات لوحة Kanban والتطور الشخصي (المرحلة 3.4، الإصدار 4.4.1، docs/12 القسم 3.4):
 *               - اللوحة: الأعمدة الأربعة بالحالة، والتصفية بالمشروع، و«منجز» لآخر 14 يوماً، والنقل بين الأعمدة
 *                 (إلى «منجز» إنجاز حقيقي يُسجَّل، والمتكررة تعود «للتنفيذ» بموعدها التالي، ومن «منجز» إعادة فتح).
 *               - التطور: مجالات ومهارات بمستواها، والربط بالمهام والأهداف، والتمرّن من سجل الإنجازات، والحذف بلا حذف.
 *               - سجلات 4.4.0 بلا skillId تُقرأ، والتشفير والنسخ، والمزامنة بين جهازين، والمسارات للقائد وحده.
 * ============================================================================
 */

import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { AddressInfo } from 'node:net';
import { getSystemRootDir, loadSystemConfig, registerWatchedProject } from '../src/core/config-manager.ts';
import { startSecondBrainDesktopServer } from '../src/features/dashboard-app/desktop-server.ts';
import { resetSessionStateForTests } from '../src/features/dashboard-app/session-manager.ts';
import { isExpectedBackupEntry } from '../src/features/family-emergency/backup-service.ts';
import { deriveKnowledgeKey } from '../src/features/knowledge/knowledge-store.ts';
import { compareSemver, MIN_SYNC_APP_VERSION, runSyncCycle } from '../src/features/sync/multi-writer-sync.ts';
import type { SyncContext } from '../src/features/sync/sync-context.ts';
import { deriveTaskKey, listTaskFiles, readTasks, resolveTasksDir, sealTaskRecord } from '../src/features/tasks/task-store.ts';
import { boardColumns, completeTask, deleteGrowth, moveTask, saveGoal, saveGrowth, saveTask, skillStats } from '../src/features/tasks/task-service.ts';
import { levelDots } from '../src/features/dashboard-app/routes/task-routes.ts';
import { createVault, unlockVault } from '../src/features/vault/vault-manager.ts';
import { postJson, rawRequest } from './06-security.test.ts';
import { ensureTestVault, writeFixtureFile } from './test-environment.ts';

const PASS = 'Board-Growth-Test-Pass-01';
const TODAY = '2026-12-05'; // سبت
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
 * Hint بالعربي: دالة تشغيل اختبارات اللوحة والتطور الشخصي وإرجاع نتائج الفحص.
 */
export async function runBoardAndGrowthTests(): Promise<string[]> {
  const passedChecks: string[] = [];
  const base = path.join(loadSystemConfig().paths.rootDir, 'board-sim');
  fs.mkdirSync(base, { recursive: true });
  resetSessionStateForTests();
  try {
    const real = ensureTestVault();
    const kk = deriveKnowledgeKey(unlockVault(real.masterPassword).dataKey);
    const tk = deriveTaskKey(kk);
    const now = at('2026-12-05T10:00:00.000Z');

    // ===================== 1. لوحة Kanban =====================
    const dir = path.join(base, 'b1');
    const mk = (title: string, extra: Record<string, unknown> = {}) => saveTask(tk, { title, ...extra }, dir, now, TODAY);
    const a = mk('للتنفيذ عادية');
    const b = mk('للتنفيذ مهمة', { important: true });
    const c = mk('قيد العمل', { status: 'doing', projectId: 'p1' });
    const d = mk('بانتظار', { status: 'waiting' });
    const daily = mk('متكررة يومية', { recurrence: { kind: 'daily', every: 1 } });
    const old = mk('منجزة قديمة');
    completeTask(tk, old.id, dir, at('2026-11-01T10:00:00.000Z'), '2026-11-01');
    let cols = boardColumns(readTasks(tk, dir), TODAY);
    assert.deepEqual(cols.todo.map((t) => t.id).sort(), [a.id, b.id, daily.id].sort(), 'ثلاث بطاقات للتنفيذ');
    assert.equal(cols.todo[0].id, b.id, 'المهمة أولاً في العمود');
    assert.deepEqual(cols.doing.map((t) => t.id), [c.id]);
    assert.deepEqual(cols.waiting.map((t) => t.id), [d.id]);
    assert.equal(cols.done.length, 0, '«منجز» لآخر 14 يوماً فقط (القديمة في سجل الإنجازات)');
    assert.deepEqual(Object.values(boardColumns(readTasks(tk, dir), TODAY, 'p1')).flat().map((t) => t.id), [c.id], 'لوحة المشروع وحده');

    assert.throws(() => moveTask(tk, a.id, 'archive', dir, now, TODAY), /العمود/);
    assert.equal(moveTask(tk, a.id, 'doing', dir, now, TODAY).task.status, 'doing', 'للتنفيذ ← قيد العمل');
    const toDone = moveTask(tk, a.id, 'done', dir, now, TODAY);
    assert.equal(toDone.task.status, 'done', 'قيد العمل ← منجز');
    assert.ok(toDone.completed, 'والنقل إلى «منجز» إنجاز حقيقي');
    assert.equal([...readTasks(tk, dir).done.values()].filter((x) => x.taskId === a.id).length, 1, 'يُسجَّل في سجل الإنجازات');
    const back = moveTask(tk, a.id, 'waiting', dir, now, TODAY);
    assert.equal(back.task.status, 'waiting', 'منجز ← بانتظار: إعادة فتح ثم الحالة');
    assert.equal(back.task.completedAt, null);
    assert.equal([...readTasks(tk, dir).done.values()].filter((x) => x.taskId === a.id).length, 1, 'وإنجازها السابق يبقى');
    const rec = moveTask(tk, daily.id, 'done', dir, now, TODAY);
    assert.equal(rec.task.status, 'todo', 'المتكررة إلى «منجز» تعود «للتنفيذ»');
    assert.equal(rec.task.due, '2026-12-06', 'بموعدها التالي');
    assert.ok(rec.completed?.recurring);
    assert.equal(moveTask(tk, c.id, 'doing', dir, now, TODAY).completed, null, 'النقل إلى العمود نفسه لا يغيّر شيئاً');
    cols = boardColumns(readTasks(tk, dir), TODAY);
    assert.equal(cols.done.length, 0, 'لا منجز حديث بعد إعادة فتح الوحيدة');
    moveTask(tk, b.id, 'done', dir, now, TODAY);
    cols = boardColumns(readTasks(tk, dir), TODAY);
    assert.deepEqual(cols.done.map((t) => t.id), [b.id], 'المنجزة اليوم في العمود');
    passedChecks.push('اختبار لوحة Kanban (الأعمدة الأربعة بالحالة والمهم أولاً، ولوحة المشروع، و«منجز» لآخر 14 يوماً، والنقل إلى «منجز» إنجاز حقيقي يُسجَّل، ومنه إعادة فتح بلا حذف الإنجاز، والمتكررة تعود «للتنفيذ» بموعدها التالي، ورفض العمود غير المعروف) بنجاح.');

    // ===================== 2. التطور الشخصي =====================
    const dir2 = path.join(base, 'g1');
    const area = saveGrowth(tk, { kind: 'area', title: 'البرمجة' }, dir2, now);
    assert.equal(area.level, 0, 'المجال بلا مستوى');
    assert.throws(() => saveGrowth(tk, { kind: 'area', title: 'x', areaId: area.id }, dir2, now), /المجال لا يكون تحت مجال|غير صالح/);
    assert.throws(() => saveGrowth(tk, { kind: 'skill', title: 'x', level: 6 }, dir2, now), /من 0 إلى 5/);
    assert.throws(() => saveGrowth(tk, { kind: 'skill', title: 'x', areaId: 'GR-000000000000' }, dir2, now), /المجال غير موجود/);
    assert.throws(() => saveGrowth(tk, { kind: 'skill', title: '  ' }, dir2, now), /اسم المهارة مطلوب/);
    const ts = saveGrowth(tk, { kind: 'skill', title: 'TypeScript', areaId: area.id, level: 2, target: 4 }, dir2, now);
    assert.equal(ts.areaId, area.id);
    assert.throws(() => saveGrowth(tk, { kind: 'skill', title: 'x', areaId: ts.id }, dir2, now), /المجال غير موجود/, 'المهارة ليست مجالاً');
    assert.throws(() => saveGrowth(tk, { id: ts.id, kind: 'area' }, dir2, now), /لا يتغيّر/);
    assert.equal(saveGrowth(tk, { id: ts.id, level: 3 }, dir2, now).level, 3, 'رفع المستوى');
    assert.throws(() => saveTask(tk, { title: 'x', skillId: area.id }, dir2, now, TODAY), /بمهارة لا بمجال/);
    assert.throws(() => saveTask(tk, { title: 'x', skillId: 'GR-000000000000' }, dir2, now, TODAY), /المهارة غير موجودة/);
    const goal = saveGoal(tk, { title: 'إتقان الأنواع', level: 'year', period: '2026', skillId: ts.id }, dir2, now);
    const t1 = saveTask(tk, { title: 'درس الأنواع العامة', skillId: ts.id, goalId: goal.id }, dir2, now, TODAY);
    const t2 = saveTask(tk, { title: 'تمرين يومي', skillId: ts.id, recurrence: { kind: 'daily', every: 1 } }, dir2, now, TODAY);
    saveTask(tk, { title: 'مهمة مفتوحة', skillId: ts.id }, dir2, now, TODAY);
    let st = skillStats(readTasks(tk, dir2), ts.id, TODAY);
    assert.deepEqual([st.practice, st.openTasks, st.goals.length, st.goals[0].progress], [0, 3, 1, 0]);
    const c1 = completeTask(tk, t1.id, dir2, now, TODAY);
    assert.equal(c1.done.skillId, ts.id, 'الإنجاز يحمل المهارة');
    completeTask(tk, t2.id, dir2, now, TODAY);
    completeTask(tk, t2.id, dir2, at('2026-10-01T10:00:00.000Z'), TODAY);
    st = skillStats(readTasks(tk, dir2), ts.id, TODAY);
    assert.equal(st.practice, 3, 'التمرّن = إنجازات المهارة كلها (والمتكررة كل مرة)');
    assert.equal(st.practice30, 2, 'وفي آخر 30 يوماً');
    assert.equal(st.lastPracticed, now.toISOString());
    assert.equal(st.openTasks, 2);
    assert.equal(st.goals[0].progress, 100, 'هدف المهارة بتقدّمه');
    assert.equal(levelDots(3), '●●●○○');
    assert.equal(deleteGrowth(tk, area.id, dir2, now), true);
    let data = readTasks(tk, dir2);
    assert.equal(data.growth.get(ts.id)?.areaId, null, 'حذف المجال يُبقي مهاراته بلا مجال');
    assert.equal(deleteGrowth(tk, ts.id, dir2, now), true);
    data = readTasks(tk, dir2);
    assert.equal(data.tasks.size, 3, 'حذف المهارة لا يحذف مهامها');
    assert.ok([...data.tasks.values()].every((t) => t.skillId === null), 'بل يفكّ ربطها');
    assert.ok([...data.goals.values()].every((g) => g.skillId === null), 'والأهداف');
    assert.equal(data.done.size, 3, 'والإنجازات تبقى');
    assert.ok([...data.done.values()].every((x) => x.skillId === null), 'بلا مهارة');
    passedChecks.push('اختبار التطور الشخصي (المجال بلا مستوى ولا أب، والمهارة تحت مجال موجود بمستوى 0–5، والنوع لا يتغيّر، والمهمة والهدف يرتبطان بمهارة لا بمجال، والإنجاز يحمل المهارة، والتمرّن كله وفي 30 يوماً وآخره، والمهام المفتوحة، وتقدّم هدفها، والحذف يفكّ الربط ولا يحذف مهاماً ولا أهدافاً ولا إنجازات) بنجاح.');

    // ===================== 3. التوافق والتشفير والنسخ =====================
    const dir3 = path.join(base, 'c1');
    const legacy = { id: 'TS-0123456789ab', title: 'من 4.4.0', notes: '', status: 'todo', priority: 'normal', important: false, start: null, due: null, recurrence: null, waitingFor: '', projectId: null, goalId: null, decisionId: null, doneCount: 0, lastDoneAt: null, completedAt: null, createdAt: now.toISOString(), updatedAt: now.toISOString() };
    fs.mkdirSync(path.join(dir3, 'tasks'), { recursive: true });
    fs.writeFileSync(path.join(dir3, 'tasks', 'TS-0123456789ab.enc.json'), sealTaskRecord(tk, legacy as never));
    const legacyRead = readTasks(tk, dir3);
    assert.equal(legacyRead.unreadable, 0, 'مهمة 4.4.0 بلا skillId تُقرأ');
    assert.equal(legacyRead.tasks.get('TS-0123456789ab')?.skillId, null);
    const realDir = resolveTasksDir();
    saveGrowth(tk, { kind: 'skill', title: 'مهارة سرية الاسم', notes: 'ملاحظة نمو خاصة' }, realDir, now);
    const files = listTaskFiles(realDir).filter((f) => f.kind === 'growth');
    assert.equal(files.length, 1);
    assert.match(path.relative(realDir, files[0].file).replace(/\\/g, '/'), /^growth\/GR-[a-f0-9]{12}\.enc\.json$/);
    const raw = fs.readFileSync(files[0].file, 'utf8');
    assert.ok(!raw.includes('مهارة سرية الاسم') && !raw.includes('ملاحظة نمو خاصة'), 'لا نص مقروء');
    assert.equal(readTasks(kk, realDir).unreadable >= 1, true, 'ولا يفتحها مفتاح المعرفة');
    assert.ok(isExpectedBackupEntry('Second-Brain-System/data/tasks/growth/GR-0123456789ab.enc.json'), 'عُقد التطور في النسخة');
    assert.equal(isExpectedBackupEntry('Second-Brain-System/data/tasks/growth/evil.cmd'), false);
    fs.rmSync(realDir, { recursive: true, force: true });
    passedChecks.push('اختبار توافق التطور وتشفيره (سجلات 4.4.0 بلا مهارة تُقرأ، وعقدة التطور ملف مختوم في growth بلا نص مقروء ولا يفتحه مفتاح المعرفة، ومسارها مسموح في النسخة وحده) بنجاح.');

    // ===================== 4. المزامنة بين جهازين =====================
    assert.ok(compareSemver(MIN_SYNC_APP_VERSION, '4.4.1') >= 0, 'الحد الأدنى للمزامنة 4.4.1 (نوع فرعي جديد وحقل skillId)');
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
    const dA = path.join(A.dataDir, 'tasks');
    const dB = path.join(B.dataDir, 'tasks');
    const areaS = saveGrowth(tkS, { kind: 'area', title: 'اللغات' }, dA, now);
    const skillS = saveGrowth(tkS, { kind: 'skill', title: 'الإنجليزية', areaId: areaS.id, level: 3 }, dA, now);
    const taskS = saveTask(tkS, { title: 'قراءة مقال', skillId: skillS.id }, dA, now, TODAY);
    cycle(A, vA);
    cycle(B, vB);
    let onB = readTasks(tkS, dB);
    assert.equal(onB.growth.get(skillS.id)?.areaId, areaS.id, 'المهارة ومجالها وصلا إلى الماك');
    assert.equal(onB.tasks.get(taskS.id)?.skillId, skillS.id, 'والمهمة بمهارتها');
    moveTask(tkS, taskS.id, 'done', dB, now, TODAY);
    saveGrowth(tkS, { id: skillS.id, level: 4 }, dB, now);
    cycle(B, vB);
    cycle(A, vA);
    const onA = readTasks(tkS, dA);
    assert.equal(onA.growth.get(skillS.id)?.level, 4, 'رفع المستوى على الماك وصل');
    assert.equal(skillStats(onA, skillS.id, TODAY).practice, 1, 'والتمرّن من اللوحة على الماك وصل');
    deleteGrowth(tkS, skillS.id, dA, now);
    cycle(A, vA);
    cycle(B, vB);
    onB = readTasks(tkS, dB);
    assert.equal(onB.growth.has(skillS.id), false, 'الحذف وصل');
    assert.equal(onB.tasks.get(taskS.id)?.skillId, null, 'وفكّ الربط وصل');
    passedChecks.push('اختبار مزامنة التطور بين جهازين (الحد الأدنى 4.4.1، والمجال والمهارة والمهمة المرتبطة تصل، والنقل إلى «منجز» ورفع المستوى على الجهاز الآخر يصلان، والحذف وفكّ الربط يصلان) بنجاح.');

    // ===================== 5. المسارات =====================
    registerWatchedProject({ id: 'proj-b', name: 'مشروع اللوحة', path: base, descriptionAr: '', wifeSummaryAr: '', monthlyIncome: '0', billingNotes: '' });
    const server = await startSecondBrainDesktopServer(0);
    const port = (server.address() as AddressInfo).port;
    try {
      const get = async (p: string, cookie?: string) => {
        const r = await rawRequest(port, { path: p, headers: cookie ? { Cookie: cookie } : {} });
        return { status: r.status, body: r.body ? JSON.parse(r.body) : null };
      };
      assert.equal((await get('/api/tasks/board')).status, 401);
      assert.equal((await get('/api/growth/state')).status, 401);
      const famCookie = String((await postJson(port, '/api/vault/unlock', { key: real.emergencyKey })).headers['set-cookie'] ?? '').split(';')[0];
      assert.equal((await get('/api/tasks/board', famCookie)).status, 403, 'العائلة لا ترى اللوحة');
      assert.equal((await get('/api/growth/state', famCookie)).status, 403, 'ولا التطور');
      assert.equal((await postJson(port, '/api/tasks/move', { id: 'TS-0123456789ab', to: 'done' }, famCookie)).status, 403);
      assert.equal((await postJson(port, '/api/growth/save', { kind: 'area', title: 'x' }, famCookie)).status, 403);
      resetSessionStateForTests();
      const cookie = String((await postJson(port, '/api/vault/unlock', { key: real.masterPassword })).headers['set-cookie'] ?? '').split(';')[0];
      const skill = await postJson(port, '/api/growth/save', { kind: 'skill', title: 'التصميم', level: 1, target: 3 }, cookie);
      assert.equal(skill.status, 200, skill.body);
      const sid = JSON.parse(skill.body).node.id as string;
      const created = await postJson(port, '/api/tasks/save', { title: 'بطاقة اللوحة', projectId: 'proj-b', skillId: sid }, cookie);
      assert.equal(created.status, 200, created.body);
      const id = JSON.parse(created.body).task.id as string;
      const board = (await get('/api/tasks/board?project=proj-b&today=' + TODAY, cookie)).body as { columns: Array<{ id: string; labelAr: string; tasks: Array<{ id: string; skillTitle: string; projectName: string }> }> };
      assert.deepEqual(board.columns.map((c) => c.id), ['todo', 'doing', 'waiting', 'done']);
      const card = board.columns[0].tasks.find((t) => t.id === id)!;
      assert.equal(card.skillTitle, 'التصميم');
      assert.equal(card.projectName, 'مشروع اللوحة');
      const mv = await postJson(port, '/api/tasks/move', { id, to: 'doing' }, cookie);
      assert.equal(mv.status, 200, mv.body);
      assert.match(JSON.parse(mv.body).messageAr, /قيد العمل/);
      const fin = await postJson(port, '/api/tasks/move', { id, to: 'done' }, cookie);
      assert.match(JSON.parse(fin.body).messageAr, /سجل الإنجازات/);
      assert.equal((await postJson(port, '/api/tasks/move', { id, to: 'nope' }, cookie)).status, 400);
      assert.equal((await postJson(port, '/api/tasks/move', { id: '../x', to: 'done' }, cookie)).status, 400);
      const growth = (await get('/api/growth/state?today=' + TODAY, cookie)).body as { skills: Array<{ id: string; practice: number; levelAr: string; progress: number }>; summaryAr: string };
      const g = growth.skills.find((s) => s.id === sid)!;
      assert.equal(g.practice, 1, 'الإنجاز من اللوحة تمرّن للمهارة');
      assert.equal(g.levelAr, '●○○○○');
      assert.equal(g.progress, 33, 'المستوى من المستهدف');
      assert.match(growth.summaryAr, /مهارة واحدة قيد التطوير/);
      assert.equal((growth.skills.find((s) => s.id === sid) as unknown as { practiceAr: string }).practiceAr, '🏋️ تمرّنت مرة واحدة');
      const state = (await get('/api/tasks/state?today=' + TODAY, cookie)).body as { skills: Array<{ id: string }> };
      assert.ok(state.skills.some((s) => s.id === sid), 'المهارات متاحة لنموذج المهمة');
      assert.equal((await postJson(port, '/api/growth/delete', { id: sid }, cookie)).status, 200);
      assert.equal((await postJson(port, '/api/growth/delete', { id: sid }, cookie)).status, 404);
      assert.equal((await postJson(port, '/api/tasks/delete', { id }, cookie)).status, 200);
    } finally {
      resetSessionStateForTests();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
    // 4.5.3 (ملاحظة القائد): بطاقة «منجزة» مقفلة: ✅ وتاريخ الإنجاز، بلا «نقل إلى» ولا سحب ولا تعديل
    const viewJs = fs.readFileSync(path.join(getSystemRootDir(), 'src', 'features', 'dashboard-app', 'public', 'tasks-view.js'), 'utf8');
    const cardFn = viewJs.slice(viewJs.indexOf('function boardCard('), viewJs.indexOf('function renderBoard('));
    const doneBranch = cardFn.slice(cardFn.indexOf("if (columnId === 'done') {"), cardFn.indexOf('const move = selectOf('));
    assert.ok(doneBranch.includes('return el(') && doneBranch.includes('is-locked') && doneBranch.includes("draggable: 'false'") && doneBranch.includes('✅ منجزة'), 'البطاقة المنجزة تُرجَع مقفلة قبل بناء «نقل إلى»');
    assert.ok(!/selectOf|dragstart|openForm/.test(doneBranch), 'بلا «نقل إلى» ولا سحب ولا تعديل');
    passedChecks.push('اختبار مسارات اللوحة والتطور (بلا جلسة 401 والعائلة 403، والأعمدة الأربعة بلوحة المشروع والمهارة واسم المشروع، والنقل برسالته والإنجاز منه، ورفض العمود والمعرّف غير الصالحين، والتطور بالتمرّن والمستوى ونسبته والملخص، والمهارات في حالة المهام، والحذف، وبطاقة «منجزة» مقفلة بلا نقل ولا سحب) بنجاح.');
  } finally {
    resetSessionStateForTests();
    fs.rmSync(base, { recursive: true, force: true });
    fs.rmSync(resolveTasksDir(), { recursive: true, force: true });
  }
  return passedChecks;
}
