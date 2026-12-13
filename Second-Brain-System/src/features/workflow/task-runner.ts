/**
 * ============================================================================
 * الملف: src/features/workflow/task-runner.ts
 * القسم: Features -> Workflow (مدير العمل، الإصدار 5.6.0 — docs/21 القسم 5 والقرارات 1 و 7 و 8 و 12 و 15 و 16)
 * Hint بالعربي: يشغّل فريق المهمة دوراً بعد دور في الخلفية، على جهاز التنفيذ، داخل فرع المهمة:
 *               📝 التخطيط (قراءة) ← ✋ اعتمادك ← 🔧 التنفيذ (تعديل داخل المجلد، ثم إيداع محلي) ← 🔍 المراجعة (حكم منظّم)
 *               ← ✅ التدقيق والخلاصة ← ✋ اعتمادك النهائي.
 *               - نمط «في كل خطوة»: انتظار بعد كل خطوة. ونمط «بعد الخطة وفي النهاية»: بعد الخطة وبعد الخلاصة.
 *               - رفض المراجع: يعود إلى المنفّذ بأسبابه (مرة أو مرتين حسب المهمة)، ثم يتوقف ويسألك. والحكم غير المفهوم يسألك.
 *               - «↩️ أعد مع ملاحظة»: الخطة تُعاد خطةً، وغيرها يعود إلى المنفّذ بملاحظتك.
 *               - الإيقاف والانقطاع وحد الاشتراك: الخطوة «متوقفة» بسببها، و«▶️ أكمل» يعيدها.
 *               - بعد كل خطوة: رسالة في الغرفة. وعند الانتظار والاكتمال والتوقف: تنبيه وإشعار.
 *               - الحالة كلها في سجل المهمة (task/<id>)، فتظهر على كل الأجهزة. والدمج في الرئيسي في 5.7.0.
 * ============================================================================
 */

import * as crypto from 'node:crypto';
import { readBridge, resolveBridgeDir, writeBridgeRecord } from '../agent-bridge/bridge-store.ts';
import type { StepRecord, TaskRecord } from '../agent-bridge/bridge-types.ts';
import { UNTRUSTED_RULE_AR, wrapUntrusted } from '../assistant/untrusted-content.ts';
import { emitAutomationEvent } from '../automation/event-bus.ts';
import { listRoomPosts, postToRoom } from '../project-room/room-service.ts';
import { redactSecrets } from '../../shared/secret-redaction.ts';
import { branchDiff, changedFiles, commitDiff, commitTaskStep, gitState, resolveDirty, switchToTaskBranch, type DirtyAction } from './git-ops.ts';
import { ROLE_LABELS_AR, RunnerError, runStep, type LocalTarget, type Role, type RunInput, type RunResult } from './runners.ts';
import { DirtyRepoError, engineLabelAr } from './task-service.ts';

/** مهلة الخطوة الواحدة */
export const STEP_TIMEOUT_MS = 30 * 60 * 1000;

/** سياق التشغيل على هذا الجهاز */
export interface RunContext {
  bk: Buffer;
  dir?: string;
  projectPath: string;
  projectName: string;
  device: { id: string; name: string };
  /** محرّك محلي ← عنوانه ومفتاحه (من مصادر النماذج والخزنة) */
  locals?: Record<string, LocalTarget>;
  claudeCliPath?: string;
  timeoutMs?: number;
  /** للاختبارات: محرّك بديل */
  runner?: (input: RunInput) => Promise<RunResult>;
  now?: () => Date;
}

/** المهام العاملة الآن على هذا الجهاز */
const running = new Map<string, { ac: AbortController; done: Promise<void> }>();

export function isTaskRunning(id: string): boolean {
  return running.has(id);
}

/** للاختبارات: انتظار انتهاء تشغيل مهمة */
export async function waitForTask(id: string): Promise<void> {
  await running.get(id)?.done;
}

type Next =
  | { action: 'run'; role: Role; engine: string; noteAr: string }
  | { action: 'wait'; kind: 'plan' | 'step' | 'final' | 'review'; stepId: string; noteAr: string }
  | { action: 'none' };

function auditEngine(task: TaskRecord): string {
  return task.roles.audit === 'both' ? 'claude' : task.roles.audit;
}

