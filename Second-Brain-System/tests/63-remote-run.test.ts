/**
 * ============================================================================
 * الملف: tests/63-remote-run.test.ts
 * القسم: Tests (الاختبارات الدائمة الموثقة — القانون الثامن)
 * Hint بالعربي: اختبارات التشغيل على جهاز آخر (الإصدار 5.8.0، docs/21 القسم 10):
 *               - أمر «task-run» الموقّع: معرّف المهمة والفعل داخل التوقيع، ويُرفض بلا مهمة صالحة، ويُعالَج بمعالجه مع الأمر،
 *                 والمسار العام للأوامر لا يرسله.
 *               - على جهاز التنفيذ (نسخة ثانية من المستودع ببعيد وهمي): أول تشغيل يُنشئ الفرع من الرئيسي ويرفعه ويبدأ،
 *                 والقرار من الجهاز الآخر ثم أمر جديد يكمل هناك حتى الاعتماد النهائي، و«stop» يوقف.
 *               - لا يُسأل أحد هناك: مشروع غير موجود، أو تغييرات غير مودَعة، تُوقف المهمة بسببها في الغرفة.
 *               - «أين وصلنا» تحفظ الجهاز الذي رفع فعلاً (بعد النقل)، والمحرّك المحلي من مصادر جهاز التنفيذ، والواجهة.
 * ============================================================================
 */

import * as assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { getSystemRootDir, loadSystemConfig } from '../src/core/config-manager.ts';
import { deriveBridgeKey, readBridge } from '../src/features/agent-bridge/bridge-store.ts';
import type { TaskRecord } from '../src/features/agent-bridge/bridge-types.ts';
import { setAutomationNotifier } from '../src/features/automation/event-bus.ts';
import { checkCommandFile, COMMAND_TYPES, deriveCommandKey, processDeviceCommands, sendDeviceCommand, type DeviceCommand } from '../src/features/devices/device-commands.ts';
import { createDeviceSigner, deleteDeviceSigner } from '../src/features/devices/device-keys.ts';
import { trustId, type TrustRecord } from '../src/features/devices/device-trust.ts';
import { listRoomPosts } from '../src/features/project-room/room-service.ts';
import type { WatchedProjectConfig } from '../src/shared/types.ts';
import { buildRunContext, runRemoteTask } from '../src/features/workflow/remote-run.ts';
import type { RunInput, RunResult } from '../src/features/workflow/runners.ts';
import { continueHere, decideStep, waitForTask } from '../src/features/workflow/task-runner.ts';
import { createTask } from '../src/features/workflow/task-service.ts';

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf-8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

function configure(dir: string): void {
  for (const [k, v] of [['user.name', 'Second Brain Test'], ['user.email', 'test@example.invalid'], ['commit.gpgsign', 'false'], ['core.autocrlf', 'false']]) git(dir, ['config', k, v]);
}

const read = (f: string): string => fs.readFileSync(f, 'utf-8');

/**
 * Hint بالعربي: دالة تشغيل اختبارات التشغيل على جهاز آخر. المخرجات: قائمة الفحوص الناجحة.
 */
