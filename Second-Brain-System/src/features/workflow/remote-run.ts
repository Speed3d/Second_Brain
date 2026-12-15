/**
 * ============================================================================
 * الملف: src/features/workflow/remote-run.ts
 * القسم: Features -> Workflow (التشغيل على جهاز آخر، الإصدار 5.8.0 — docs/21 القسم 10 والقرار 10)
 * Hint بالعربي: مهمة جهاز تنفيذها غير هذا الجهاز تُشغَّل بأمر موقّع «task-run» (device-commands.ts):
 *               - المرسِل (هنا): ينشر سجل المهمة عبر قناة الجسر أولاً (فيصل قبل الأمر)، ثم يرسل الأمر بمفتاح جهازه.
 *                 البدء عن بُعد بعد كلمة المرور الرئيسية (يعدّل كوداً)، والقرار على خطوة يرسل الأمر مع القرار.
 *               - جهاز التنفيذ: يدمج قناة الجسر، ثم يجهّز الفرع في نسخته من المشروع (يُنشئه من الرئيسي ويرفعه إن لم يكن،
 *                 أو يجلبه)، ثم يشغّل مدير العمل هناك. ويعمل والخزنة مقفلة (مفتاح المعرفة المحلي).
 *                 ولا يسأل أحداً هناك: مشروع غير موجود، أو تغييرات غير مودَعة، تُوقف المهمة بسببها في الغرفة.
 *               - 5.8.2: الأمر الذي لا يصل في وقته لا يضيع بصمت: المرسِل يسجّل وقت الإرسال (sentRunAt) فتقول البطاقة «لم يبدأ» بعد
 *                 8 دقائق (lateRunNoteAr)، وجهاز التنفيذ يوقف المهمة بالسبب حين يجده منتهياً (reportExpiredTaskRun).
 *               - buildRunContext: سياق مدير العمل على هذا الجهاز، ومنه المحرّك المحلي بمصادر نماذج هذا الجهاز
 *                 (local:this-ollama:<النموذج> = Ollama جهاز التنفيذ نفسه، كالمكتبي).
 * ============================================================================
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { loadSystemConfig } from '../../core/config-manager.ts';
import { deriveBridgeKey, readBridge, resolveBridgeDir, writeBridgeRecord } from '../agent-bridge/bridge-store.ts';
import type { TaskRecord } from '../agent-bridge/bridge-types.ts';
import { listModelSources } from '../assistant/model-sources.ts';
import { postToRoom } from '../project-room/room-service.ts';
import type { WatchedProjectConfig } from '../../shared/types.ts';
import { createTaskBranch, fetchTaskBranch, gitState, headOf, pushTaskBranch, switchToTaskBranch, taskBranchName } from './git-ops.ts';
import { buildHandoff, isTaskRunning, recoverStaleTasks, startTask, stopTask, type RunContext } from './task-runner.ts';
import { runBridgeLive, sendCommandTo } from '../devices/device-service.ts';
import { COMMAND_TTL_MS, type DeviceCommand } from '../devices/device-commands.ts';
import { resolveKnowledgeKeyFor } from '../devices/device-status.ts';
import { buildSyncContext, type SyncContext } from '../sync/sync-context.ts';

/** مصدر نماذج من الخزنة (المفاتيح) */
type SecretLike = { id: string; secretValue?: string };

/**
 * Hint بالعربي: سياق مدير العمل على هذا الجهاز للمهمة: المشروع (مساره هنا)، والجهاز، والمحرّكات المحلية من مصادر هذا الجهاز.
 */
export function buildRunContext(opts: { bk: Buffer; project: { id: string; name: string; path: string }; device: { id: string; name: string }; secrets?: SecretLike[]; task?: TaskRecord; dir?: string }): RunContext {
  const config = loadSystemConfig();
  const locals: Record<string, { baseUrl: string; token: string; model: string }> = {};
  const engines = opts.task ? Object.values(opts.task.roles).filter((e) => e.startsWith('local:')) : [];
  if (engines.length) {
    const sources = listModelSources(config, opts.secrets ?? []);
    for (const engine of engines) {
      const m = /^local:([^:]+):(.+)$/.exec(engine);
      const src = m ? sources.find((x) => x.id === m[1]) : undefined;
      if (src && m) locals[engine] = { baseUrl: src.url.replace(/\/+$/, ''), token: src.apiKey ?? '', model: m[2] };
    }
  }
  return {
    bk: opts.bk,
    ...(opts.dir ? { dir: opts.dir } : {}),
    projectPath: opts.project.path,
    projectName: opts.project.name,
    device: opts.device,
    locals,
    claudeCliPath: config.aiConfig.claudeCliPath || undefined,
  };
}