/** الخلاصة الأخيرة: تدقيق ليس بعده تدقيق ثانٍ (في «الاثنان»: تدقيق Antigravity بعد Claude) */
function isFinal(task: TaskRecord, s: StepRecord): boolean {
  return s.role === 'audit' && (task.roles.audit !== 'both' || s.engine === 'antigravity');
}

function executesSincePlan(task: TaskRecord): number {
  let n = 0;
  for (let i = task.steps.length - 1; i >= 0; i -= 1) {
    const s = task.steps[i];
    if (s.role === 'plan' && s.status === 'done') break;
    if (s.role === 'execute' && s.status === 'done') n += 1;
  }
  return n;
}

function reviewNote(s: StepRecord): string {
  const v = s.verdict;
  return `ملاحظات المراجع (${engineLabelAr(s.engine)}): ${v?.summaryAr ?? ''}${v?.reasons.length ? `\n${v.reasons.map((r) => `- ${r}`).join('\n')}` : ''}`;
}

/**
 * Hint بالعربي: الخطوة التالية من حالة المهمة (دالة نقية، مفصولة للاختبار).
 */
export function decideNext(task: TaskRecord): Next {
  const run = (role: Role, noteAr = ''): Next => ({ action: 'run', role, engine: role === 'audit' ? auditEngine(task) : task.roles[role], noteAr });
  const afterRole = (s: StepRecord): Next => {
    if (s.role === 'plan') return run('execute');
    if (s.role === 'execute') return task.roles.review === 'none' ? run('audit') : run('review');
    if (s.role === 'review') return run('audit');
    if (task.roles.audit === 'both' && s.engine === 'claude') return { action: 'run', role: 'audit', engine: 'antigravity', noteAr: '' };
    return { action: 'none' };
  };
  const last = task.steps[task.steps.length - 1];
  if (!last) return run('plan');
  if (last.status === 'running') return { action: 'none' };
  // متوقفة أو فشلت: تُعاد الخطوة نفسها بملاحظتها
  if (last.status !== 'done') {
    const denied = last.status === 'failed' && last.errorAr.startsWith('🛡️') && !last.noteAr.includes(DENIED_RETRY_NOTE_AR);
    return { action: 'run', role: last.role, engine: last.engine, noteAr: denied ? [last.noteAr, DENIED_RETRY_NOTE_AR].filter(Boolean).join('\n\n') : last.noteAr };
  }
  if (last.decision?.kind === 'redo') {
    const base = last.decision.noteAr.trim() ? `ملاحظة القائد: ${last.decision.noteAr.trim()}` : '';
    if (last.role === 'plan') return run('plan', base);
    const extra = last.role === 'review' && last.verdict && !last.verdict.accepted ? reviewNote(last) : '';
    return run('execute', [base, extra].filter(Boolean).join('\n\n'));
  }
  if (last.decision?.kind === 'approve') return isFinal(task, last) ? { action: 'none' } : afterRole(last);
  // بلا قرار بعد
  if (last.role === 'review') {
    const v = last.verdict;
    if (!v || !v.accepted) {
      const rounds = executesSincePlan(task);
      if (v && rounds <= task.retries) return run('execute', reviewNote(last));
      return {
        action: 'wait',
        kind: 'review',
        stepId: last.id,
        noteAr: v ? `🔍 رفض المراجع التنفيذ ${rounds} مرة. اعتمده كما هو، أو أعده إلى المنفّذ بملاحظتك.` : '🔍 لم يُفهم حكم المراجع. اقرأ رده، ثم اعتمد التنفيذ أو أعده.',
      };
    }
    if (task.approvalMode === 'every_step') return { action: 'wait', kind: 'step', stepId: last.id, noteAr: '🔍 قبِل المراجع التنفيذ. اعتمد لتكمل إلى التدقيق.' };
    return afterRole(last);
  }
  if (last.role === 'plan') return { action: 'wait', kind: 'plan', stepId: last.id, noteAr: '📝 الخطة جاهزة: اعتمدها ليبدأ التنفيذ، أو أعدها بملاحظتك.' };
  if (isFinal(task, last)) return { action: 'wait', kind: 'final', stepId: last.id, noteAr: '🧾 الخلاصة جاهزة: اعتمادك النهائي.' };
  if (task.approvalMode === 'every_step') return { action: 'wait', kind: 'step', stepId: last.id, noteAr: `${ROLE_LABELS_AR[last.role]} انتهت: اعتمدها لتكمل، أو أعدها بملاحظتك.` };
  return afterRole(last);
}

