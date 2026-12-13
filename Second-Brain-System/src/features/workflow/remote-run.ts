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
 *               - buildRunContext: سياق مدير العمل على هذا الجهاز، ومنه المحرّك المحلي بمصادر نماذج هذا الجهاز
 *                 (local:this-ollama:<النموذج> = Ollama جهاز التنفيذ نفسه، كالمكتبي).
 * ============================================================================
 */

import * as fs from 'node:fs';
import { loadSystemConfig } from '../../core/config-manager.ts';
import { readBridge, resolveBridgeDir, writeBridgeRecord } from '../agent-bridge/bridge-store.ts';
import type { TaskRecord } from '../agent-bridge/bridge-types.ts';
import { listModelSources } from '../assistant/model-sources.ts';
import { postToRoom } from '../project-room/room-service.ts';
import type { WatchedProjectConfig } from '../../shared/types.ts';
import { createTaskBranch, fetchTaskBranch, gitState, headOf, pushTaskBranch, switchToTaskBranch, taskBranchName } from './git-ops.ts';
import { buildHandoff, startTask, stopTask, type RunContext } from './task-runner.ts';
import { runBridgeLive, sendCommandTo } from '../devices/device-service.ts';
import { buildSyncContext } from '../sync/sync-context.ts';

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
  const task = readBridge(opts.bk, dir).tasks.get(opts.taskId);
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
  if (task.status === 'running') return { ok: true, messageAr: 'المهمة تعمل هنا الآن.' };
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

/**
 * Hint بالعربي: على الجهاز المرسِل: نشر سجل المهمة عبر قناة الجسر، ثم إرسال «task-run» موقّعاً إلى جهاز التنفيذ.
 *               يرمي بسبب مفهوم (المزامنة غير جاهزة، أو هذا الجهاز غير معتمد، أو الهدف غير معتمد).
 */
export function requestRemoteRun(vault: { dataKey: Buffer; unlockedBy?: string }, task: TaskRecord, action: 'run' | 'stop'): { commandId: string } {
  const ctx = buildSyncContext();
  if (!ctx) throw new Error('المزامنة غير جاهزة على هذا الجهاز: الأوامر بين الأجهزة تمر عبر مجلد المزامنة.');
  runBridgeLive(ctx, vault);
  const cmd = sendCommandTo(ctx, vault, task.runDevice.id, 'task-run', { taskId: task.id, action });
  return { commandId: cmd.id };
}