function say(bk: Buffer, task: TaskRecord, device: string, body: string, dir?: string): void {
  try {
    postToRoom(bk, { projectId: task.projectId, from: 'assistant', device, body, taskId: task.id }, dir ?? resolveBridgeDir());
  } catch {
    // الغرفة إعلامية
  }
}

/** إيقاف مهمة بسبب على جهاز التنفيذ (لا أحد هناك يُسأل) */
function haltRemote(bk: Buffer, task: TaskRecord, device: string, noteAr: string, dir?: string): { ok: false; messageAr: string } {
  const at = new Date().toISOString();
  const stopped: TaskRecord = { ...task, status: 'stopped', waiting: null, statusNoteAr: noteAr.slice(0, 4000) };
  writeBridgeRecord(bk, 'task', { ...stopped, handoff: buildHandoff(stopped, null, device, at), updatedAt: at }, dir ?? resolveBridgeDir());
  say(bk, stopped, device, `«${task.title}»: ${noteAr}`, dir);
  return { ok: false, messageAr: noteAr };
}

/**
 * Hint بالعربي: على جهاز التنفيذ: تنفيذ أمر «task-run». run = جهّز الفرع ثم شغّل (أو كمّل)، stop = أوقف.
 *               المخرجات: نتيجة للسجل. لا ترمي.
 */