function lastDone(task: TaskRecord, role: Role): StepRecord | undefined {
  return [...task.steps].reverse().find((s) => s.role === role && s.status === 'done');
}

/** 5.6.1 (ISS-076): Git يتولاه Second Brain. والمحرّك لا يقرأ .git (agy يرفضه فيُلغى الرد كله) */
const GIT_RULE_AR = 'Git يتولاه Second Brain وحده: هو ينشئ الفرع، ويودِع التغييرات بعد التنفيذ تلقائياً، ويعطيك الفرق ومعلومات الإيداع أدناه. فلا تضع خطوات Git في الخطة، ولا تشغّل git، ولا تقرأ مجلد .git ولا ما فيه.';

/** ملاحظة الإعادة التلقائية بعد إذن ممنوع */
export const DENIED_RETRY_NOTE_AR = '🛡️ توقفت المحاولة السابقة لأنك طلبت إذناً ممنوعاً. اعمل بما هو مسموح وحده: ملفات المشروع خارج مجلد .git، والفرق والمعلومات المرفقة هنا. بلا أوامر طرفية ولا روابط.';

const ROLE_RULES_AR: Record<Role, string> = {
  plan: 'دورك: 📝 المخطِّط. اقرأ من ملفات المشروع ما يلزم (قراءة فقط، لا تعدّل أي ملف)، ثم اكتب خطة تنفيذ مرقّمة قصيرة وواضحة: الخطوات، والملفات المتوقع تغييرها، وكيف نتحقق من النجاح. وإن كان الهدف غامضاً فاكتب أسئلتك للقائد في آخر الخطة.',
  execute: 'دورك: 🔧 المنفّذ. نفّذ الخطة المعتمدة بتعديل ملفات المشروع داخل هذا المجلد وحده. لا تشغّل أوامر طرفية، ولا تقرأ ملفات .env أو الأسرار، ولا تلمس ما خارج المجلد. وفي النهاية اكتب بإيجاز: ماذا غيّرت، وفي أي ملفات، وما الذي لم تستطع فعله ولماذا.',
  review: 'دورك: 🔍 المراجع. راجع التغييرات (الفرق أدناه) مقابل الهدف والخطة، واقرأ من الملفات ما يلزم (قراءة فقط، لا تعدّل شيئاً). ثم اكتب في آخر ردك سطراً واحداً بصيغة JSON وحده، هكذا:\n{"verdict":"accepted","summaryAr":"خلاصة حكمك بالعربية","reasons":["سبب أو ملاحظة"]}\nواجعل verdict إما "accepted" (مقبول) أو "changes" (يحتاج تعديلاً، والأسباب ما يجب إصلاحه).',
  audit: 'دورك: ✅ المدقّق. دقّق العمل كله (الفرق أدناه) مقابل الهدف والخطة (قراءة فقط، لا تعدّل شيئاً)، واكتب خلاصة للقائد بالعربية: ما تم، والملفات، والمخاطر أو ما ينقص، ثم توصيتك: اعتماد أم إعادة، ولماذا.',
};

/**
 * Hint بالعربي: نص الدور: القاعدة الأمنية، والمشروع والمهمة، وتعليمات الدور، والخطة المعتمدة، وملاحظة القائد،
 *               ثم ما هو غير موثوق داخل وسومه (الفرق، وما كتبه المنفّذ، والغرفة). والأسرار تُحذف.
 */
