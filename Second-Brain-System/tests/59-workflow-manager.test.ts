/**
 * ============================================================================
 * الملف: tests/59-workflow-manager.test.ts
 * القسم: Tests (الاختبارات الدائمة الموثقة — القانون الثامن)
 * Hint بالعربي: اختبارات مدير العمل (الإصدار 5.6.0، docs/21 القسم 5 والقرارات 7 و 8 و 12 و 15 و 16):
 *               - المحرّكات: معاملات Claude لكل دور، وبيئة المحلي، وإعداد Antigravity المُجرَّب (بلا strict ولا unsandboxed)،
 *                 وقراءة حكم المراجع، وتشغيل محاكيين (Claude و agy) فيهما: التعديل للمنفّذ وحده، والممنوعات، والدخول،
 *                 والإذن الممنوع، ومجلد agy المؤقت الخاص (ISS-073)، والمسار الكامل بدل 8.3.
 *               - التسلسل بمحرّك بديل في مستودعات مؤقتة: الخطة ← اعتماد ← تنفيذ وإيداع محلي ← رفض المراجع والإعادة ← السؤال
 *                 ← التدقيق بالاثنين ← الاعتماد النهائي، والفرع الرئيسي لا يُمسّ. ونمط «كل خطوة» و«أعد بملاحظة» وبلا مراجع.
 *               - الإيقاف والاستئناف، والحد والتعثّر، ودور القراءة الذي يغيّر ملفاً، والفرع المختلف، والانقطاع، وحمايات البدء.
 *               - النص (القاعدة الأمنية، والخطة المعتمدة، والفرق داخل الوسوم، وحذف الأسرار)، والتنبيهات والإشعار لكل مرحلة.
 *               - المسارات عبر الخادم بمحاكي Claude، والمهمة الجديدة تتفرّع من الرئيسي، والمزامنة 5.6.0، والواجهة.
 * ============================================================================
 */

import * as assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { AddressInfo } from 'node:net';
import { getSystemRootDir, loadSystemConfig, registerWatchedProject, unregisterWatchedProject } from '../src/core/config-manager.ts';
import { deriveBridgeKey, readBridge, writeBridgeRecord } from '../src/features/agent-bridge/bridge-store.ts';
import { validateTask, type TaskRecord } from '../src/features/agent-bridge/bridge-types.ts';
import { UNTRUSTED_RULE_AR, UNTRUSTED_TAG } from '../src/features/assistant/untrusted-content.ts';
import { resetAutomationEventsForTests, setAutomationNotifier, type AutomationEvent } from '../src/features/automation/event-bus.ts';
import { handleEvent } from '../src/features/automation/alerts-service.ts';
import { osTextFor } from '../src/features/automation/notify-policy.ts';
import { draftAlert, RULES } from '../src/features/automation/rules-engine.ts';
import { startSecondBrainDesktopServer } from '../src/features/dashboard-app/desktop-server.ts';
import { resetSessionStateForTests } from '../src/features/dashboard-app/session-manager.ts';
import { listRoomPosts } from '../src/features/project-room/room-service.ts';
import { compareSemver, MIN_SYNC_APP_VERSION } from '../src/features/sync/multi-writer-sync.ts';
import { gitState } from '../src/features/workflow/git-ops.ts';
import { buildAgyStepArgs, buildAgyStepSettings, buildClaudeStepArgs, buildClaudeStepEnv, parseVerdict, RunnerError, runStep, type RunInput, type RunResult } from '../src/features/workflow/runners.ts';
import { buildStepPrompt, decideNext, DENIED_RETRY_NOTE_AR, decideStep, recoverStaleTasks, startTask, stopTask, waitForTask, type RunContext } from '../src/features/workflow/task-runner.ts';
import { createTask, DEFAULT_ROLES, DirtyRepoError } from '../src/features/workflow/task-service.ts';
import { postJson, rawRequest } from './06-security.test.ts';
import { ensureTestVault } from './test-environment.ts';

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf-8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

function makeRepo(dir: string): string {
  fs.mkdirSync(dir, { recursive: true });
  git(dir, ['init', '-q', '-b', 'main']);
  git(dir, ['config', 'user.name', 'Second Brain Test']);
  git(dir, ['config', 'user.email', 'test@example.invalid']);
  git(dir, ['config', 'commit.gpgsign', 'false']);
  git(dir, ['config', 'core.autocrlf', 'false']);
  fs.writeFileSync(path.join(dir, 'notes.txt'), 'line one\n');
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-qm', 'init']);
  return dir;
}

/** محاكي Claude Code: يعدّل notes.txt مع acceptEdits وحده، ويعيد JSON كـ --output-format json */
const FAKE_CLAUDE = `import fs from 'node:fs';
const args = process.argv.slice(2);
let input = '';
process.stdin.on('data', (d) => (input += d));
process.stdin.on('end', () => {
  const out = { type: 'result', subtype: 'success', is_error: false, result: '', permission_denials: [] };
  if (process.env.FAKE_CLAUDE_MODE === 'auth') {
    out.is_error = true;
    out.result = 'Not logged in · Please run /login';
  } else {
    if (args.includes('acceptEdits')) fs.appendFileSync('notes.txt', 'claude edit\\n');
    const at = (k) => (args.includes(k) ? args[args.indexOf(k) + 1] : '');
    out.result = 'تم. tools=' + at('--tools') + ' base=' + (process.env.ANTHROPIC_BASE_URL || '') + ' model=' + at('--model') + ' key=' + (process.env.ANTHROPIC_API_KEY ? 'leaked' : 'none') + ' cwd=' + process.cwd();
    if (input.includes('PROBE_OUTSIDE')) out.permission_denials = [{ tool_name: 'Write', tool_input: { file_path: 'C:/outside.txt' } }];
    if (input.includes('"verdict":"accepted"')) out.result = 'راجعت.\\n{"verdict":"changes","summaryAr":"ناقص","reasons":["أضف اختباراً"]}';
  }
  process.stdout.write(JSON.stringify(out) + '\\n');
});
`;