export async function runRemoteRunTests(): Promise<string[]> {
  const passed: string[] = [];
  const base = path.join(loadSystemConfig().paths.rootDir, 'remote-run-sim');
  fs.rmSync(base, { recursive: true, force: true });
  fs.mkdirSync(base, { recursive: true });
  setAutomationNotifier(() => undefined);
  const ks = path.join(base, 'keystore');
  try {
    // ===================== 1. أمر task-run الموقّع =====================
    const syncRoot = path.join(base, 'sync');
    const laptopSigner = createDeviceSigner('id-laptop', ks);
    const trust: TrustRecord[] = [
      { id: trustId('id-laptop', laptopSigner.fingerprint), deviceId: 'id-laptop', deviceName: 'Asus', platform: 'windows', publicKey: laptopSigner.publicKey, keyFingerprint: laptopSigner.fingerprint, approvedAt: '2026-12-14T00:00:00.000Z' } as TrustRecord,
    ];
    const ck = deriveCommandKey(crypto.randomBytes(32));
    assert.ok(COMMAND_TYPES.includes('task-run'));
    assert.throws(() => sendDeviceCommand(syncRoot, laptopSigner, ck, 'id-desktop', 'task-run'), /بلا مهمة صالحة/, 'بلا مهمة ← لا أمر');
    assert.throws(() => sendDeviceCommand(syncRoot, laptopSigner, ck, 'id-desktop', 'task-run', Date.now(), { taskId: 'W-bad', action: 'run' }), /بلا مهمة صالحة/);
    const cmd = sendDeviceCommand(syncRoot, laptopSigner, ck, 'id-desktop', 'task-run', Date.now(), { taskId: 'W-0123456789ab', action: 'run' });
    assert.deepEqual([cmd.taskId, cmd.action], ['W-0123456789ab', 'run']);
    const file = path.join(syncRoot, 'commands', 'id-desktop', `${cmd.id}.json`);
    const checked = checkCommandFile(JSON.parse(read(file)), ck, 'id-desktop', trust, {}, Date.now());
    assert.ok(checked.ok && checked.cmd.taskId === 'W-0123456789ab' && checked.cmd.action === 'run', 'المعرّف والفعل داخل التوقيع');
    // أمر task-run موقّع لكن بلا معرّف صالح (من إصدار عابث) يُرفض
    const forged: DeviceCommand = { ...cmd, id: 'CMD-forged', nonce: crypto.randomBytes(16).toString('hex'), taskId: '../../x' };
    const { sealWithKey } = await import('../src/core/crypto-engine.ts');
    const forgedFile = { format: 'second-brain-device-command', version: 1, sealed: sealWithKey(JSON.stringify({ cmd: forged, signature: laptopSigner.sign(forged) }), ck) };
    const bad = checkCommandFile(forgedFile, ck, 'id-desktop', trust, {}, Date.now());
    assert.ok(!bad.ok && bad.reason === 'unknown-type', 'معرّف مهمة غير صالح ← مرفوض');
    const got: DeviceCommand[] = [];
    const done = await processDeviceCommands(syncRoot, 'id-desktop', ck, trust, path.join(base, 'state'), {
      measure: async () => ({ ok: true, messageAr: '' }),
      sync: async () => ({ ok: true, messageAr: '' }),
      'task-run': async (c) => (got.push(c), { ok: true, messageAr: 'بدأت' }),
    });
    assert.deepEqual([done.length, got[0]?.taskId, done[0]?.messageAr], [1, 'W-0123456789ab', 'بدأت'], 'المعالج يستلم الأمر بمعرّفه');
    const deviceRoutes = read(path.join(getSystemRootDir(), 'src', 'features', 'dashboard-app', 'routes', 'device-routes.ts'));
    assert.ok(deviceRoutes.includes("type === 'task-run'"), 'المسار العام للأوامر لا يرسل task-run');
    passed.push('اختبار أمر «task-run» الموقّع (المعرّف والفعل داخل التوقيع، والرفض بلا مهمة صالحة أو بمعرّف عابث، والمعالج يستلمه، والمسار العام لا يرسله) بنجاح.');

    // ===================== 2. التشغيل على جهاز التنفيذ =====================
    const remote = path.join(base, 'remote.git');
    git(base, ['init', '-q', '--bare', '-b', 'main', remote]);
    const repoA = path.join(base, 'asus');
    fs.mkdirSync(repoA);
    git(repoA, ['init', '-q', '-b', 'main']);
    configure(repoA);
    fs.writeFileSync(path.join(repoA, 'notes.txt'), 'line one\n');
    git(repoA, ['add', '-A']);
    git(repoA, ['commit', '-qm', 'init']);
    git(repoA, ['remote', 'add', 'origin', remote]);
    git(repoA, ['push', '-q', '-u', 'origin', 'main']);
    const repoB = path.join(base, 'desktop');
    git(base, ['-c', 'core.autocrlf=false', 'clone', '-q', '-c', 'core.autocrlf=false', remote, repoB]);
    configure(repoB);
    const bk = deriveBridgeKey(crypto.randomBytes(32));
    const dir = path.join(base, 'bridge');
    const asus = { id: 'id-laptop', name: 'Asus' };
    const desk = { id: 'id-desktop', name: 'PcHome' };
    const seen: Array<{ role: string; dir: string; engine: string }> = [];
    const fake = async (input: RunInput): Promise<RunResult> => {
      seen.push({ role: input.role, dir: input.projectDir, engine: input.engine });
      if (input.role === 'execute') {
        fs.appendFileSync(path.join(input.projectDir, 'notes.txt'), 'on desktop\n');
        return { text: 'أضفت سطراً', denials: [], verdict: null };
      }
      if (input.role === 'review') return { text: 'سليم\n{"reasons":[],"summaryAr":"سليم","verdict":"accepted"}', denials: [], verdict: { accepted: true, summaryAr: 'سليم', reasons: [] } };
      return { text: input.role === 'plan' ? '1. أضف سطراً' : 'الخلاصة: تم', denials: [], verdict: null };
    };
    const projects = (p: string): WatchedProjectConfig[] => [{ id: 'acct', name: 'تجريبي', path: p } as WatchedProjectConfig];
    const get = (id: string): TaskRecord => readBridge(bk, dir).tasks.get(id)!;
    const remoteSha = (b: string): string => git(base, ['--git-dir', remote, 'rev-parse', `refs/heads/${b}`]);
    const input = { projectId: 'acct', projectPath: repoA, title: 'Remote line', goal: '', useProjectTeam: false, saveAsProjectTeam: false, runDevice: desk, thisDevice: asus, roles: { plan: 'claude', execute: 'local:this-ollama:qwen3:32b', review: 'antigravity', audit: 'claude' }, approvalMode: 'plan_and_final', retries: 1 };
    const t = createTask(bk, input, dir).task;
    assert.deepEqual([t.branch, t.runDevice.name], ['', 'PcHome'], 'المهمة لجهاز آخر بلا فرع هنا');
    const run = (action: 'run' | 'stop', p = repoB) => runRemoteTask({ bk, taskId: t.id, action, device: desk, projects: projects(p), dir, runner: fake });
    let r = await run('run');
    assert.ok(r.ok, r.messageAr);
    await waitForTask(t.id);
    let cur = get(t.id);
    assert.match(cur.branch, /^sb\/remote-line-/);
    assert.deepEqual([cur.baseBranch, cur.status, cur.waiting?.kind, git(repoB, ['branch', '--show-current'])], ['main', 'waiting', 'plan', cur.branch], 'أُنشئ الفرع على المكتبي وبدأت');
    assert.equal(remoteSha(cur.branch), git(repoB, ['rev-parse', cur.branch]), 'والفرع مرفوع');
    assert.equal(seen[0].dir, repoB, 'التخطيط جرى في نسخة المكتبي');
    assert.equal(git(repoA, ['branch', '--show-current']), 'main', 'ونسخة Asus لم تُمسّ');
    // القرار من Asus، ثم أمر جديد يكمل على المكتبي
    const decided = decideStep({ bk, dir, projectPath: repoA, projectName: 'تجريبي', device: asus, runner: fake }, t.id, cur.waiting!.stepId, 'approve');
    assert.deepEqual([decided.status, /يكمل «PcHome» حين يصله الأمر/.test(decided.statusNoteAr)], ['ready', true], 'القرار من الجهاز الآخر لا يشغّل هنا');
    r = await run('run');
    await waitForTask(t.id);
    cur = get(t.id);
    const exec = cur.steps.find((s) => s.role === 'execute')!;
    assert.deepEqual([exec.device, exec.engine, cur.waiting?.kind], ['PcHome', 'local:this-ollama:qwen3:32b', 'final'], 'التنفيذ بالمحرّك المحلي على المكتبي حتى الخلاصة');
    assert.equal(remoteSha(cur.branch), exec.commit, 'وإيداعه مرفوع');
    assert.deepEqual([cur.handoff?.pushedBy, /من «PcHome»/.test(cur.handoff!.summaryAr)], ['PcHome', true]);
    // المحرّك المحلي: مصدر «Ollama جهاز التنفيذ» من إعدادات ذلك الجهاز
    const ctx = buildRunContext({ bk, project: { id: 'acct', name: 'تجريبي', path: repoB }, device: desk, task: cur, dir });
    assert.equal(ctx.locals?.['local:this-ollama:qwen3:32b']?.model, 'qwen3:32b', 'Ollama جهاز التنفيذ نفسه');
    passed.push('اختبار التشغيل على جهاز التنفيذ (أول أمر ينشئ الفرع من الرئيسي في نسخة المكتبي ويرفعه ويبدأ، والقرار من Asus لا يشغّل هناك، والأمر التالي يكمل بالمحرّك المحلي على المكتبي حتى الخلاصة، ونسخة Asus لا تُمسّ) بنجاح.');

    // ===================== 3. «أين وصلنا»: من رفع فعلاً، والإيقاف =====================
    // النقل إلى Asus بعد عمل المكتبي: الخلاصة تبقى «رُفع من PcHome»
    const moved = continueHere({ bk, dir, projectPath: repoA, projectName: 'تجريبي', device: asus, runner: fake }, t.id);
    assert.deepEqual([moved.runDevice.name, moved.handoff?.pushedBy, /من «PcHome»/.test(moved.handoff!.summaryAr), moved.handoff?.device], ['Asus', 'PcHome', true, 'Asus'], 'بعد النقل: الرافع ما زال PcHome، وكاتب الخلاصة Asus');
    assert.equal(git(repoA, ['rev-parse', 'HEAD']), exec.commit, 'والفرع مجلوب إلى Asus');
    r = await runRemoteTask({ bk, taskId: t.id, action: 'run', device: desk, projects: projects(repoB), dir, runner: fake });
    assert.match(r.messageAr, /تُنفَّذ على «Asus» لا هنا/, 'المكتبي لم يعد جهاز التنفيذ');
    // إيقاف عن بُعد لمهمة تنتظر
    const t2 = createTask(bk, { ...input, title: 'Stop me' }, dir).task;
    await runRemoteTask({ bk, taskId: t2.id, action: 'run', device: desk, projects: projects(repoB), dir, runner: fake });
    await waitForTask(t2.id);
    assert.equal(get(t2.id).status, 'waiting');
    r = await runRemoteTask({ bk, taskId: t2.id, action: 'stop', device: desk, projects: projects(repoB), dir, runner: fake });
    assert.deepEqual([r.ok, get(t2.id).status], [true, 'stopped'], '«stop» يوقفها هناك');
    passed.push('اختبار «أين وصلنا» والإيقاف (الخلاصة تحفظ الجهاز الذي رفع فعلاً بعد النقل، والأمر لجهاز لم يعد جهاز التنفيذ يُرفض بسببه، و«stop» يوقف المهمة هناك) بنجاح.');

    // ===================== 4. لا يُسأل أحد هناك =====================
    const t3 = createTask(bk, { ...input, title: 'No project' }, dir).task;
    r = await runRemoteTask({ bk, taskId: t3.id, action: 'run', device: desk, projects: projects(path.join(base, 'missing')), dir, runner: fake });
    assert.deepEqual([r.ok, get(t3.id).status, /المشروع غير موجود على «PcHome»/.test(get(t3.id).statusNoteAr)], [false, 'stopped', true], 'مشروع غير موجود ← متوقفة بسببها');
    git(repoB, ['switch', '-q', 'main']);
    fs.writeFileSync(path.join(repoB, 'scratch.txt'), 'غير مودَع\n');
    const t4 = createTask(bk, { ...input, title: 'Dirty' }, dir).task;
    r = await runRemoteTask({ bk, taskId: t4.id, action: 'run', device: desk, projects: projects(repoB), dir, runner: fake });
    assert.deepEqual([r.ok, get(t4.id).status, get(t4.id).branch], [false, 'stopped', ''], 'تغييرات غير مودَعة ← متوقفة، ولا فرع');
    assert.match(get(t4.id).statusNoteAr, /تغييراً غير مودَع.*أودِعها هناك/);
    assert.ok(listRoomPosts(readBridge(bk, dir), 'acct', { limit: 100 }).some((p) => p.device === 'PcHome' && p.body.includes('غير مودَع')), 'والسبب في الغرفة');
    assert.equal(fs.existsSync(path.join(repoB, 'scratch.txt')), true, 'وملفك لم يُمسّ');
    r = await runRemoteTask({ bk, taskId: 'W-ffffffffffff', action: 'run', device: desk, projects: projects(repoB), dir, runner: fake });
    assert.match(r.messageAr, /لم يصل سجل المهمة/, 'سجل لم يصل بعد ← سبب مفهوم');
    passed.push('اختبار «لا يُسأل أحد هناك» (مشروع غير موجود، وتغييرات غير مودَعة: المهمة متوقفة بسببها في الغرفة وملفك لم يُمسّ، وسجل لم يصل بعد) بنجاح.');

    // ===================== 5. المسارات والواجهة =====================
    const routes = read(path.join(getSystemRootDir(), 'src', 'features', 'dashboard-app', 'routes', 'room-routes.ts'));
    assert.ok(routes.includes('verifyMasterPassword(') && routes.includes("sendRun(session, task, 'run')") && routes.includes("sendRun(session, t, 'run')") && routes.includes("sendRun(session, task, 'stop')"), 'البدء بكلمة المرور، والقرار والإيقاف يرسلان الأمر');
    const service = read(path.join(getSystemRootDir(), 'src', 'features', 'sync', 'sync-service.ts'));
    assert.ok(service.includes("'task-run': async (cmd)") && service.includes('runBridgeLive(ctx, vault); // سجل المهمة'), 'جهاز التنفيذ يدمج الجسر ثم يشغّل');
    const view = read(path.join(getSystemRootDir(), 'src', 'features', 'dashboard-app', 'public', 'room-view.js'));
    assert.ok(view.includes('📡 شغّل على «') && view.includes("type: 'password'") && view.includes("'local:this-ollama:' + m"), 'زر التشغيل عن بُعد، وكلمة المرور، ونماذج جهاز التنفيذ');
    passed.push('اختبار المسارات (البدء عن بُعد بكلمة المرور، والقرار والإيقاف يرسلان الأمر، وجهاز التنفيذ يدمج الجسر أولاً) والواجهة بنجاح.');
  } finally {
    setAutomationNotifier(null);
    for (const id of ['id-laptop']) {
      try {
        deleteDeviceSigner(id, ks);
      } catch {
        // لا شيء
      }
    }
    fs.rmSync(base, { recursive: true, force: true });
  }
  return passed;
}