export function buildStepPrompt(task: TaskRecord, role: Role, noteAr: string, ctx: Pick<RunContext, 'projectName' | 'projectPath' | 'bk' | 'dir'>): string {
  const parts: string[] = [
    UNTRUSTED_RULE_AR,
    `أنت عضو في فريق Second Brain يعمل على مشروع «${ctx.projectName}» في هذا المجلد. اكتب ردك بالعربية.`,
    `المهمة: «${task.title}»${task.goal ? `\nالهدف: ${task.goal}` : ''}`,
    ROLE_RULES_AR[role],
    GIT_RULE_AR,
  ];
  if (task.branch) parts.push(`معلومات Git (من Second Brain): الفرع «${task.branch}» من «${task.baseBranch || 'الرئيسي'}».${(() => {
    const ex = lastDone(task, 'execute');
    return ex?.commit ? ` وآخر إيداع للتنفيذ ${ex.commit.slice(0, 10)} غيّر: ${ex.files.slice(0, 20).join('، ')}.` : '';
  })()}`);
  const plan = lastDone(task, 'plan');
  if (plan && role !== 'plan') parts.push(`الخطة المعتمدة (اعتمدها القائد):\n${plan.text}`);
  if (role === 'plan' && plan) parts.push(wrapUntrusted('الخطة السابقة', plan.text, 12000));
  if (noteAr) parts.push(noteAr);
  const exec = lastDone(task, 'execute');
  if (role === 'execute' && exec) parts.push(wrapUntrusted('ما كتبه المنفّذ في المحاولة السابقة', exec.text, 6000));
  try {
    if (role === 'review' && exec) {
      parts.push(wrapUntrusted('ما كتبه المنفّذ', exec.text, 6000));
      parts.push(exec.commit ? wrapUntrusted('فرق التغييرات', commitDiff(ctx.projectPath, exec.commit)) : 'لم يغيّر المنفّذ أي ملف.');
    }
    if (role === 'audit') {
      if (exec) parts.push(wrapUntrusted('ما كتبه المنفّذ', exec.text, 6000));
      const review = lastDone(task, 'review');
      if (review) parts.push(wrapUntrusted('حكم المراجع', review.text, 4000));
      const firstAudit = task.roles.audit === 'both' ? lastDone(task, 'audit') : undefined;
      if (firstAudit) parts.push(wrapUntrusted('خلاصة المدقّق الأول (Claude)', firstAudit.text, 6000));
      if (task.baseBranch && task.branch) parts.push(wrapUntrusted('فرق المهمة كلها', branchDiff(ctx.projectPath, task.baseBranch, task.branch)));
    }
  } catch (err) {
    parts.push(`(تعذّر جلب الفرق: ${err instanceof Error ? err.message.split('\n')[0] : String(err)})`);
  }
  const posts = listRoomPosts(readBridge(ctx.bk, ctx.dir ?? resolveBridgeDir()), task.projectId, { limit: 12 });
  if (posts.length) parts.push(wrapUntrusted('غرفة المشروع (آخر الرسائل)', posts.map((p) => `[${p.fromName}] ${p.body}`).join('\n\n'), 8000));
  return redactSecrets(parts.join('\n\n')).text;
}

/** حفظ المهمة بعد قراءتها من جديد (الملغاة لا يُكتب فوقها) */
function update(ctx: RunContext, id: string, fn: (t: TaskRecord) => TaskRecord): TaskRecord | null {
  const dir = ctx.dir ?? resolveBridgeDir();
  const cur = readBridge(ctx.bk, dir).tasks.get(id);
  if (!cur || cur.status === 'cancelled' || cur.status === 'done') return null;
  const next = fn(cur);
  return writeBridgeRecord(ctx.bk, 'task', { ...next, updatedAt: (ctx.now?.() ?? new Date()).toISOString() }, dir);
}

function say(ctx: RunContext, task: TaskRecord, body: string): void {
  try {
    postToRoom(ctx.bk, { projectId: task.projectId, from: 'assistant', device: ctx.device.name, body, taskId: task.id }, ctx.dir ?? resolveBridgeDir(), ctx.now?.() ?? new Date());
  } catch {
    // الغرفة إعلامية: لا تُفشل المهمة
  }
}

function emit(type: 'workflow.waiting' | 'workflow.done' | 'workflow.stopped', task: TaskRecord, ctx: RunContext, noteAr: string, stage: string): void {
  emitAutomationEvent({ type, taskId: task.id, title: task.title, projectId: task.projectId, projectName: ctx.projectName, noteAr, stage }, ctx.now?.() ?? new Date());
}

function short(s: string, n: number): string {
  const t = s.trim();
  return t.length > n ? `${t.slice(0, n)}…` : t;
}

/**
 * Hint بالعربي: حلقة التشغيل: تنفّذ الأدوار حتى انتظار القائد، أو توقف، أو نهاية.
 */
