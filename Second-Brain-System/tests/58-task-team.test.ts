/**
 * ============================================================================
 * الملف: tests/58-task-team.test.ts
 * القسم: Tests (الاختبارات الدائمة الموثقة — القانون الثامن)
 * Hint بالعربي: اختبارات المهمة والفريق (الإصدار 5.5.0، docs/21 القرارات 2 و 6 – 8 و 10 و 11):
 *               - التحقق: الأدوار (المحرّكات، و«بلا» للمراجعة، و«الاثنان» للتدقيق)، والمهمة والفريق، والدمج (الإلغاء لا يتراجع).
 *               - Git في مستودعات مؤقتة فقط: الحالة، واسم الفرع، ورفض الفرع والتغييرات غير مودَعة، و«أودِعها» محلياً بلا رفع،
 *                 و«احفظها جانباً»، والفرع من الفرع الحالي والرئيسي لا يُمسّ، ورفض الفرع المكرر.
 *               - الخدمة: فريق المشروع وتجاوزه وحفظه، والتغييرات غير المودَعة توقف الإنشاء حتى الاختيار، والجهاز الآخر بلا فرع،
 *                 وإعلان المهمة في الغرفة، والإلغاء.
 *               - المسارات عبر الخادم (409 needsDirtyChoice ثم الإنشاء)، والمزامنة بين جهازين، والحد الأدنى 5.5.0، والواجهة.
 * ============================================================================
 */

import * as assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { AddressInfo } from 'node:net';
import { getSystemRootDir, loadSystemConfig, registerWatchedProject, unregisterWatchedProject } from '../src/core/config-manager.ts';
import { mergeBridgeValues } from '../src/features/agent-bridge/bridge-merge.ts';
import { deriveBridgeKey, readBridge } from '../src/features/agent-bridge/bridge-store.ts';
import { validateRoles, validateTask, type TaskRecord } from '../src/features/agent-bridge/bridge-types.ts';
import { startSecondBrainDesktopServer } from '../src/features/dashboard-app/desktop-server.ts';
import { resetSessionStateForTests } from '../src/features/dashboard-app/session-manager.ts';
import { deriveKnowledgeKey } from '../src/features/knowledge/knowledge-store.ts';
import { listRoomPosts } from '../src/features/project-room/room-service.ts';
import { MIN_SYNC_APP_VERSION, runSyncCycle } from '../src/features/sync/multi-writer-sync.ts';
import type { SyncContext } from '../src/features/sync/sync-context.ts';
import { createVault, unlockVault } from '../src/features/vault/vault-manager.ts';
import { createTaskBranch, gitState, resolveDirty, taskBranchName } from '../src/features/workflow/git-ops.ts';
import { cancelTask, createTask, DEFAULT_ROLES, DirtyRepoError, listTasks, saveTeam, teamOf } from '../src/features/workflow/task-service.ts';
import { postJson, rawRequest } from './06-security.test.ts';
import { ensureTestVault, writeFixtureFile } from './test-environment.ts';

const PASS = 'Task-Team-Test-Pass-2026';

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf-8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

/** مستودع مؤقت بإيداع أول على main، وهوية Git محلية للاختبار وحده */
function makeRepo(dir: string): string {
  fs.mkdirSync(dir, { recursive: true });
  git(dir, ['init', '-q', '-b', 'main']);
  git(dir, ['config', 'user.name', 'Second Brain Test']);
  git(dir, ['config', 'user.email', 'test@example.invalid']);
  git(dir, ['config', 'commit.gpgsign', 'false']);
  fs.writeFileSync(path.join(dir, 'app.js'), 'export const x = 1;\n');
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-qm', 'init']);
  return dir;
}

function makeDevice(base: string, name: string, syncRoot: string, vaultSource: string): SyncContext {
  const rootDir = path.join(base, name);
  const dataDir = path.join(rootDir, 'Second-Brain-System', 'data');
  const vaultFile = path.join(dataDir, 'encrypted-vault', 'vault.aes256.json');
  fs.mkdirSync(path.dirname(vaultFile), { recursive: true });
  fs.copyFileSync(vaultSource, vaultFile);
  const ctx: SyncContext = { device: { deviceId: `id-${name}`, deviceName: name, platform: 'test' }, syncRoot, rootDir, dataDir, vaultFile, obsidianDir: path.join(rootDir, 'Obsidian-Vault'), brandingPath: path.join(rootDir, 'config', 'branding.json'), settingsPath: path.join(rootDir, 'config', 'settings.json') };
  writeFixtureFile(ctx.brandingPath, JSON.stringify({ appName: 'Second Brain' }));
  writeFixtureFile(ctx.settingsPath, JSON.stringify({ watchedProjects: [] }));
  fs.mkdirSync(ctx.obsidianDir, { recursive: true });
  return ctx;
}

