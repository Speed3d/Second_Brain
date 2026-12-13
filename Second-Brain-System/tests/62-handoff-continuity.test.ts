/**
 * ============================================================================
 * الملف: tests/62-handoff-continuity.test.ts
 * القسم: Tests (الاختبارات الدائمة الموثقة — القانون الثامن)
 * Hint بالعربي: اختبارات «أين وصلنا» والاستمرارية (الإصدار 5.7.0، docs/21 القسم 4.4 و 5):
 *               - الرفع إلى فرع المهمة بعد كل خطوة (مستودع بعيد وهمي git init --bare)، و«أين وصلنا» بعد كل خطوة وقرار:
 *                 النسبة، وماذا رُفع وأين ومتى، وآخر عمل، والتالي، والملفات. وكل دور يقرؤها قبل أن يبدأ.
 *               - «▶️ أكمل من هنا» على جهاز آخر (نسخة ثانية من المستودع): يجلب الفرع، وينقل المهمة، ويكمل هناك حتى النهاية.
 *                 ويرفض مهمة تعمل الآن هناك، وعملاً لم يُرفع، ومشروعاً بلا مستودع بعيد.
 *               - «🔀 ادمج في الرئيسي» بعد الاعتماد النهائي وحده: دمج ورفع، والتعارض يُلغى كاملاً والمستودع كما كان.
 *               - نص المراجع بلا JSON خام في الغرفة، والتحقق والمزامنة 5.7.0، والمسارات والواجهة.
 * ============================================================================
 */

import * as assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { getSystemRootDir, loadSystemConfig } from '../src/core/config-manager.ts';
import { deriveBridgeKey, readBridge, writeBridgeRecord } from '../src/features/agent-bridge/bridge-store.ts';
import { validateTask, type TaskRecord } from '../src/features/agent-bridge/bridge-types.ts';
import { setAutomationNotifier } from '../src/features/automation/event-bus.ts';
import { getRoomRoutes } from '../src/features/dashboard-app/routes/room-routes.ts';
import { listRoomPosts } from '../src/features/project-room/room-service.ts';
import { compareSemver, MIN_SYNC_APP_VERSION } from '../src/features/sync/multi-writer-sync.ts';
import { pushTaskBranch } from '../src/features/workflow/git-ops.ts';
import { parseVerdict, type RunInput, type RunResult } from '../src/features/workflow/runners.ts';
import { UNTRUSTED_RULE_AR } from '../src/features/assistant/untrusted-content.ts';
import { buildHandoff, buildStepPrompt, continueHere, decideStep, mergeTask, percentOf, startTask, stripVerdictJson, waitForTask, type RunContext } from '../src/features/workflow/task-runner.ts';
import { createTask, DEFAULT_ROLES } from '../src/features/workflow/task-service.ts';

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf-8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

function configure(dir: string): void {
  git(dir, ['config', 'user.name', 'Second Brain Test']);
  git(dir, ['config', 'user.email', 'test@example.invalid']);
  git(dir, ['config', 'commit.gpgsign', 'false']);
  git(dir, ['config', 'core.autocrlf', 'false']);
}

function makeRepo(dir: string, remote: string | null): string {
  fs.mkdirSync(dir, { recursive: true });
  git(dir, ['init', '-q', '-b', 'main']);
  configure(dir);
  fs.writeFileSync(path.join(dir, 'notes.txt'), 'line one\n');
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-qm', 'init']);
  if (remote) {
    git(dir, ['remote', 'add', 'origin', remote]);
    git(dir, ['push', '-q', '-u', 'origin', 'main']);
  }
  return dir;
}

/**
 * Hint بالعربي: دالة تشغيل اختبارات «أين وصلنا» والاستمرارية. المخرجات: قائمة الفحوص الناجحة.
 */