async function loop(id: string, ctx: RunContext, ac: AbortController): Promise<void> {
  const now = () => ctx.now?.() ?? new Date();
  for (let guard = 0; guard < 24; guard += 1) {
    const task = readBridge(ctx.bk, ctx.dir ?? resolveBridgeDir()).tasks.get(id);
    if (!task || task.status === 'cancelled' || task.status === 'done') return;
    const next = decideNext(task);
    if (next.action === 'none') {
      update(ctx, id, (t) => ({ ...t, status: 'stopped', statusNoteAr: '⏸️ لا خطوة تالية معروفة: راجع المهمة.' }));
      return;
    }
    if (next.action === 'wait') {
      const saved = update(ctx, id, (t) => ({ ...t, status: 'waiting', waiting: { kind: next.kind, stepId: next.stepId }, statusNoteAr: next.noteAr }));
      if (saved) {
        say(ctx, saved, `✋ «${saved.title}»: ${next.noteAr}`);
        emit('workflow.waiting', saved, ctx, next.noteAr, `${next.kind}:${next.stepId}`);
      }
      return;
    }
    const step: StepRecord = {
      id: `S-${crypto.randomBytes(5).toString('hex')}`,
      role: next.role,
      engine: next.engine,
      status: 'running',
      device: ctx.device.name,
      startedAt: now().toISOString(),
      endedAt: null,
      text: '',
      denials: [],
      verdict: null,
      files: [],
      commit: '',
      errorAr: '',
      noteAr: next.noteAr.slice(0, 4000),
      decision: null,
    };
    const label = `${ROLE_LABELS_AR[next.role]} · ${engineLabelAr(next.engine)}`;
    const started = update(ctx, id, (t) => ({ ...t, status: 'running', waiting: null, statusNoteAr: `⚙️ ${label} يعمل الآن على «${ctx.device.name}».`, steps: [...t.steps, step] }));
    if (!started) return;
    const finish = (patch: Partial<StepRecord>, taskPatch: Partial<TaskRecord>) =>
      update(ctx, id, (t) => ({ ...t, ...taskPatch, steps: t.steps.map((s) => (s.id === step.id ? { ...s, ...patch, endedAt: now().toISOString() } : s)) }));
    try {
      const st = gitState(ctx.projectPath);
      if (st.branch !== started.branch) throw new RunnerError('failed', `المشروع لم يعد على فرع المهمة (${started.branch})، بل على «${st.branch || '؟'}».`);
      const before = next.role === 'execute' ? [] : changedFiles(ctx.projectPath);
      const prompt = buildStepPrompt(started, next.role, next.noteAr, ctx);
      const r = await (ctx.runner ?? runStep)({
        engine: next.engine,
        role: next.role,
        prompt,
        projectDir: ctx.projectPath,
        timeoutMs: ctx.timeoutMs ?? STEP_TIMEOUT_MS,
        signal: ac.signal,
        local: ctx.locals?.[next.engine] ?? null,
        claudeCliPath: ctx.claudeCliPath,
      });
      let files: string[] = [];
      let commit = '';
      const denials = [...r.denials];
      if (next.role === 'execute') {
        const c = commitTaskStep(ctx.projectPath, `Second Brain: ${started.title} — تنفيذ (${engineLabelAr(next.engine)})`);
        if (c) {
          files = c.files;
          commit = c.sha;
        }
      } else {
        // دور قراءة غيّر ملفات؟ يُسجَّل ممنوعاً ظاهراً للقائد (والتغيير يبقى غير مودَع ليراه)
        const extra = changedFiles(ctx.projectPath).filter((f) => !before.includes(f));
        if (extra.length) denials.push(`غيّر ملفات وهو دور قراءة: ${extra.slice(0, 10).join('، ')}`);
      }
      const saved = finish({ status: 'done', text: r.text.slice(0, 40000), denials, verdict: r.verdict, files, commit }, {});
      if (!saved) return;
      const verdictLine = r.verdict ? `\n${r.verdict.accepted ? '✅ الحكم: مقبول' : '↩️ الحكم: يحتاج تعديلاً'}` : '';
      say(
        ctx,
        saved,
        `${label} · «${saved.title}»\n${short(r.text, 1500)}${verdictLine}${files.length ? `\n📁 تغيّر ${files.length} ملفاً (إيداع محلي في ${saved.branch})` : ''}${denials.length ? `\n🛡️ مُنع: ${denials.slice(0, 5).join('؛ ')}` : ''}`
      );
    } catch (err) {
      const re = err instanceof RunnerError ? err : new RunnerError('failed', err instanceof Error ? err.message.split('\n')[0] : String(err));
      const halted = re.kind === 'aborted' || re.kind === 'auth' || re.kind === 'limit';
      // 5.6.1: إذن ممنوع ← تُعاد الخطوة تلقائياً مرة بملاحظة الإعادة، ثم تتوقف وتسأل
      if (re.kind === 'denied' && !step.noteAr.includes(DENIED_RETRY_NOTE_AR)) {
        const saved = finish({ status: 'failed', errorAr: re.message }, {});
        if (!saved) return;
        say(ctx, saved, `«${saved.title}»: ${label}: ${re.message} أُعيدت تلقائياً مرة بملاحظة.`);
        continue;
      }
      const note = `⏸️ ${label} ${halted ? 'متوقفة' : 'تعثّرت'}: ${re.message} «▶️ أكمل» يعيدها.`;
      const saved = finish({ status: halted ? 'stopped' : 'failed', errorAr: re.message }, { status: 'stopped', waiting: null, statusNoteAr: note });
      if (saved) {
        say(ctx, saved, `«${saved.title}»: ${note}`);
        emit('workflow.stopped', saved, ctx, note, `stop:${step.id}`);
      }
      return;
    }
  }
  update(ctx, id, (t) => ({ ...t, status: 'stopped', statusNoteAr: '⏸️ توقفت بعد خطوات كثيرة متتالية: راجع المهمة ثم أكمل.' }));
}