export async function runRemoteTask(opts: {
  bk: Buffer;
  taskId: string;
  action: 'run' | 'stop';
  device: { id: string; name: string };
  secrets?: SecretLike[];
  projects?: WatchedProjectConfig[];
  dir?: string;
  /** للاختبارات: محرّك بديل */
  runner?: RunContext['runner'];
}): Promise<{ ok: boolean; messageAr: string }> {
  const dir = opts.dir ?? resolveBridgeDir();
  let task = readBridge(opts.bk, dir).tasks.get(opts.taskId);
  if (!task) return { ok: false, messageAr: 'لم يصل سجل المهمة إلى هذا الجهاز بعد: أعد المحاولة بعد دقيقة.' };
  if (task.runDevice.id !== opts.device.id) return { ok: false, messageAr: `المهمة تُنفَّذ على «${task.runDevice.name}» لا هنا.` };
  if (task.status === 'done' || task.status === 'cancelled') return { ok: false, messageAr: 'المهمة منتهية.' };
  const project = (opts.projects ?? loadSystemConfig().watchedProjects).find((p) => p.id === task.projectId);
  if (!project || !project.path || !fs.existsSync(project.path)) {
    return haltRemote(opts.bk, task, opts.device.name, `⏸️ المشروع غير موجود على «${opts.device.name}»: حدّد مكانه هناك («📍 مكانه على هذا الجهاز») ثم «▶️ شغّل» مرة أخرى.`, dir);
  }
  const ctx: RunContext = { ...buildRunContext({ bk: opts.bk, project, device: opts.device, secrets: opts.secrets, task, dir }), ...(opts.runner ? { runner: opts.runner } : {}) };
  if (opts.action === 'stop') {
    const t = await stopTask(ctx, task.id);
    return { ok: true, messageAr: t ? `⏹️ أُوقفت «${task.title}».` : 'المهمة لا تعمل.' };
  }
  if (task.status === 'running') {
    if (isTaskRunning(task.id)) return { ok: true, messageAr: 'المهمة تعمل هنا الآن.' };
    // 5.8.2: «تعمل» في السجل بلا محرّك (أُعيد تشغيل البرنامج هنا): تُصحَّح ثم تُكمل
    recoverStaleTasks({ bk: opts.bk, dir, device: opts.device }, task.projectId);
    task = readBridge(opts.bk, dir).tasks.get(opts.taskId) ?? task;
  }
  const st = gitState(project.path);
  if (!st.isRepo) return haltRemote(opts.bk, task, opts.device.name, `⏸️ ${st.problemAr ?? 'المشروع ليس مستودع Git'} (على «${opts.device.name}»).`, dir);
  try {
    let current = task;
    if (!task.branch) {
      // أول تشغيل هنا: فرع المهمة من الرئيسي، ثم يُرفع حتى تراه الأجهزة الأخرى
      if (st.dirtyCount) return haltRemote(opts.bk, task, opts.device.name, `⏸️ في المشروع على «${opts.device.name}» ${st.dirtyCount} تغييراً غير مودَع على الفرع «${st.branch}»: أودِعها هناك أو احفظها جانباً، ثم «▶️ شغّل» مرة أخرى.`, dir);
      const b = createTaskBranch(project.path, taskBranchName(task.title, task.id));
      const push = pushTaskBranch(project.path, b.branch);
      const at = new Date().toISOString();
      const withBranch: TaskRecord = { ...task, branch: b.branch, baseBranch: b.baseBranch, statusNoteAr: `🌿 أُنشئ الفرع ${b.branch} من «${b.baseBranch}» على «${opts.device.name}».` };
      current = writeBridgeRecord(opts.bk, 'task', { ...withBranch, handoff: buildHandoff(withBranch, push, opts.device.name, at), updatedAt: at }, dir);
    } else if (st.branch !== task.branch || (task.handoff?.commit && headOf(project.path, `refs/heads/${task.branch}`) !== task.handoff.commit)) {
      if (st.dirtyCount) return haltRemote(opts.bk, task, opts.device.name, `⏸️ في المشروع على «${opts.device.name}» ${st.dirtyCount} تغييراً غير مودَع على الفرع «${st.branch}»: أودِعها هناك أو احفظها جانباً، ثم «▶️ شغّل» مرة أخرى.`, dir);
      // الفرع المرفوع (أحدث عمل) إن وُجد مستودع بعيد، وإلا الفرع المحلي كما هو
      if (st.hasRemote) fetchTaskBranch(project.path, task.branch);
      else switchToTaskBranch(project.path, task.branch);
    }
    if (current.status === 'waiting') return { ok: true, messageAr: 'المهمة تنتظر قرار القائد.' };
    const started = startTask(ctx, current.id);
    return { ok: true, messageAr: `▶️ بدأت «${started.title}» على «${opts.device.name}».` };
  } catch (err) {
    return haltRemote(opts.bk, task, opts.device.name, `⏸️ تعذّر البدء على «${opts.device.name}»: ${err instanceof Error ? err.message.split('\n')[0] : String(err)}`, dir);
  }
}

/** 5.8.2: صلاحية الأمر (5 دقائق)، ومعها وقت رجوع الخبر عبر Drive */
export const REMOTE_LATE_MS = COMMAND_TTL_MS + 3 * 60 * 1000;

/** هل ما زالت المهمة كما تركها المرسِل (لم يكتب فيها أحد بعد إرسال الأمر)؟ */
function untouchedSinceSend(task: TaskRecord): boolean {
  return Boolean(task.sentRunAt) && task.sentRunAt === task.updatedAt && (task.status === 'ready' || task.status === 'stopped');
}

/**
 * Hint بالعربي: على أي جهاز: أمر تشغيل أُرسل ولم يلمس جهاز التنفيذ المهمة بعده في وقته. المخرجات: الملاحظة للبطاقة، أو نص فارغ.
 */
export function lateRunNoteAr(task: TaskRecord, now: number = Date.now()): string {
  if (!untouchedSinceSend(task) || now - Date.parse(task.sentRunAt!) < REMOTE_LATE_MS) return '';
  return `⚠️ لم تبدأ على «${task.runDevice.name}»: لم يصل الأمر في وقته (صلاحيته 5 دقائق). تأكد أن البرنامج يعمل هناك وأن Drive يزامن، ثم «📡 شغّل» مرة أخرى.`;
}