export async function runHandoffContinuityTests(): Promise<string[]> {
  const passed: string[] = [];
  const base = path.join(loadSystemConfig().paths.rootDir, 'handoff-sim');
  fs.rmSync(base, { recursive: true, force: true });
  fs.mkdirSync(base, { recursive: true });
  setAutomationNotifier(() => undefined);
  try {
    const remote = path.join(base, 'remote.git');
    git(base, ['init', '-q', '--bare', '-b', 'main', remote]);
    const repoA = makeRepo(path.join(base, 'asus'), remote);
    const repoB = path.join(base, 'mac');
    git(base, ['-c', 'core.autocrlf=false', 'clone', '-q', '-c', 'core.autocrlf=false', remote, repoB]);
    configure(repoB);
    const bk = deriveBridgeKey(crypto.randomBytes(32));
    const dir = path.join(base, 'bridge');
    const asus = { id: 'id-asus', name: 'Asus' };
    const mac = { id: 'id-mac', name: 'MacBook' };
    const prompts: Array<{ role: string; prompt: string; dir: string }> = [];
    const fake = async (input: RunInput): Promise<RunResult> => {
      prompts.push({ role: input.role, prompt: input.prompt, dir: input.projectDir });
      if (input.role === 'execute') {
        fs.appendFileSync(path.join(input.projectDir, 'notes.txt'), `exec on ${path.basename(input.projectDir)}\n`);
        return { text: 'أضفت سطراً إلى notes.txt', denials: [], verdict: null };
      }
      if (input.role === 'review') return { text: 'راجعت التغيير.\n{"verdict":"accepted","summaryAr":"سليم","reasons":["واضح"]}', denials: [], verdict: { accepted: true, summaryAr: 'سليم', reasons: ['واضح'] } };
      if (input.role === 'audit') return { text: 'الخلاصة: تم كما طُلب.', denials: [], verdict: null };
      return { text: '1. أضف سطراً\n2. تحقق', denials: [], verdict: null };
    };
    const ctxA: RunContext = { bk, dir, projectPath: repoA, projectName: 'تجريبي', device: asus, runner: fake };
    const ctxB: RunContext = { bk, dir, projectPath: repoB, projectName: 'تجريبي', device: mac, runner: fake };
    const get = (id: string): TaskRecord => readBridge(bk, dir).tasks.get(id)!;
    const remoteSha = (branch: string): string => git(base, ['--git-dir', remote, 'rev-parse', `refs/heads/${branch}`]);
    const input = { projectId: 'acct', projectPath: repoA, title: 'Notes line', goal: 'أضف سطراً', useProjectTeam: false, saveAsProjectTeam: false, runDevice: asus, thisDevice: asus, roles: { plan: 'claude', execute: 'antigravity', review: 'antigravity', audit: 'claude' }, approvalMode: 'every_step', retries: 1 };

    // ===================== 1. الرفع و«أين وصلنا» بعد كل خطوة =====================
    const t = createTask(bk, input, dir).task;
    assert.equal(t.merged, null);
    startTask(ctxA, t.id);
    await waitForTask(t.id);
    let cur = get(t.id);
    assert.deepEqual([cur.status, cur.waiting?.kind, cur.handoff?.percent, cur.handoff?.pushed], ['waiting', 'plan', 20, true], 'بعد الخطة: تنتظر، 20%، والفرع مرفوع');
    assert.equal(remoteSha(cur.branch), git(repoA, ['rev-parse', cur.branch]), 'الفرع على المستودع البعيد');
    assert.match(cur.handoff!.summaryAr, /«Notes line» · 20% · /);
    assert.match(cur.handoff!.summaryAr, new RegExp(`رُفع: الفرع على \`${cur.branch}\``));
    assert.match(cur.handoff!.summaryAr, /آخر عمل: 📝 التخطيط · Claude.*«Asus»: 1\. أضف سطراً/);
    assert.match(cur.handoff!.summaryAr, /التالي: 📝 الخطة جاهزة/);
    decideStep(ctxA, t.id, cur.waiting!.stepId, 'approve');
    await waitForTask(t.id);
    cur = get(t.id);
    const exec = cur.steps.find((s) => s.role === 'execute')!;
    assert.deepEqual([cur.waiting?.kind, cur.handoff?.percent, cur.handoff?.pushed, cur.handoff?.commit], ['step', 50, true, exec.commit], 'بعد التنفيذ: 50%، والإيداع مرفوع');
    assert.equal(remoteSha(cur.branch), exec.commit, 'آخر إيداع على المستودع البعيد');
    assert.deepEqual(cur.handoff!.files, ['notes.txt']);
    assert.match(cur.handoff!.summaryAr, /رُفع: 1 إيداع تنفيذ/);
    assert.match(cur.handoff!.summaryAr, /- الملفات: notes\.txt/);
    assert.ok(listRoomPosts(readBridge(bk, dir), 'acct', { limit: 50 }).some((p) => p.body.includes('أُودع ورُفع إلى')), 'والغرفة تقول: أُودع ورُفع');
    assert.equal(git(repoA, ['rev-parse', 'main']), remoteSha('main'), 'والرئيسي لم يُمسّ');
    passed.push('اختبار الرفع و«أين وصلنا» (فرع المهمة يُرفع بعد كل خطوة، والخلاصة: النسبة وماذا رُفع وأين وآخر عمل والتالي والملفات، والرئيسي لا يُمسّ) بنجاح.');

    // ===================== 2. «▶️ أكمل من هنا» على جهاز آخر =====================
    assert.throws(() => startTask(ctxB, t.id), /أكمل من هنا/, 'التشغيل على غير جهاز التنفيذ يدلّ على «أكمل من هنا»');
    const moved = continueHere(ctxB, t.id);
    assert.deepEqual([moved.runDevice.name, moved.status, moved.waiting?.kind], ['MacBook', 'waiting', 'step'], 'انتقلت إلى الماك وما زالت تنتظر قرارك');
    assert.deepEqual([git(repoB, ['branch', '--show-current']), git(repoB, ['rev-parse', 'HEAD'])], [cur.branch, exec.commit], 'والفرع مجلوب على الماك عند آخر إيداع');
    assert.match(read(path.join(repoB, 'notes.txt')), /exec on asus/, 'وعمل Asus موجود هناك');
    assert.ok(listRoomPosts(readBridge(bk, dir), 'acct', { limit: 50 }).some((p) => p.body.includes('انتقلت من «Asus» إلى «MacBook»')));
    decideStep(ctxB, t.id, moved.waiting!.stepId, 'approve');
    await waitForTask(t.id);
    cur = get(t.id);
    const review = cur.steps.find((s) => s.role === 'review')!;
    assert.deepEqual([review.device, cur.waiting?.kind, cur.handoff?.percent], ['MacBook', 'step', 65], 'المراجعة جرت على الماك');
    const reviewPrompt = prompts.filter((p) => p.role === 'review').pop()!;
    assert.equal(reviewPrompt.dir, repoB);
    assert.match(reviewPrompt.prompt, /أين وصلنا \(من Second Brain\)/, 'وكل دور يقرأ «أين وصلنا»');
    const reviewPost = listRoomPosts(readBridge(bk, dir), 'acct', { limit: 50 }).filter((p) => p.body.startsWith('🔍 المراجعة')).pop()!;
    assert.ok(!reviewPost.body.includes('{"verdict"'), 'رسالة المراجع في الغرفة بلا JSON خام');
    assert.match(reviewPost.body, /✅ الحكم: مقبول: سليم/);
    decideStep(ctxB, t.id, cur.waiting!.stepId, 'approve');
    await waitForTask(t.id);
    cur = get(t.id);
    assert.deepEqual([cur.waiting?.kind, cur.handoff?.percent], ['final', 90]);
    assert.throws(() => mergeTask(ctxB, t.id), /بعد اعتمادك النهائي/, 'لا دمج قبل الاعتماد النهائي');
    decideStep(ctxB, t.id, cur.waiting!.stepId, 'approve');
    cur = get(t.id);
    assert.deepEqual([cur.status, cur.handoff?.percent], ['done', 95]);
    assert.match(cur.handoff!.nextAr, /ادمج في main/);
    passed.push('اختبار «▶️ أكمل من هنا» (يجلب الفرع إلى الجهاز الآخر عند آخر إيداع، وينقل المهمة وهي تنتظر قرارك، ثم تكمل هناك حتى الاعتماد النهائي، وكل دور يقرأ «أين وصلنا»، ورسالة المراجع بلا JSON خام) بنجاح.');

    // ===================== 3. «🔀 ادمج في الرئيسي» =====================
    const merged = mergeTask(ctxB, t.id);
    assert.ok(merged.merged && merged.merged.pushed && merged.merged.device === 'MacBook', 'دُمجت ورُفعت');
    assert.equal(remoteSha('main'), merged.merged!.commit, 'الرئيسي على البعيد هو إيداع الدمج');
    assert.match(git(repoB, ['log', '-1', '--format=%s', 'main']), /Second Brain: دمج «Notes line»/);
    assert.equal(git(repoB, ['branch', '--show-current']), 'main');
    assert.equal(merged.handoff?.percent, 100);
    assert.throws(() => mergeTask(ctxB, t.id), /دُمجت من قبل/);
    // 5.7.1: جهاز آخر لم يصله خبر الدمج بعد (المهمة عنده مكتملة بلا «دُمجت») فضغط الدمج: لا دمج ثانٍ ولا نجاح كاذب
    const mainBefore = remoteSha('main');
    writeBridgeRecord(bk, 'task', { ...get(t.id), merged: null, updatedAt: new Date().toISOString() }, dir);
    git(repoA, ['switch', '-q', 'main']);
    const again = mergeTask(ctxA, t.id);
    assert.ok(again.merged && /كان فرع المهمة مدموجاً/.test(again.merged.noteAr), 'يقول: كان مدموجاً من قبل');
    assert.equal(remoteSha('main'), mainBefore, 'ولا إيداع دمج ثانٍ');
    assert.ok(listRoomPosts(readBridge(bk, dir), 'acct', { limit: 80 }).some((p) => p.body.includes('كان فرع المهمة مدموجاً')), 'والغرفة تقول ذلك لا «دُمجت» مرة ثانية');
    // تعارض: مهمة ثانية تعدّل notes.txt، والرئيسي تغيّر في السطر نفسه
    git(repoA, ['switch', '-q', 'main']);
    git(repoA, ['pull', '-q', 'origin', 'main']);
    const t2 = createTask(bk, { ...input, title: 'Conflict line', approvalMode: 'plan_and_final', roles: { ...input.roles, review: 'none' } }, dir).task;
    startTask(ctxA, t2.id);
    await waitForTask(t2.id);
    decideStep(ctxA, t2.id, get(t2.id).waiting!.stepId, 'approve');
    await waitForTask(t2.id);
    decideStep(ctxA, t2.id, get(t2.id).waiting!.stepId, 'approve');
    assert.equal(get(t2.id).status, 'done');
    git(repoB, ['pull', '-q', 'origin', 'main']);
    fs.appendFileSync(path.join(repoB, 'notes.txt'), 'change on main\n');
    git(repoB, ['commit', '-qam', 'main change']);
    git(repoB, ['push', '-q', 'origin', 'main']);
    assert.throws(() => mergeTask(ctxA, t2.id), /تعارض عند الدمج.*أُلغي الدمج كاملاً/, 'التعارض يُشرح');
    assert.equal(fs.existsSync(path.join(repoA, '.git', 'MERGE_HEAD')), false, 'ولا يبقى المستودع في منتصف الدمج');
    assert.deepEqual([git(repoA, ['status', '--porcelain']), get(t2.id).merged], ['', null], 'والمستودع نظيف، والمهمة لم تُعلَّم مدموجة');
    passed.push('اختبار «🔀 ادمج في الرئيسي» (بعد الاعتماد النهائي وحده، دمج ورفع من الجهاز الآخر، ومرة واحدة، والتعارض يُلغى كاملاً والمستودع كما كان) بنجاح.');

    // ===================== 4. حمايات الاستمرارية =====================
    const repoC = makeRepo(path.join(base, 'local-only'), null);
    const ctxC: RunContext = { ...ctxA, projectPath: repoC };
    const t3 = createTask(bk, { ...input, projectPath: repoC, title: 'Local only' }, dir).task;
    startTask(ctxC, t3.id);
    await waitForTask(t3.id);
    cur = get(t3.id);
    assert.deepEqual([cur.handoff?.pushed, /لا مستودع بعيد/.test(cur.handoff!.remoteNoteAr)], [false, true], 'بلا مستودع بعيد: «لم يُرفع» بسببه');
    assert.match(cur.handoff!.summaryAr, /لم يُرفع بعد: لا مستودع بعيد/);
    assert.throws(() => continueHere(ctxB, t3.id), /لم يُرفع/, 'ولا يُكمل من جهاز آخر');
    assert.deepEqual(pushTaskBranch(repoC, 'main'), { pushed: false, commit: '', noteAr: 'اسم فرع المهمة غير صالح.' }, 'الرفع لفرع مهمة sb/ وحده');
    // مهمة تعمل الآن على جهاز آخر (حديثة) لا تُنقل، والمنقطعة (قديمة) تُنقل
    const runningNow = writeBridgeRecord(bk, 'task', { ...get(t.id), id: 'W-aaaaaaaaaaaa', status: 'running', merged: null, updatedAt: new Date().toISOString() }, dir);
    assert.throws(() => continueHere(ctxA, runningNow.id), /تعمل الآن على «MacBook»/, 'تعمل الآن هناك: أوقفها أولاً');
    passed.push('اختبار حمايات الاستمرارية (مشروع بلا مستودع بعيد: «لم يُرفع» بسببه ولا نقل، والرفع لفرع المهمة وحده، ومهمة تعمل الآن على جهاز آخر لا تُنقل) بنجاح.');

    // ===================== 5. دوال نقية، والتحقق، والمزامنة، والمسارات، والواجهة =====================
    assert.equal(stripVerdictJson('راجعت.\n{"verdict":"changes","summaryAr":"x","reasons":[]}'), 'راجعت.');
    assert.equal(stripVerdictJson('أ\n```json\n{"verdict":"accepted","summaryAr":"x","reasons":[]}\n```\nب'), 'أ\n\nب');
    assert.equal(stripVerdictJson('{ ليس JSON "verdict"'), '{ ليس JSON "verdict"', 'ما ليس JSON يبقى');
    // 5.7.1 (ISS-081): حكم Antigravity الحقيقي: الحقول أبجدية (reasons أولاً) وبعد النص، وفيه \u003e
    const agyReview = 'راجعت التغييرات، النتيجة **مقبول**:\n- سليم.\n{"reasons":["علامة الاقتباس \\u003e صحيحة","لا حذف"],"summaryAr":"مقبول","verdict":"accepted"}';
    assert.deepEqual(parseVerdict(agyReview), { accepted: true, summaryAr: 'مقبول', reasons: ['علامة الاقتباس > صحيحة', 'لا حذف'] }, 'الحكم يُقرأ بأي ترتيب للحقول');
    assert.equal(stripVerdictJson(agyReview), 'راجعت التغييرات، النتيجة **مقبول**:\n- سليم.', 'ويُحذف من النص المعروض');
    assert.equal(parseVerdict('نص {"a":1} ثم {"summaryAr":"x","verdict":"changes","reasons":[]} انتهى')?.accepted, false, 'وفي وسط النص');
    assert.equal(parseVerdict('{"verdict":"maybe"}'), null);
    assert.ok(UNTRUSTED_RULE_AR.includes('‹ و ›'), 'والتعليمات تشرح ‹ › للوكيل');
    const plain = validateTask({ ...get(t.id) });
    assert.deepEqual([plain.handoff?.percent, plain.merged?.pushed, percentOf(plain)], [100, true, 100], 'التحقق يحفظ «أين وصلنا» والدمج');
    const h = buildHandoff({ ...plain, status: 'stopped', merged: null, statusNoteAr: '⏸️ متوقفة: انتهت الحصة.' }, { pushed: false, commit: '', noteAr: 'تعذّر الرفع: شبكة.' }, 'Asus', '2026-12-14T10:00:00.000Z');
    assert.deepEqual([h.pushed, h.remoteNoteAr], [false, 'تعذّر الرفع: شبكة.']);
    assert.match(h.nextAr, /«▶️ أكمل من هنا» على جهاز آخر/);
    assert.match(buildStepPrompt(get(t.id), 'audit', '', ctxA), /أين وصلنا \(من Second Brain\)/);
    assert.ok(compareSemver(MIN_SYNC_APP_VERSION, '5.7.0') >= 0, 'الحد الأدنى للمزامنة 5.7.0 أو أعلى (ISS-072)');
    const routes = getRoomRoutes().map((r) => `${r.method} ${r.path}${r.commanderOnly ? ' (قائد)' : ''}`);
    for (const r of ['POST /api/room/task/continue (قائد)', 'POST /api/room/task/merge (قائد)']) assert.ok(routes.includes(r), r);
    const view = read(path.join(getSystemRootDir(), 'src', 'features', 'dashboard-app', 'public', 'room-view.js'));
    assert.ok(view.includes('▶️ أكمل من هنا') && view.includes('/api/room/task/continue') && view.includes('/api/room/task/merge') && view.includes("'progressbar'"), 'الأزرار وشريط النسبة');
    assert.ok(!view.includes("style: 'width"), 'العرض بـ CSSOM لا بخاصية style (CSP)');
    passed.push('اختبار الدوال والتحقق والمزامنة (نص المراجع بلا JSON، والنسبة، والخلاصة بعد رفع فاشل، والتحقق يحفظ الحقول، والحد الأدنى 5.7.0) والمسارات والواجهة بنجاح.');
  } finally {
    setAutomationNotifier(null);
    fs.rmSync(base, { recursive: true, force: true });
  }
  return passed;
}

function read(file: string): string {
  return fs.readFileSync(file, 'utf-8');
}