/**
 * Hint بالعربي: دالة تشغيل اختبارات المهمة والفريق. المخرجات: قائمة الفحوص الناجحة.
 */
export async function runTaskTeamTests(): Promise<string[]> {
  const passedChecks: string[] = [];
  const base = path.join(loadSystemConfig().paths.rootDir, 'task-team-sim');
  fs.rmSync(base, { recursive: true, force: true });
  try {
    // ===================== 1. التحقق والدمج =====================
    assert.deepEqual(validateRoles({ plan: 'claude', execute: 'local:mac-ollama:qwen3:14b', review: 'none', audit: 'both' }), { plan: 'claude', execute: 'local:mac-ollama:qwen3:14b', review: 'none', audit: 'both' });
    assert.throws(() => validateRoles({ plan: 'none', execute: 'claude', review: 'none', audit: 'claude' }), /التخطيط/, 'التخطيط لا يكون «بلا»');
    assert.throws(() => validateRoles({ plan: 'claude', execute: 'both', review: 'none', audit: 'claude' }), /التنفيذ/, '«الاثنان» للتدقيق وحده');
    assert.throws(() => validateRoles({ plan: 'gpt', execute: 'claude', review: 'none', audit: 'claude' }), /التخطيط/);
    assert.throws(() => validateRoles({ plan: 'claude', execute: 'local:Bad Source:x', review: 'none', audit: 'claude' }), /التنفيذ/);
    const t0 = { id: 'W-0123456789ab', projectId: 'acct', title: 'مهمة', goal: '', roles: DEFAULT_ROLES, projectTeam: true, approvalMode: 'plan_and_final', retries: 1, runDevice: { id: 'd1', name: 'Asus' }, branch: 'sb/task-012345', baseBranch: 'main', status: 'ready', statusNoteAr: '', steps: [], handoff: null, createdOn: 'Asus', createdAt: '2026-12-13T10:00:00.000Z', updatedAt: '2026-12-13T10:00:00.000Z' };
    assert.equal(validateTask(t0).retries, 1);
    assert.throws(() => validateTask({ ...t0, branch: 'main' }), /فرع المهمة/, 'فرع المهمة sb/… فقط، لا الرئيسي');
    const cancelled = validateTask({ ...t0, status: 'cancelled', updatedAt: '2026-12-13T10:01:00.000Z' });
    const edited = validateTask({ ...t0, title: 'عُدّل', updatedAt: '2026-12-13T11:00:00.000Z' });
    assert.equal((mergeBridgeValues('task', cancelled, edited) as TaskRecord).status, 'cancelled', 'الإلغاء لا يتراجع أمام تعديل أحدث');
    assert.deepEqual(mergeBridgeValues('task', cancelled, edited), mergeBridgeValues('task', edited, cancelled), 'متماثل');
    passedChecks.push('اختبار التحقق والدمج (المحرّكات و«بلا» للمراجعة و«الاثنان» للتدقيق وحدهما، والمصدر المحلي الصالح، وفرع المهمة sb/… لا الرئيسي، والإلغاء لا يتراجع بدمج متماثل) بنجاح.');

    // ===================== 2. Git في مستودعات مؤقتة =====================
    const notRepo = path.join(base, 'plain');
    fs.mkdirSync(notRepo, { recursive: true });
    assert.match(gitState(notRepo).problemAr ?? '', /ليس مستودع Git/);
    assert.match(gitState(path.join(base, 'missing')).problemAr ?? '', /غير موجود/);
    const repo = makeRepo(path.join(base, 'repo'));
    assert.deepEqual([gitState(repo).isRepo, gitState(repo).branch, gitState(repo).dirtyCount, gitState(repo).hasRemote], [true, 'main', 0, false]);
    assert.equal(taskBranchName('Improve Login Page!', 'W-abcdef123456'), 'sb/improve-login-page-abcdef');
    assert.equal(taskBranchName('حسّن صفحة الدخول', 'W-abcdef123456'), 'sb/task-abcdef', 'العنوان العربي ← sb/task-…');
    fs.writeFileSync(path.join(repo, 'app.js'), 'export const x = 2;\n');
    fs.writeFileSync(path.join(repo, 'new.txt'), 'جديد\n');
    assert.equal(gitState(repo).dirtyCount, 2);
    assert.deepEqual(gitState(repo).dirtyFiles.sort(), ['app.js', 'new.txt'], 'ISS-074: اسم الملف المعدَّل كاملاً (« M app.js» لا يفقد أول حرف)');
    assert.throws(() => createTaskBranch(repo, 'sb/x'), /غير مودَع/, 'لا فرع والتغييرات غير مودَعة');
    const mainBefore = git(repo, ['rev-parse', 'main']);
    assert.match(resolveDirty(repo, 'stash', 'مهمة'), /حُفظت 2/);
    assert.equal(gitState(repo).dirtyCount, 0, 'حُفظت جانباً');
    assert.match(git(repo, ['stash', 'list']), /Second Brain: قبل مهمة «مهمة»/);
    assert.equal(git(repo, ['rev-parse', 'main']), mainBefore, 'الحفظ جانباً لا يمسّ الفرع الرئيسي');
    const made = createTaskBranch(repo, 'sb/login-abc123');
    assert.deepEqual(made, { baseBranch: 'main', branch: 'sb/login-abc123' });
    assert.equal(gitState(repo).branch, 'sb/login-abc123', 'انتقل إلى فرع المهمة');
    assert.throws(() => createTaskBranch(repo, 'sb/login-abc123'), /موجود من قبل/);
    assert.throws(() => createTaskBranch(repo, 'main'), /غير صالح/, 'لا فرع رئيسي');
    fs.writeFileSync(path.join(repo, 'wip.txt'), 'x\n');
    assert.match(resolveDirty(repo, 'commit', 'مهمة 2'), /أُودعت 1/);
    assert.equal(git(repo, ['log', '-1', '--format=%s']), 'Second Brain: قبل مهمة «مهمة 2»', 'إيداع محلي في الفرع الحالي');
    assert.equal(git(repo, ['rev-parse', 'main']), mainBefore, 'والفرع الرئيسي لا يُمسّ');
    passedChecks.push('اختبار Git في مستودعات مؤقتة (الحالة، واسم الفرع لاتيني أو task، ولا فرع مع تغييرات غير مودَعة، و«احفظها جانباً» و«أودِعها» محلياً بلا رفع، والفرع من الحالي، والمكرر والرئيسي مرفوضان، والفرع الرئيسي لا يُمسّ أبداً) بنجاح.');

    // ===================== 3. الخدمة =====================
    const bk = deriveBridgeKey(crypto.randomBytes(32));
    const dir = path.join(base, 'bridge');
    const svcRepo = makeRepo(path.join(base, 'svc-repo'));
    const me = { id: 'id-asus', name: 'Asus' };
    assert.deepEqual(teamOf(readBridge(bk, dir), 'acct'), { roles: DEFAULT_ROLES, saved: false }, 'بلا فريق: الافتراضي');
    fs.writeFileSync(path.join(svcRepo, 'dirty.txt'), 'x\n');
    const input = { projectId: 'acct', projectPath: svcRepo, title: 'Login page', goal: 'رسالة خطأ واضحة', roles: { plan: 'antigravity', execute: 'claude', review: 'none', audit: 'both' }, useProjectTeam: false, saveAsProjectTeam: true, approvalMode: 'every_step', retries: 2, runDevice: me, thisDevice: me };
    assert.throws(() => createTask(bk, input, dir), (e: unknown) => e instanceof DirtyRepoError && e.state.dirtyCount === 1, 'تغييرات غير مودَعة ← يتوقف حتى الاختيار');
    assert.equal(readBridge(bk, dir).tasks.size, 0, 'ولم تُنشأ مهمة');
    const r = createTask(bk, { ...input, dirtyAction: 'commit' }, dir);
    assert.match(r.gitNoteAr, /أُودعت 1.*أُنشئ الفرع sb\/login-page-/);
    assert.deepEqual([r.task.status, r.task.approvalMode, r.task.retries, r.task.baseBranch, r.task.projectTeam], ['ready', 'every_step', 2, 'main', false]);
    assert.equal(gitState(svcRepo).branch, r.task.branch);
    const data = readBridge(bk, dir);
    assert.deepEqual(teamOf(data, 'acct'), { roles: input.roles, saved: true }, 'حُفظ فريقاً للمشروع');
    assert.match(listRoomPosts(data, 'acct').pop()!.body, /🛠 مهمة جديدة: «Login page»[\s\S]*الفرع sb\/login-page-/, 'إعلان المهمة في الغرفة');
    const other = createTask(bk, { ...input, title: 'على الماك', useProjectTeam: true, saveAsProjectTeam: false, runDevice: { id: 'id-mac', name: 'MacBook' } }, dir);
    assert.deepEqual([other.task.branch, other.task.roles], ['', input.roles], 'جهاز آخر: بلا فرع هنا، وفريق المشروع المحفوظ');
    assert.match(other.gitNoteAr, /على «MacBook»/);
    saveTeam(bk, 'acct', DEFAULT_ROLES, dir);
    assert.deepEqual(teamOf(readBridge(bk, dir), 'acct').roles, DEFAULT_ROLES);
    assert.equal(cancelTask(bk, other.task.id, dir).status, 'cancelled');
    assert.throws(() => cancelTask(bk, other.task.id, dir), /منتهية/);
    assert.deepEqual(listTasks(readBridge(bk, dir), 'acct').map((t) => t.title), ['على الماك', 'Login page'], 'الأحدث أولاً');
    assert.throws(() => createTask(bk, { ...input, projectPath: notRepo, dirtyAction: null }, dir), /ليس مستودع Git/);
    passedChecks.push('اختبار الخدمة (الافتراضي بلا فريق، والتغييرات غير المودَعة توقف الإنشاء ثم «أودِعها» وفرع المهمة، والنمط والإعادة، وحفظ فريق المشروع واستعماله، والجهاز الآخر بلا فرع، وإعلان المهمة في الغرفة، والإلغاء مرة واحدة، والمشروع بلا Git مرفوض) بنجاح.');

    // ===================== 4. المسارات عبر الخادم =====================
    const { masterPassword, vault } = ensureTestVault();
    const routeRepo = makeRepo(path.join(base, 'route-repo'));
    fs.writeFileSync(path.join(routeRepo, 'wip.txt'), 'x\n');
    registerWatchedProject({ id: 'route-proj', name: 'مشروع المسارات', path: routeRepo, descriptionAr: '', wifeSummaryAr: '', monthlyIncome: '0', billingNotes: '' });
    resetSessionStateForTests();
    const server = await startSecondBrainDesktopServer(0);
    const port = (server.address() as AddressInfo).port;
    try {
      const get = async (p: string, cookie?: string) => {
        const res = await rawRequest(port, { path: p, headers: cookie ? { Cookie: cookie } : {} });
        return { status: res.status, body: res.body ? JSON.parse(res.body) : null };
      };
      assert.equal((await get('/api/room/task-options?projectId=route-proj')).status, 401);
      const cookie = String((await postJson(port, '/api/vault/unlock', { key: masterPassword })).headers['set-cookie'] ?? '').split(';')[0];
      const opt = (await get('/api/room/task-options?projectId=route-proj', cookie)).body as { team: { saved: boolean }; devices: Array<{ here?: boolean; available: boolean }>; git: { dirtyCount: number; branch: string } };
      assert.deepEqual([opt.team.saved, opt.devices[0].here, opt.devices[0].available, opt.git.dirtyCount, opt.git.branch], [false, true, true, 1, 'main']);
      const payload = { projectId: 'route-proj', title: 'Route task', goal: '', useProjectTeam: true, saveAsProjectTeam: false, roles: DEFAULT_ROLES, approvalMode: 'plan_and_final', retries: 1 };
      const first = await postJson(port, '/api/room/task/create', payload, cookie);
      assert.equal(first.status, 409, 'تغييرات غير مودَعة ← 409');
      const firstBody = JSON.parse(first.body) as { needsDirtyChoice: boolean; dirty: { count: number; files: string[] } };
      assert.deepEqual([firstBody.needsDirtyChoice, firstBody.dirty.count, firstBody.dirty.files], [true, 1, ['wip.txt']]);
      const ok = await postJson(port, '/api/room/task/create', { ...payload, dirtyAction: 'stash' }, cookie);
      assert.equal(ok.status, 200, ok.body);
      const room = (await get('/api/room?projectId=route-proj', cookie)).body as { tasks: Array<{ id: string; statusAr: string; rolesAr: string; branch: string }> };
      assert.equal(room.tasks.length, 1);
      assert.match(room.tasks[0].statusAr, /جاهزة/);
      assert.match(room.tasks[0].rolesAr, /📝 Claude · 🔧 Antigravity/);
      assert.equal((await postJson(port, '/api/room/task/create', { ...payload, runDeviceId: 'ghost' }, cookie)).status, 400, 'جهاز غير معتمد');
      assert.equal((await postJson(port, '/api/room/team', { projectId: 'route-proj', roles: { plan: 'x' } }, cookie)).status, 400);
      assert.equal((await postJson(port, '/api/room/team', { projectId: 'route-proj', roles: DEFAULT_ROLES }, cookie)).status, 200);
      assert.equal((await postJson(port, '/api/room/task/cancel', { id: room.tasks[0].id }, cookie)).status, 200);
      assert.equal(gitState(routeRepo).branch, room.tasks[0].branch, 'الإلغاء لا يمسّ الفرع');
    } finally {
      resetSessionStateForTests();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      unregisterWatchedProject('route-proj');
    }
    void vault;
    passedChecks.push('اختبار المسارات (بلا جلسة 401، والخيارات بالفريق والجهاز وحالة Git، و 409 بالتغييرات وملفاتها ثم الإنشاء بـ «احفظها جانباً»، والمهمة في الغرفة بحالتها وفريقها، والجهاز غير المعتمد والفريق غير الصالح مرفوضان، والإلغاء لا يمسّ الفرع) بنجاح.');

    // ===================== 5. المزامنة والواجهة =====================
    assert.ok(MIN_SYNC_APP_VERSION.split('.').map(Number).reduce((a, n) => a * 1000 + n, 0) >= 5005000, 'الحد الأدنى 5.5.0 على الأقل: نوعا task و team يرفضهما كود 5.4.x');
    const syncRoot = path.join(base, 'Drive', 'Second-Brain-Sync');
    fs.mkdirSync(syncRoot, { recursive: true });
    const seed = path.join(base, 'seed', 'vault.aes256.json');
    fs.mkdirSync(path.dirname(seed), { recursive: true });
    createVault(PASS, seed);
    const A = makeDevice(base, 'Asus', syncRoot, seed);
    const B = makeDevice(base, 'Mac', syncRoot, seed);
    const vA = unlockVault(PASS, A.vaultFile);
    const vB = unlockVault(PASS, B.vaultFile);
    const sbk = deriveBridgeKey(deriveKnowledgeKey(vA.dataKey));
    const bd = (c: SyncContext) => path.join(c.dataDir, 'agent-bridge');
    let clock = Date.parse('2026-12-13T12:00:00.000Z');
    const cycle = (c: SyncContext, v: typeof vA) => runSyncCycle(c, v, { now: (clock += 1000) });
    cycle(A, vA);
    cycle(B, vB);
    const syncRepo = makeRepo(path.join(base, 'sync-repo'));
    const st = createTask(sbk, { ...input, projectPath: syncRepo, dirtyAction: null }, bd(A));
    cycle(A, vA);
    cycle(B, vB);
    assert.equal(readBridge(sbk, bd(B)).tasks.get(st.task.id)?.title, 'Login page', 'المهمة وصلت إلى الماك');
    assert.ok(readBridge(sbk, bd(B)).teams.has('acct'), 'وفريق المشروع');
    const pub = path.join(getSystemRootDir(), 'src', 'features', 'dashboard-app', 'public');
    assert.match(fs.readFileSync(path.join(pub, 'index.html'), 'utf-8'), /data-action="room-new-task" id="roomTaskBtn" hidden/);
    const roomJs = fs.readFileSync(path.join(pub, 'room-view.js'), 'utf-8');
    assert.match(roomJs, /أودِعها أولاً[\s\S]*احفظها جانباً وابدأ[\s\S]*'إلغاء'/, 'الخيارات الثلاثة');
    assert.match(fs.readFileSync(path.join(pub, 'app.js'), 'utf-8'), /ابدأ\\s\+مهمة/, '«ابدأ مهمة: …» يفتح النافذة');
    passedChecks.push('اختبار المزامنة والواجهة (المهمة وفريق المشروع يصلان إلى الماك، والحد الأدنى 5.5.0، وزر «➕ مهمة جديدة» وخيارات التغييرات الثلاثة و«ابدأ مهمة: …») بنجاح.');
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
  return passedChecks;
}