/**
 * Hint بالعربي: تشغيل مهمة (أو إكمالها) على هذا الجهاز. لا تنتظر انتهاءها: تعود فور البدء.
 *               ترمي DirtyRepoError إن كانت تغييرات غير مودَعة على فرع آخر حتى يختار القائد.
 */
export function startTask(ctx: RunContext, id: string, dirtyAction: DirtyAction | null = null): TaskRecord {
  const dir = ctx.dir ?? resolveBridgeDir();
  const task = readBridge(ctx.bk, dir).tasks.get(id);
  if (!task) throw new Error('المهمة غير موجودة.');
  if (running.has(id)) throw new Error('المهمة تعمل الآن.');
  if (task.status !== 'ready' && task.status !== 'stopped') throw new Error(task.status === 'waiting' ? 'المهمة تنتظر قرارك: اعتمد أو أعد.' : 'المهمة منتهية.');
  if (task.runDevice.id !== ctx.device.id) throw new Error(`تُنفَّذ هذه المهمة على «${task.runDevice.name}». التشغيل على جهاز آخر يأتي في 5.8.0.`);
  if (!task.branch) throw new Error('المهمة بلا فرع على هذا الجهاز.');
  const st = gitState(ctx.projectPath);
  if (!st.isRepo) throw new Error(st.problemAr ?? 'المشروع ليس مستودع Git.');
  if (st.branch !== task.branch && st.dirtyCount) {
    if (!dirtyAction) throw new DirtyRepoError(st);
    resolveDirty(ctx.projectPath, dirtyAction, task.title);
  }
  switchToTaskBranch(ctx.projectPath, task.branch);
  const ac = new AbortController();
  const saved = update(ctx, id, (t) => ({ ...t, status: 'running', waiting: null, statusNoteAr: '⚙️ بدأ مدير العمل.' }));
  if (!saved) throw new Error('تعذّر بدء المهمة.');
  const done = loop(id, ctx, ac)
    .catch((err) => {
      update(ctx, id, (t) => ({ ...t, status: 'stopped', statusNoteAr: `⏸️ خطأ في مدير العمل: ${err instanceof Error ? err.message : String(err)}` }));
    })
    .finally(() => running.delete(id));
  running.set(id, { ac, done });
  return saved;
}

/**
 * Hint بالعربي: قرار القائد على خطوة تنتظره: «approve» أو «redo» بملاحظة. ثم يكمل مدير العمل وحده (على جهاز التنفيذ).
 *               الاعتماد النهائي يُكمل المهمة.
 */