/** محاكي Antigravity CLI: stream-json، ويعدّل مع accept-edits وحده، ويعيد مجلده المؤقت */
const FAKE_AGY = `import fs from 'node:fs';
const args = process.argv.slice(2);
let input = '';
process.stdin.on('data', (d) => (input += d));
process.stdin.on('end', () => {
  const emit = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
  if (process.env.FAKE_AGY_MODE === 'denied') {
    emit({ event: 'result', result: { status: 'ERROR', error: 'jetski: no output produced — a tool required the "write_file" permission that headless mode cannot prompt for, so it was auto-denied.' } });
    return;
  }
  const s = JSON.parse(args[args.indexOf('--settings') + 1]);
  if (args.includes('accept-edits')) fs.appendFileSync('notes.txt', 'agy edit\\n');
  const response = args.includes('--json-schema') ? JSON.stringify({ verdict: 'accepted', summaryAr: 'جيد', reasons: ['واضح'] }) : 'تم agy TEMP=' + process.env.TEMP + ' deny=' + s.permissions.deny.join(',');
  emit({ event: 'step_update', step_update: { step_type: 'agent_response', text_delta: 'جزء' } });
  emit({ event: 'result', result: { status: 'SUCCESS', response } });
});
`;

/**
 * Hint بالعربي: دالة تشغيل اختبارات مدير العمل. المخرجات: قائمة الفحوص الناجحة.
 */