/** المرسِل: يسجّل وقت إرسال الأمر في المهمة (قبل نشرها، فيصل السجل قبل الأمر) */
export function markRunSent(bk: Buffer, task: TaskRecord, dir?: string, now: Date = new Date()): TaskRecord {
  const at = now.toISOString();
  return writeBridgeRecord(bk, 'task', { ...task, statusNoteAr: `📨 أُرسل الأمر إلى «${task.runDevice.name}»: يبدأ حين يصله (دقيقة أو أكثر).`, sentRunAt: at, updatedAt: at }, dir ?? resolveBridgeDir());
}

/**
 * Hint بالعربي: على جهاز التنفيذ: أمر مهمة صحيح التوقيع وصل بعد صلاحيته. لا يُنفَّذ، ويُكتب السبب في المهمة والغرفة.
 *               أمر أقدم من آخر إرسال، أو مهمة بدأت أو تغيّرت بعده، لا يُمسّ. المخرجات: هل أُبلغ به.
 */
export function reportExpiredTaskRun(bk: Buffer, cmd: Pick<DeviceCommand, 'type' | 'taskId' | 'action' | 'issuedAt'>, device: { id: string; name: string }, dir?: string): boolean {
  if (cmd.type !== 'task-run') return false;
  const task = readBridge(bk, dir ?? resolveBridgeDir()).tasks.get(cmd.taskId ?? '');
  if (!task || task.runDevice.id !== device.id) return false;
  if (cmd.action === 'stop') {
    // أمر إيقاف قديم لخطوة بدأت بعده لا يعنيها
    const step = task.steps.find((s) => s.status === 'running');
    if (task.status !== 'running' || (step && Date.parse(step.startedAt) > Date.parse(cmd.issuedAt))) return false;
    say(bk, task, device.name, `⚠️ «${task.title}»: وصل أمر الإيقاف متأخراً (صلاحيته 5 دقائق) فلم يُنفَّذ، والمهمة ما زالت تعمل على «${device.name}». اضغط «⏹️ أوقف» مرة أخرى.`, dir);
    return true;
  }
  if (!untouchedSinceSend(task) || Date.parse(cmd.issuedAt) < Date.parse(task.sentRunAt!)) return false;
  haltRemote(bk, task, device.name, `⏸️ وصل أمر التشغيل إلى «${device.name}» متأخراً (صلاحيته 5 دقائق) فلم يُنفَّذ. الجهاز يعمل الآن: «📡 شغّل» مرة أخرى.`, dir);
  return true;
}

/**
 * Hint بالعربي: على الجهاز المرسِل: نشر سجل المهمة عبر قناة الجسر، ثم إرسال «task-run» موقّعاً إلى جهاز التنفيذ.
 *               يرمي بسبب مفهوم (المزامنة غير جاهزة، أو هذا الجهاز غير معتمد، أو الهدف غير معتمد).
 */
export function requestRemoteRun(vault: { dataKey: Buffer; unlockedBy?: string }, task: TaskRecord, action: 'run' | 'stop', ctx: Pick<SyncContext, 'dataDir' | 'device' | 'syncRoot'> | null = buildSyncContext()): { commandId: string } {
  if (!ctx) throw new Error('المزامنة غير جاهزة على هذا الجهاز: الأوامر بين الأجهزة تمر عبر مجلد المزامنة.');
  // 5.8.2: وقت الإرسال في سجل المهمة، وإن تعذّر الإرسال يعود السجل كما كان
  const kk = action === 'run' ? resolveKnowledgeKeyFor(vault, path.join(ctx.dataDir, 'knowledge')) : null;
  const bk = kk ? deriveBridgeKey(kk) : null;
  const dir = path.join(ctx.dataDir, 'agent-bridge');
  const marked = bk ? markRunSent(bk, task, dir) : null;
  runBridgeLive(ctx, vault);
  try {
    const cmd = sendCommandTo(ctx, vault, task.runDevice.id, 'task-run', { taskId: task.id, action });
    return { commandId: cmd.id };
  } catch (err) {
    if (bk && marked) writeBridgeRecord(bk, 'task', { ...task, updatedAt: new Date(Math.max(Date.now(), Date.parse(marked.updatedAt) + 1)).toISOString() }, dir);
    throw err;
  }
}