export function decideStep(ctx: RunContext, id: string, stepId: string, kind: 'approve' | 'redo', noteAr = ''): TaskRecord {
  const dir = ctx.dir ?? resolveBridgeDir();
  const task = readBridge(ctx.bk, dir).tasks.get(id);
  if (!task) throw new Error('المهمة غير موجودة.');
  if (task.status !== 'waiting' || task.waiting?.stepId !== stepId) throw new Error('لا قرار ينتظرك على هذه الخطوة.');
  const at = (ctx.now?.() ?? new Date()).toISOString();
  const note = String(noteAr ?? '').trim().slice(0, 4000);
  const final = kind === 'approve' && task.waiting.kind === 'final';
  const saved = update(ctx, id, (t) => ({
    ...t,
    status: final ? 'done' : 'ready',
    waiting: null,
    statusNoteAr: final ? `✅ اعتمدها القائد. الفرع ${t.branch} جاهز، والدمج في الفرع الرئيسي بضغطة يأتي في 5.7.0.` : kind === 'approve' ? '✅ اعتمدها القائد، ويكمل مدير العمل.' : '↩️ أعادها القائد بملاحظة.',
    steps: t.steps.map((s) => (s.id === stepId ? { ...s, decision: { kind, noteAr: note, at } } : s)),
  }));
  if (!saved) throw new Error('تعذّر حفظ القرار.');
  say(ctx, saved, final ? `✅ اعتمد القائد «${saved.title}». ${saved.statusNoteAr}` : `${kind === 'approve' ? '✅ اعتمد' : '↩️ أعاد'} القائد خطوة في «${saved.title}»${note ? `: ${note}` : ''}.`);
  if (final) {
    emit('workflow.done', saved, ctx, saved.statusNoteAr, 'done');
    return saved;
  }
  if (saved.runDevice.id === ctx.device.id) return startTask(ctx, id);
  return saved;
}

/**
 * Hint بالعربي: «⏹️ أوقف»: يوقف المحرّك العامل (فتُحفظ خطوته «متوقفة»)، أو يوقف مهمة تنتظر.
 */
export async function stopTask(ctx: RunContext, id: string): Promise<TaskRecord | null> {
  const r = running.get(id);
  if (r) {
    r.ac.abort();
    await r.done;
    return update(ctx, id, (t) => ({ ...t, status: 'stopped', statusNoteAr: t.statusNoteAr.includes('متوقفة') ? t.statusNoteAr.replace(/أُوقف التشغيل\./, 'أوقفها القائد.') : '⏸️ أوقفها القائد.' }));
  }
  return update(ctx, id, (t) => {
    if (t.status !== 'waiting' && t.status !== 'running') throw new Error('المهمة لا تعمل الآن.');
    return { ...t, status: 'stopped', waiting: null, statusNoteAr: '⏸️ أوقفها القائد. «▶️ أكمل» يعيدها حيث كانت.' };
  });
}

/**
 * Hint بالعربي: المهام «العاملة» على هذا الجهاز بلا محرّك عامل (أُعيد تشغيل البرنامج أو أُطفئ الجهاز): تصير «متوقفة» (القرار 15).
 */
export function recoverStaleTasks(ctx: Pick<RunContext, 'bk' | 'dir' | 'device' | 'now'>, projectId: string): number {
  const dir = ctx.dir ?? resolveBridgeDir();
  let n = 0;
  for (const t of readBridge(ctx.bk, dir).tasks.values()) {
    if (t.projectId !== projectId || t.status !== 'running' || t.runDevice.id !== ctx.device.id || running.has(t.id)) continue;
    const at = (ctx.now?.() ?? new Date()).toISOString();
    writeBridgeRecord(
      ctx.bk,
      'task',
      {
        ...t,
        status: 'stopped',
        statusNoteAr: '⏸️ انقطعت: أُعيد تشغيل البرنامج أو أُطفئ الجهاز. «▶️ أكمل» يعيد الخطوة.',
        steps: t.steps.map((s) => (s.status === 'running' ? { ...s, status: 'stopped', errorAr: 'انقطعت', endedAt: at } : s)),
        updatedAt: at,
      },
      dir
    );
    n += 1;
  }
  return n;
}