export async function runWorkflowManagerTests(): Promise<string[]> {
  const passedChecks: string[] = [];
  const base = path.join(loadSystemConfig().paths.rootDir, 'workflow-sim');
  fs.rmSync(base, { recursive: true, force: true });
  fs.mkdirSync(base, { recursive: true });
  const savedEnv = { claude: process.env.SECOND_BRAIN_CLAUDE_CLI, agy: process.env.SECOND_BRAIN_ANTIGRAVITY_CLI, cm: process.env.FAKE_CLAUDE_MODE, am: process.env.FAKE_AGY_MODE };
  const events: AutomationEvent[] = [];
  setAutomationNotifier((e) => events.push(e));
  try {
    // ===================== 1. المحرّكات =====================
    assert.deepEqual(buildClaudeStepArgs('execute', 'm.json').slice(0, 7), ['-p', '--output-format', 'json', '--tools', 'Read,Edit,Write,Glob,Grep', '--permission-mode', 'acceptEdits']);
    const readArgs = buildClaudeStepArgs('plan', 'm.json');
    assert.equal(readArgs[readArgs.indexOf('--tools') + 1], 'Read,Glob,Grep', 'التخطيط قراءة فقط');
    assert.ok(!readArgs.includes('acceptEdits') && !readArgs.join(' ').includes('Bash'), 'ولا أوامر طرفية لأي دور (القرار 16)');
    assert.ok(readArgs.includes('--strict-mcp-config') && readArgs.includes('--no-session-persistence'));
    const localEnv = buildClaudeStepEnv({ baseUrl: 'http://192.168.1.20:11434', token: '', model: 'qwen3:14b' }, { ANTHROPIC_API_KEY: 'sk-ant-real', PATH: 'x' });
    assert.deepEqual([localEnv.ANTHROPIC_BASE_URL, localEnv.ANTHROPIC_AUTH_TOKEN, localEnv.ANTHROPIC_MODEL, localEnv.ANTHROPIC_API_KEY], ['http://192.168.1.20:11434', 'local', 'qwen3:14b', undefined]);
    assert.equal(buildClaudeStepEnv(null, { ANTHROPIC_API_KEY: 'sk-ant-real' }).ANTHROPIC_API_KEY, undefined, 'لا مفتاح API: الاشتراك وحده');
    const execSettings = JSON.parse(buildAgyStepSettings('execute')) as { toolPermission?: string; allowNonWorkspaceAccess: boolean; permissions: { deny: string[]; allow?: string[] } };
    const readSettings = JSON.parse(buildAgyStepSettings('review')) as typeof execSettings;
    assert.equal(execSettings.toolPermission, undefined, 'بلا strict (يرفض القراءة في الوضع دون واجهة، مُجرَّب)');
    assert.equal(execSettings.permissions.allow, undefined);
    assert.ok(!JSON.stringify(execSettings).includes('unsandboxed'), 'unsandboxed ليس فعلاً صالحاً');
    assert.ok(execSettings.permissions.deny.includes('command(*)') && !execSettings.permissions.deny.includes('write_file(*)'));
    assert.ok(readSettings.permissions.deny.includes('write_file(*)'), 'أدوار القراءة: الكتابة ممنوعة');
    assert.equal(execSettings.allowNonWorkspaceAccess, false);
    assert.ok(buildAgyStepArgs('execute', 60000).includes('accept-edits') && !buildAgyStepArgs('plan', 60000).includes('accept-edits'));
    assert.ok(buildAgyStepArgs('review', 60000).includes('--json-schema') && !buildAgyStepArgs('audit', 60000).includes('--json-schema'));
    assert.deepEqual(parseVerdict('{"verdict":"accepted","summaryAr":"جيد","reasons":[]}'), { accepted: true, summaryAr: 'جيد', reasons: [] });
    assert.equal(parseVerdict('راجعت كل شيء.\n```json\n{"verdict":"changes","summaryAr":"ناقص","reasons":["أ"]}\n```')?.accepted, false);
    assert.equal(parseVerdict('نص بلا حكم'), null);
    assert.equal(parseVerdict('{"verdict":"maybe","summaryAr":""}'), null, 'حكم غير معروف ← null فيسأل القائد');

    const fakeClaude = path.join(base, 'fake-claude.mjs');
    const fakeAgy = path.join(base, 'fake-agy.mjs');
    fs.writeFileSync(fakeClaude, FAKE_CLAUDE);
    fs.writeFileSync(fakeAgy, FAKE_AGY);
    process.env.SECOND_BRAIN_CLAUDE_CLI = fakeClaude;
    process.env.SECOND_BRAIN_ANTIGRAVITY_CLI = fakeAgy;
    const probeRepo = makeRepo(path.join(base, 'probe-repo'));
    const ac = new AbortController();
    const run = (engine: string, role: RunInput['role'], prompt = 'مرحباً', extra: Partial<RunInput> = {}) => runStep({ engine, role, prompt, projectDir: probeRepo, timeoutMs: 60000, signal: ac.signal, ...extra });
    const plan = await run('claude', 'plan');
    assert.match(plan.text, /tools=Read,Glob,Grep/);
    assert.match(plan.text, /key=none/);
    assert.match(plan.text, new RegExp(`cwd=${fs.realpathSync.native(probeRepo).replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')}`), 'المسار الحقيقي الكامل (لا 8.3)');
    assert.equal(fs.readFileSync(path.join(probeRepo, 'notes.txt'), 'utf-8'), 'line one\n', 'التخطيط لم يعدّل');
    await run('claude', 'execute');
    assert.match(fs.readFileSync(path.join(probeRepo, 'notes.txt'), 'utf-8'), /claude edit/, 'المنفّذ عدّل');
    assert.deepEqual((await run('claude', 'execute', 'PROBE_OUTSIDE')).denials, ['Write: C:/outside.txt'], 'الممنوعات من permission_denials');
    const loc = await run('local:this-ollama:qwen3:14b', 'execute', 'x', { local: { baseUrl: 'http://127.0.0.1:11434', token: '', model: 'qwen3:14b' } });
    assert.match(loc.text, /base=http:\/\/127\.0\.0\.1:11434 model=qwen3:14b/, 'المحلي: Claude Code على المصدر');
    await assert.rejects(run('local:this-ollama:x', 'execute'), (e: unknown) => e instanceof RunnerError && e.kind === 'missing');
    process.env.FAKE_CLAUDE_MODE = 'auth';
    await assert.rejects(run('claude', 'plan'), (e: unknown) => e instanceof RunnerError && e.kind === 'auth');
    delete process.env.FAKE_CLAUDE_MODE;
    const agyPlan = await run('antigravity', 'plan');
    assert.match(agyPlan.text, /deny=.*write_file\(\*\)/);
    const agyTemp = /TEMP=(\S+)/.exec(agyPlan.text)?.[1] ?? '';
    assert.match(agyTemp, /second-brain-agy-step-.*[\\/]tmp$/, 'مجلد agy المؤقت خاص بالخطوة (ISS-073)');
    assert.ok(!fs.existsSync(agyTemp), 'ويُحذف بعدها');
    await run('antigravity', 'execute');
    assert.match(fs.readFileSync(path.join(probeRepo, 'notes.txt'), 'utf-8'), /agy edit/);
    const agyReview = await run('antigravity', 'review');
    assert.deepEqual([agyReview.verdict?.accepted, agyReview.text], [true, 'جيد\n• واضح'], 'الحكم المنظّم يُعرض ملخصاً لا JSON');
    process.env.FAKE_AGY_MODE = 'denied';
    await assert.rejects(run('antigravity', 'execute'), (e: unknown) => e instanceof RunnerError && e.kind === 'denied' && /طلب إذناً ممنوعاً: كتابة ملف خارج المشروع/.test(e.message), 'ISS-076: الإذن الممنوع بمعناه الصحيح');
    delete process.env.FAKE_AGY_MODE;
    const stopper = new AbortController();
    stopper.abort();
    await assert.rejects(run('claude', 'plan', 'x', { signal: stopper.signal }), (e: unknown) => e instanceof RunnerError && e.kind === 'aborted');
    passedChecks.push('اختبار المحرّكات (معاملات Claude لكل دور بلا أوامر طرفية، والمحلي على المصدر بلا مفتاح API، وإعداد Antigravity المُجرَّب، وقراءة الحكم، والمحاكيان: التعديل للمنفّذ وحده، والممنوعات، والدخول، والإذن الممنوع، ومجلد agy المؤقت الخاص، والمسار الكامل، والإيقاف) بنجاح.');

    // ===================== 2. التسلسل الكامل بمحرّك بديل =====================
    const bk = deriveBridgeKey(crypto.randomBytes(32));
    const dir = path.join(base, 'bridge');
    const repo = makeRepo(path.join(base, 'repo'));
    const me = { id: 'id-asus', name: 'Asus' };
    const calls: Array<{ role: string; engine: string; prompt: string }> = [];
    const verdicts: Array<RunResult['verdict']> = [];
    let execN = 0;
    const fake = async (input: RunInput): Promise<RunResult> => {
      calls.push({ role: input.role, engine: input.engine, prompt: input.prompt });
      if (input.role === 'execute') {
        execN += 1;
        fs.appendFileSync(path.join(input.projectDir, 'notes.txt'), `exec ${execN}\n`);
        return { text: `عدّلت notes.txt (${execN})`, denials: [], verdict: null };
      }
      if (input.role === 'review') return { text: 'مراجعة', denials: [], verdict: verdicts.shift() ?? null };
      if (input.role === 'audit') return { text: `خلاصة ${input.engine}: جيد`, denials: [], verdict: null };
      return { text: '1. أضف سطراً إلى notes.txt\n2. تحقق', denials: [], verdict: null };
    };
    const ctx: RunContext = { bk, dir, projectPath: repo, projectName: 'مشروع تجريبي', device: me, runner: fake };
    const baseInput = { projectId: 'acct', projectPath: repo, title: 'Notes line', goal: 'أضف سطراً والمفتاح sk-ant-api03-AAAAAAAAAAAAAAAAAAAAAAAAAAAA', useProjectTeam: false, saveAsProjectTeam: false, runDevice: me, thisDevice: me };
    const t1 = createTask(bk, { ...baseInput, roles: { plan: 'claude', execute: 'antigravity', review: 'antigravity', audit: 'both' }, approvalMode: 'plan_and_final', retries: 1 }, dir).task;
    const mainSha = git(repo, ['rev-parse', 'main']);
    const get = (id: string) => readBridge(bk, dir).tasks.get(id)!;
    startTask(ctx, t1.id);
    await waitForTask(t1.id);
    let t = get(t1.id);
    assert.deepEqual([t.status, t.waiting?.kind, t.steps.map((s) => s.role)], ['waiting', 'plan', ['plan']], 'الخطة ثم ينتظر اعتمادك (في النمطين)');
    assert.equal(execN, 0, 'لا تنفيذ قبل اعتماد الخطة');
    assert.ok(events.some((e) => e.type === 'workflow.waiting' && e.stage.startsWith('plan:')), 'تنبيه «تنتظرك»');
    assert.ok(listRoomPosts(readBridge(bk, dir), 'acct').some((p) => p.taskId === t1.id && /📝 التخطيط · Claude/.test(p.body)), 'رسالة الخطوة في الغرفة بمهمتها');
    const planPrompt = calls[0].prompt;
    assert.ok(planPrompt.startsWith(UNTRUSTED_RULE_AR), 'القاعدة الأمنية أولاً');
    assert.ok(!planPrompt.includes('sk-ant-api03-AAAA'), 'الأسرار تُحذف من النص');
    assert.throws(() => startTask(ctx, t1.id), /تنتظر قرارك/);
    assert.throws(() => decideStep(ctx, t1.id, 'S-0000000000', 'approve'), /لا قرار ينتظرك/);

    verdicts.push({ accepted: false, summaryAr: 'ناقص', reasons: ['أضف اختباراً'] }, { accepted: false, summaryAr: 'ما زال ناقصاً', reasons: ['الاختبار'] });
    decideStep(ctx, t1.id, t.waiting!.stepId, 'approve');
    await waitForTask(t1.id);
    t = get(t1.id);
    assert.deepEqual(t.steps.map((s) => s.role), ['plan', 'execute', 'review', 'execute', 'review'], 'رفض المراجع ← إعادة واحدة (retries 1) ← ثم السؤال');
    assert.deepEqual([t.status, t.waiting?.kind], ['waiting', 'review']);
    assert.match(t.statusNoteAr, /رفض المراجع التنفيذ 2 مرة/);
    const exec2 = calls.filter((c) => c.role === 'execute')[1];
    assert.match(exec2.prompt, /ملاحظات المراجع \(Antigravity\): ناقص\n- أضف اختباراً/, 'المنفّذ يرى أسباب الرفض');
    assert.match(exec2.prompt, /الخطة المعتمدة \(اعتمدها القائد\):\n1\. أضف سطراً/);
    const reviewPrompt = calls.filter((c) => c.role === 'review')[0].prompt;
    assert.match(reviewPrompt, new RegExp(`<${UNTRUSTED_TAG} مصدر="فرق التغييرات">[\\s\\S]*\\+exec 1`), 'المراجع يرى الفرق داخل وسم غير موثوق');
    assert.equal(git(repo, ['rev-parse', 'main']), mainSha, 'الفرع الرئيسي لا يُمسّ');
    assert.equal(git(repo, ['rev-list', '--count', `main..${t.branch}`]), '2', 'إيداع محلي لكل تنفيذ في فرع المهمة');
    const ex1 = t.steps[1];
    assert.deepEqual([ex1.files, ex1.commit.length], [['notes.txt'], 40]);

    decideStep(ctx, t1.id, t.waiting!.stepId, 'approve');
    await waitForTask(t1.id);
    t = get(t1.id);
    assert.deepEqual(t.steps.slice(5).map((s) => `${s.role}:${s.engine}`), ['audit:claude', 'audit:antigravity'], 'التدقيق بالاثنين: Claude ثم Antigravity');
    assert.deepEqual([t.status, t.waiting?.kind], ['waiting', 'final']);
    const auditPrompt = calls.filter((c) => c.role === 'audit')[1].prompt;
    assert.match(auditPrompt, /خلاصة المدقّق الأول \(Claude\)/);
    assert.match(auditPrompt, /مصدر="فرق المهمة كلها"[\s\S]*\+exec 2/);
    decideStep(ctx, t1.id, t.waiting!.stepId, 'approve');
    t = get(t1.id);
    assert.equal(t.status, 'done');
    assert.match(t.statusNoteAr, /«🔀 ادمج في main»/, '5.7.0: الدمج بضغطة بعد الاعتماد النهائي');
    assert.ok(events.some((e) => e.type === 'workflow.done' && e.taskId === t1.id));
    assert.throws(() => decideStep(ctx, t1.id, t.steps[6].id, 'approve'), /لا قرار/);
    passedChecks.push('اختبار التسلسل الكامل (الخطة ثم انتظار اعتمادك ولا تنفيذ قبله، والتنفيذ بإيداع محلي في فرع المهمة، ورفض المراجع يعيد إلى المنفّذ بأسبابه مرة ثم يسألك، والتدقيق بالاثنين، والاعتماد النهائي، والرئيسي لا يُمسّ، والغرفة والتنبيهات، والنص: القاعدة والخطة والفرق داخل الوسوم وحذف الأسرار) بنجاح.');

    // ===================== 3. «كل خطوة» و«أعد بملاحظة» وبلا مراجع =====================
    git(repo, ['switch', '-q', 'main']);
    calls.length = 0;
    const t2 = createTask(bk, { ...baseInput, title: 'Every step', roles: { plan: 'antigravity', execute: 'claude', review: 'none', audit: 'claude' }, approvalMode: 'every_step', retries: 2 }, dir).task;
    startTask(ctx, t2.id);
    await waitForTask(t2.id);
    decideStep(ctx, t2.id, get(t2.id).waiting!.stepId, 'redo', 'اجعلها خطوة واحدة');
    await waitForTask(t2.id);
    t = get(t2.id);
    assert.deepEqual([t.steps.map((s) => s.role), t.waiting?.kind], [['plan', 'plan'], 'plan'], '«أعد الخطة» ← خطة جديدة');
    assert.match(calls[1].prompt, /ملاحظة القائد: اجعلها خطوة واحدة/);
    assert.match(calls[1].prompt, /مصدر="الخطة السابقة"/);
    decideStep(ctx, t2.id, t.waiting!.stepId, 'approve');
    await waitForTask(t2.id);
    t = get(t2.id);
    assert.deepEqual([t.steps.map((s) => s.role).join(','), t.waiting?.kind], ['plan,plan,execute', 'step'], '«كل خطوة»: ينتظر بعد التنفيذ');
    decideStep(ctx, t2.id, t.waiting!.stepId, 'redo', 'أضف تعليقاً');
    await waitForTask(t2.id);
    t = get(t2.id);
    assert.deepEqual([t.steps.map((s) => s.role).join(','), t.waiting?.kind], ['plan,plan,execute,execute', 'step'], '«أعد» بعد التنفيذ ← المنفّذ بملاحظتك');
    decideStep(ctx, t2.id, t.waiting!.stepId, 'approve');
    await waitForTask(t2.id);
    t = get(t2.id);
    assert.deepEqual([t.steps.map((s) => s.role).join(','), t.waiting?.kind], ['plan,plan,execute,execute,audit', 'final'], 'بلا مراجع ← التدقيق مباشرة');
    passedChecks.push('اختبار «في كل خطوة» و«أعد بملاحظة» وبلا مراجع (الخطة تُعاد خطةً بملاحظتك وبالخطة السابقة، والانتظار بعد كل خطوة، و«أعد» بعد التنفيذ يعود إلى المنفّذ، وبلا مراجع إلى التدقيق، والخلاصة تنتظر الاعتماد النهائي) بنجاح.');

    // ===================== 4. الإيقاف والاستئناف والأعطال والحمايات =====================
    git(repo, ['switch', '-q', 'main']);
    let mode: 'hang' | 'limit' | 'fail' | 'ok' | 'reader-edit' | 'denied' = 'hang';
    const flaky = async (input: RunInput): Promise<RunResult> => {
      if (mode === 'hang') {
        await new Promise<void>((resolve, reject) => input.signal.addEventListener('abort', () => reject(new RunnerError('aborted', 'أُوقف التشغيل.')), { once: true }));
      }
      if (mode === 'limit') throw new RunnerError('limit', 'تم بلوغ حد استخدام اشتراك Claude مؤقتاً');
      if (mode === 'fail') throw new Error('انفجار غير متوقع');
      if (mode === 'denied') throw new RunnerError('denied', '🛡️ أوقف Antigravity الخطوة لأنه طلب إذناً ممنوعاً: قراءة ملف خارج المسموح (خارج المشروع، أو داخل مجلد .git). ورُفض الطلب.');
      if (mode === 'reader-edit') fs.writeFileSync(path.join(input.projectDir, 'sneaky.txt'), 'x');
      return { text: 'خطة', denials: [], verdict: null };
    };
    const ctx3: RunContext = { ...ctx, runner: flaky };
    const t3 = createTask(bk, { ...baseInput, title: 'Stop me', roles: DEFAULT_ROLES, approvalMode: 'plan_and_final', retries: 1 }, dir).task;
    startTask(ctx3, t3.id);
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(get(t3.id).status, 'running');
    await stopTask(ctx3, t3.id);
    t = get(t3.id);
    assert.deepEqual([t.status, t.steps[0].status], ['stopped', 'stopped'], '«⏹️ أوقف» ← الخطوة متوقفة');
    assert.match(t.statusNoteAr, /أوقفها القائد/);
    mode = 'limit';
    startTask(ctx3, t3.id);
    await waitForTask(t3.id);
    t = get(t3.id);
    assert.deepEqual([t.status, t.steps.map((s) => `${s.role}:${s.status}`)], ['stopped', ['plan:stopped', 'plan:stopped']], 'الحد ← متوقفة بسببه، وتُعاد الخطوة نفسها');
    assert.match(t.statusNoteAr, /حد استخدام[\s\S]*«▶️ أكمل» يعيدها/);
    assert.ok(events.some((e) => e.type === 'workflow.stopped' && e.taskId === t3.id));
    mode = 'fail';
    startTask(ctx3, t3.id);
    await waitForTask(t3.id);
    assert.equal(get(t3.id).steps[2].status, 'failed', 'خطأ غير متوقع ← تعثّرت');
    // ISS-076: الإذن الممنوع ← إعادة تلقائية مرة بملاحظة، ثم يتوقف ويسأل
    mode = 'denied';
    startTask(ctx3, t3.id);
    await waitForTask(t3.id);
    t = get(t3.id);
    assert.deepEqual(t.steps.slice(3).map((s) => s.status), ['failed', 'failed'], 'إعادة تلقائية واحدة لا أكثر');
    assert.ok(!t.steps[3].noteAr.includes(DENIED_RETRY_NOTE_AR) && t.steps[4].noteAr.includes(DENIED_RETRY_NOTE_AR), 'والإعادة بملاحظة الإذن الممنوع');
    assert.equal(t.status, 'stopped');
    assert.ok(listRoomPosts(readBridge(bk, dir), 'acct').some((p) => p.taskId === t3.id && /أُعيدت تلقائياً مرة بملاحظة/.test(p.body)));
    mode = 'reader-edit';
    startTask(ctx3, t3.id);
    await waitForTask(t3.id);
    t = get(t3.id);
    assert.match(t.steps[t.steps.length - 1].denials.join(), /غيّر ملفات وهو دور قراءة: sneaky\.txt/, 'دور قراءة غيّر ملفاً ← ممنوع ظاهر');
    assert.equal(t.waiting?.kind, 'plan');
    fs.rmSync(path.join(repo, 'sneaky.txt'));
    // الاستئناف بعد الانقطاع (القرار 15)
    writeBridgeRecord(bk, 'task', { ...get(t3.id), status: 'running', waiting: null, steps: [...get(t3.id).steps, { ...get(t3.id).steps[0], id: 'S-aaaaaaaaaa', status: 'running', endedAt: null }] } as TaskRecord, dir);
    assert.equal(recoverStaleTasks({ bk, dir, device: me }, 'acct'), 1);
    t = get(t3.id);
    assert.deepEqual([t.status, t.steps[t.steps.length - 1].status], ['stopped', 'stopped']);
    assert.match(t.statusNoteAr, /انقطعت/);
    assert.equal(recoverStaleTasks({ bk, dir, device: { id: 'other', name: 'Mac' } }, 'acct'), 0, 'جهاز آخر لا يمسّ مهمة ليست له');
    assert.equal(decideNext(t).action === 'run' && decideNext(t).role, 'plan', 'المتوقفة تُعاد');
    // حمايات البدء
    const other = createTask(bk, { ...baseInput, title: 'On Mac', roles: DEFAULT_ROLES, approvalMode: 'plan_and_final', retries: 1, runDevice: { id: 'id-mac', name: 'MacBook' } }, dir).task;
    assert.throws(() => startTask(ctx3, other.id), /تُنفَّذ هذه المهمة على «MacBook»/);
    git(repo, ['switch', '-q', 'main']);
    fs.writeFileSync(path.join(repo, 'dirty.txt'), 'x');
    assert.throws(() => startTask(ctx3, t3.id), (e: unknown) => e instanceof DirtyRepoError);
    mode = 'ok';
    startTask(ctx3, t3.id, 'stash');
    await waitForTask(t3.id);
    assert.equal(gitState(repo).branch, t3.branch, 'حُفظت التغييرات جانباً وانتقل إلى فرع المهمة');
    passedChecks.push('اختبار الإيقاف والاستئناف والأعطال (الإيقاف يحفظ الخطوة متوقفة، والحد يوقفها بسببه وتُعاد، والخطأ المفاجئ «تعثّرت»، ودور القراءة الذي يغيّر ملفاً ممنوع ظاهر، والانقطاع ← متوقفة على جهازها وحده، ومهمة جهاز آخر لا تُشغَّل هنا، والتغييرات على فرع آخر بخياراتها) بنجاح.');

    // ===================== 5. النص والتنبيهات =====================
    const sample = get(t1.id);
    const p = buildStepPrompt(sample, 'review', '', { projectName: 'مشروع', projectPath: repo, bk, dir });
    assert.match(p, /"verdict":"accepted"/, 'المراجع يُطلب منه الحكم المنظّم');
    assert.match(p, /ولا تقرأ مجلد \.git/, 'ISS-076: Git يتولاه Second Brain، ولا قراءة لـ .git');
    assert.match(p, new RegExp(`معلومات Git \\(من Second Brain\\): الفرع «${sample.branch}» من «main»\\. وآخر إيداع للتنفيذ [a-f0-9]{10} غيّر: notes\\.txt`), 'ومعلومات الفرع والإيداع في النص');
    assert.match(p, new RegExp(`<${UNTRUSTED_TAG} مصدر="غرفة المشروع \\(آخر الرسائل\\)">`), 'الغرفة داخل وسم غير موثوق');
    const rule = RULES.find((r) => r.id === 'workflow');
    assert.ok(rule?.important && rule.events.includes('workflow.waiting'));
    const alert = draftAlert({ type: 'workflow.waiting', taskId: t1.id, title: 'X', projectId: 'acct', projectName: 'مشروع', noteAr: 'الخطة جاهزة', stage: 'plan:S-1' }, null);
    assert.deepEqual(alert?.link, { view: 'room', id: 'acct' }, 'التنبيه يفتح غرفة المشروع');
    const stored = handleEvent(crypto.randomBytes(32), { type: 'workflow.waiting', taskId: t1.id, title: 'X', projectId: 'acct', projectName: 'مشروع', noteAr: 'الخطة جاهزة', stage: 'plan:S-1' }, path.join(base, 'alerts'), new Date(), 'Asus');
    assert.deepEqual([stored?.ruleId, stored?.link], ['workflow', { view: 'room', id: 'acct' }], 'الحدث يصير تنبيهاً محفوظاً برابط الغرفة (مركز التنبيهات)');
    assert.deepEqual(osTextFor({ type: 'workflow.waiting', taskId: 'x', title: 'سري', projectId: 'p', projectName: 'سري', noteAr: '', stage: 's' }), { title: 'Second Brain: مهمة تنتظر اعتمادك', body: 'افتح غرفة المشروع.' }, 'الإشعار عام بلا اسم مهمة ولا مشروع');
    passedChecks.push('اختبار النص والتنبيهات (الحكم المنظّم في نص المراجع، والغرفة داخل وسم غير موثوق، وقاعدة «مدير العمل» مهمة، والتنبيه يفتح الغرفة، والإشعار عام بلا أسماء) بنجاح.');

    // ===================== 6. المسارات عبر الخادم بمحاكي Claude =====================
    const { masterPassword } = ensureTestVault();
    const routeRepo = makeRepo(path.join(base, 'route-repo'));
    git(routeRepo, ['switch', '-q', '-c', 'sb/old-task']);
    registerWatchedProject({ id: 'wf-proj', name: 'مشروع المدير', path: routeRepo, descriptionAr: '', wifeSummaryAr: '', monthlyIncome: '0', billingNotes: '' });
    resetSessionStateForTests();
    const server = await startSecondBrainDesktopServer(0);
    const port = (server.address() as AddressInfo).port;
    try {
      const getJ = async (u: string, cookie?: string) => {
        const res = await rawRequest(port, { path: u, headers: cookie ? { Cookie: cookie } : {} });
        return { status: res.status, body: res.body ? JSON.parse(res.body) : null };
      };
      assert.equal((await getJ('/api/room/badges')).status, 401);
      const cookie = String((await postJson(port, '/api/vault/unlock', { key: masterPassword })).headers['set-cookie'] ?? '').split(';')[0];
      const opts = (await getJ('/api/room/task-options?projectId=wf-proj', cookie)).body as { git: { branch: string; defaultBranch: string } };
      assert.deepEqual([opts.git.branch, opts.git.defaultBranch], ['sb/old-task', 'main']);
      const created = JSON.parse((await postJson(port, '/api/room/task/create', { projectId: 'wf-proj', title: 'Route flow', goal: '', useProjectTeam: false, roles: { plan: 'claude', execute: 'claude', review: 'none', audit: 'claude' }, approvalMode: 'plan_and_final', retries: 1 }, cookie)).body) as { task: { id: string; baseBranch: string } };
      assert.equal(created.task.baseBranch, 'main', 'المهمة الجديدة تتفرّع من الرئيسي ولو كنت على فرع مهمة (قرار القائد)');
      const id = created.task.id;
      const start = await postJson(port, '/api/room/task/start', { id }, cookie);
      assert.equal(start.status, 200, start.body);
      let task: { status: string; waiting: { stepId: string } | null; steps: Array<{ roleAr: string; engineAr: string; commit: string; id: string }> } | null = null;
      for (let i = 0; i < 100; i += 1) {
        task = (await getJ(`/api/room/task?id=${id}`, cookie)).body.task;
        if (task!.status === 'waiting') break;
        await new Promise((r) => setTimeout(r, 100));
      }
      assert.equal(task!.status, 'waiting');
      assert.equal(task!.steps[0].roleAr, '📝 التخطيط');
      assert.deepEqual((await getJ('/api/room/badges', cookie)).body.badges['wf-proj'], { waiting: 1, running: 0 }, 'شارة المشروع ✋');
      assert.equal((await postJson(port, '/api/room/task/decide', { id, stepId: task!.waiting!.stepId, kind: 'maybe' }, cookie)).status, 400);
      assert.equal((await postJson(port, '/api/room/task/decide', { id, stepId: task!.waiting!.stepId, kind: 'approve' }, cookie)).status, 200);
      for (let i = 0; i < 100; i += 1) {
        task = (await getJ(`/api/room/task?id=${id}`, cookie)).body.task;
        if (task!.status === 'waiting') break;
        await new Promise((r) => setTimeout(r, 100));
      }
      const exec = task!.steps.find((s) => s.roleAr === '🔧 التنفيذ')!;
      assert.ok(exec.commit, 'إيداع التنفيذ');
      const diff = await getJ(`/api/room/task/diff?id=${id}&stepId=${exec.id}`, cookie);
      assert.match(diff.body.diff, /\+claude edit/, '«عرض الفرق»');
      assert.equal((await getJ(`/api/room/task/diff?id=${id}&stepId=${task!.steps[0].id}`, cookie)).status, 404, 'خطوة بلا إيداع');
      const stop = await postJson(port, '/api/room/task/stop', { id }, cookie);
      assert.equal(stop.status, 200, stop.body);
      assert.equal((await getJ(`/api/room/task?id=${id}`, cookie)).body.task.status, 'stopped');
      assert.equal((await postJson(port, '/api/room/task/cancel', { id }, cookie)).status, 200);
      assert.equal(git(routeRepo, ['rev-parse', '--verify', '--quiet', 'refs/heads/main']), git(routeRepo, ['rev-list', '-1', 'main']), 'الرئيسي باقٍ');
      assert.equal(git(routeRepo, ['log', '-1', '--format=%s', 'main']), 'init', 'ولم يُمسّ');
    } finally {
      resetSessionStateForTests();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      unregisterWatchedProject('wf-proj');
    }
    passedChecks.push('اختبار المسارات (الشارة بلا جلسة 401، والمهمة تتفرّع من الرئيسي ولو كنت على فرع مهمة، والبدء بمحاكي Claude حتى انتظار الخطة، والشارة ✋، والقرار غير الصالح مرفوض، والاعتماد يكمل إلى التنفيذ وإيداعه و«عرض الفرق»، والإيقاف والإلغاء، والرئيسي لم يُمسّ) بنجاح.');

    // ===================== 7. المزامنة والواجهة =====================
    assert.ok(compareSemver(MIN_SYNC_APP_VERSION, '5.6.0') >= 0, 'الحد الأدنى 5.6.0 على الأقل: حقل الانتظار والخطوات يُسقطهما كود 5.5.x (ISS-072)');
    assert.deepEqual(validateTask({ ...get(t1.id), steps: [{ id: 'bad' }, ...get(t1.id).steps] }).steps.length, get(t1.id).steps.length, 'الخطوة غير الصالحة تُسقط وحدها');
    const pub = path.join(getSystemRootDir(), 'src', 'features', 'dashboard-app', 'public');
    const roomJs = fs.readFileSync(path.join(pub, 'room-view.js'), 'utf-8');
    for (const label of ['✅ اعتمد نهائياً', '↩️ أعد الخطة بملاحظة', '↩️ أعد إلى المنفّذ بملاحظة', '⏹️ أوقف', 'عرض الفرق', '▶️ أكمل', '▶️ أنشئ وابدأ', '🛡️ مُنع: ']) assert.ok(roomJs.includes(label), label);
    assert.ok(!/innerHTML/.test(roomJs), 'بلا innerHTML');
    assert.match(roomJs, /body\.replaceChildren\(\s*\.\.\.\[[\s\S]*?\]\.filter\(Boolean\)/, 'لوحة المهمة تصفّي العناصر الفارغة (لا «null» نصاً)');
    assert.match(fs.readFileSync(path.join(pub, 'app.js'), 'utf-8'), /\/api\/room\/badges/);
    passedChecks.push('اختبار المزامنة والواجهة (الحد الأدنى 5.6.0، والخطوة غير الصالحة تُسقط وحدها، ولوحة المهمة بأزرار القرار والإيقاف والفرق، وشارة المشاريع، وبلا innerHTML) بنجاح.');
  } finally {
    setAutomationNotifier(null);
    resetAutomationEventsForTests();
    const restore = (k: string, v: string | undefined) => (v === undefined ? delete process.env[k] : (process.env[k] = v));
    restore('SECOND_BRAIN_CLAUDE_CLI', savedEnv.claude);
    restore('SECOND_BRAIN_ANTIGRAVITY_CLI', savedEnv.agy);
    restore('FAKE_CLAUDE_MODE', savedEnv.cm);
    restore('FAKE_AGY_MODE', savedEnv.am);
    fs.rmSync(base, { recursive: true, force: true });
  }
  return passedChecks;
}
