/**
 * ============================================================================
 * الملف: src/features/dashboard-app/routes/room-routes.ts
 * القسم: Dashboard App -> Routes (غرفة المشروع، الإصدار 5.4.0 — docs/21)
 * Hint بالعربي: للقائد وحده (requiresSession و commanderOnly):
 *               - GET  /api/room?projectId=          الغرفة كاملة: «📌 المشروع» (التقنيات، والفرع، وآخر تحديث)، و«🧭 أين وصلنا»
 *                                                    (فارغة حتى أول مهمة، 5.5.0+)، والرسائل، والمحادثات السابقة (المساعد، و Claude
 *                                                    و Antigravity المسحوبة)، وسجل العمل (آخر التغييرات)، وأرشيف الجسر القديم.
 *               - GET  /api/room/posts?projectId=&since=   الجديد فقط (تحديث كل 15 ثانية).
 *               - POST /api/room/post    { projectId, body }   رسالة من القائد إلى الغرفة (بلا المساعد، مثل «@claude-mac …»).
 *               - POST /api/room/delete  { id }                حذف رسالة.
 *               - 5.5.0: GET  /api/room/task-options?projectId=   فريق المشروع، والأجهزة، وحالة Git.
 *                        POST /api/room/team         { projectId, roles }   فريق المشروع الافتراضي.
 *                        POST /api/room/task/create  { projectId, title, goal, roles, useProjectTeam, saveAsProjectTeam,
 *                                                      approvalMode, retries, runDeviceId, dirtyAction? }  و 409 needsDirtyChoice.
 *                        POST /api/room/task/cancel  { id }
 *               - 5.6.0 (مدير العمل): POST /api/room/task/start { id, dirtyAction? }، و /api/room/task/decide { id, stepId, kind, noteAr }،
 *                        و /api/room/task/stop { id }، و GET /api/room/task?id= (الخطوات)، و GET /api/room/task/diff?id=&stepId=،
 *                        و GET /api/room/badges (شارة المشاريع: تنتظرك أو تعمل).
 *               - 5.8.0: جهاز تنفيذ آخر: task/start بكلمة المرور (masterPassword) يرسل «task-run» موقّعاً، و task/decide و task/stop
 *                        يرسلان الأمر مع القرار. و task-options يعرض الأجهزة الأخرى (تعمل، وفيها المشروع، ونماذج Ollama عليها).
 * ============================================================================
 */

import { loadSystemConfig } from '../../../core/config-manager.ts';
import { deriveBridgeKey, readBridge } from '../../agent-bridge/bridge-store.ts';
import { listConversations } from '../../conversations/conversation-store.ts';
import { deriveKnowledgeKey } from '../../knowledge/knowledge-store.ts';
import { getProjectDetails } from '../../project-indexer/project-details.ts';
import { deleteRoomPost, listRoomPosts, mentionableAgents, postToRoom, roomArchive } from '../../project-room/room-service.ts';
import { HttpError, readString, sendJson, type RouteContext, type RouteDefinition } from '../http-utils.ts';
import * as os from 'node:os';
import * as path from 'node:path';
import { TASK_STATUS_LABELS_AR, type TaskRecord } from '../../agent-bridge/bridge-types.ts';
import { readTrust } from '../../devices/device-service.ts';
import { buildSyncContext, readDeviceInfo } from '../../sync/sync-context.ts';
import { gitState } from '../../workflow/git-ops.ts';
import { cancelTask, createTask, DirtyRepoError, engineLabelAr, listTasks, rolesLineAr, saveTeam, teamOf } from '../../workflow/task-service.ts';
import { continueHere, decideStep, isTaskRunning, mergeTask, recoverStaleTasks, startTask, stopTask, stripVerdictJson, type RunContext } from '../../workflow/task-runner.ts';
import { ROLE_LABELS_AR } from '../../workflow/runners.ts';
import { commitDiff } from '../../workflow/git-ops.ts';
import { buildRunContext, lateRunNoteAr, requestRemoteRun } from '../../workflow/remote-run.ts';
import { readDeviceStatuses } from '../../devices/device-status.ts';
import { ONLINE_WINDOW_MS } from '../../devices/device-center.ts';
import { deviceStatusKeyFor } from '../../sync/sync-service.ts';
import { verifyMasterPassword } from '../../vault/vault-manager.ts';

/** هذا الجهاز (معرّفه واسمه) */
function thisDevice(): { id: string; name: string } {
  const info = readDeviceInfo(path.join(loadSystemConfig().paths.rootDir, 'Second-Brain-System', 'data'));
  return info ? { id: info.deviceId, name: info.deviceName } : { id: 'this-device', name: os.hostname() };
}

function taskView(t: TaskRecord) {
  return {
    ...t,
    // 5.8.2: أمر لم يصل جهاز التنفيذ في وقته
    statusNoteAr: lateRunNoteAr(t) || t.statusNoteAr,
    statusAr: TASK_STATUS_LABELS_AR[t.status],
    rolesAr: rolesLineAr(t.roles),
    running: isTaskRunning(t.id),
    // 5.7.0: نص المراجع بلا سطر الحكم الخام (الحكم يُعرض سطراً مفهوماً)
    steps: t.steps.map((s) => ({ ...s, text: s.verdict ? stripVerdictJson(s.text) : s.text, roleAr: ROLE_LABELS_AR[s.role], engineAr: engineLabelAr(s.engine) })),
  };
}

/** 5.7.0: «🧭 أين وصلنا» للغرفة: أحدث مهمة لها خلاصة (العاملة أو المنتظرة أولاً)، مع ما يُتاح من أزرار هنا */
function roomHandoff(tasks: TaskRecord[], deviceId: string) {
  const live = tasks.filter((t) => t.handoff && t.status !== 'cancelled');
  const active = live.filter((t) => t.status !== 'done' || !t.merged);
  const pick = [...(active.length ? active : live)].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
  if (!pick || !pick.handoff) return null;
  const here = pick.runDevice.id === deviceId;
  return {
    ...pick.handoff,
    taskId: pick.id,
    title: pick.title,
    status: pick.status,
    statusAr: TASK_STATUS_LABELS_AR[pick.status],
    branch: pick.branch,
    baseBranch: pick.baseBranch,
    runDevice: pick.runDevice.name,
    here,
    canContinueHere: !here && pick.status !== 'done' && pick.status !== 'running' && (pick.handoff.pushed || !pick.steps.length),
    canMerge: pick.status === 'done' && !pick.merged,
    merged: pick.merged,
  };
}

/** سياق مدير العمل على هذا الجهاز (5.6.0؛ 5.8.0: من remote-run.ts، المشترك مع التشغيل بأمر من جهاز آخر) */
function runContext(session: RouteContext['session'], project: { id: string; name: string; path: string }, task?: TaskRecord): RunContext {
  return buildRunContext({ bk: bkOf(session), project, device: thisDevice(), secrets: session?.vault.secrets ?? [], task });
}

/** 5.8.0: مهمة جهاز تنفيذها غيره ← أمر موقّع إليه. المخرجات: رسالة، أو سبب التعذّر (القرار محفوظ في الحالتين) */
function sendRun(session: RouteContext['session'], task: TaskRecord, action: 'run' | 'stop'): string {
  try {
    requestRemoteRun(session!.vault, task, action);
    return action === 'stop' ? `📨 أُرسل أمر الإيقاف إلى «${task.runDevice.name}».` : `📨 أُرسل الأمر إلى «${task.runDevice.name}»: يبدأ خلال دقيقة أو أكثر، والخطوات تصلك في الغرفة.`;
  } catch (err) {
    return `⚠️ تعذّر إرسال الأمر إلى «${task.runDevice.name}»: ${err instanceof Error ? err.message : String(err)} «▶️ أكمل من هنا» يكملها على هذا الجهاز.`;
  }
}

/** 5.8.0: الأجهزة المعتمدة الأخرى للتنفيذ: يعمل الآن، وفيه المشروع، ونماذج Ollama عليه */
function otherDevices(session: RouteContext['session'], projectId: string, meId: string) {
  const ctx = buildSyncContext();
  if (!ctx) return [];
  const statuses = new Map(readDeviceStatuses(ctx.syncRoot, deviceStatusKeyFor(ctx, session?.vault)).map((d) => [d.deviceId, d]));
  const now = Date.now();
  return readTrust(ctx)
    .filter((t) => !t.revokedAt && t.deviceId !== meId)
    .map((t) => {
      const st = statuses.get(t.deviceId);
      const seen = Date.parse(st?.status?.lastSeenAt ?? st?.lastSeenAt ?? '');
      const online = Number.isFinite(seen) && now - seen <= ONLINE_WINDOW_MS;
      const proj = st?.status?.projects?.find((p) => p.id === projectId);
      const version = String(st?.status?.runningVersion ?? st?.status?.appVersion ?? '');
      const oldVersion = !version || version.localeCompare('5.8.0', undefined, { numeric: true }) < 0;
      const noteAr = !online ? 'مطفأ الآن' : proj && !proj.present ? 'المشروع غير موجود عليه' : oldVersion ? `إصداره ${version || 'قديم'}: حدّثه إلى 5.8.0` : '';
      return { id: t.deviceId, name: t.deviceName, available: !noteAr, noteAr, ollamaModels: (st?.status?.metrics?.ollama?.models ?? []).slice(0, 50) };
    });
}

function taskOf(session: RouteContext['session'], id: string) {
  const t = readBridge(bkOf(session)).tasks.get(id);
  if (!t) throw new HttpError(404, 'المهمة غير موجودة.');
  return { task: t, project: projectOf(t.projectId) };
}

function fail(err: unknown): never {
  if (err instanceof HttpError) throw err;
  if (err instanceof DirtyRepoError) throw new HttpError(409, err.message, { needsDirtyChoice: true, dirty: { count: err.state.dirtyCount, branch: err.state.branch, files: err.state.dirtyFiles } });
  throw new HttpError(400, err instanceof Error ? err.message.split('\n')[0] : String(err));
}

function bkOf(session: RouteContext['session']): Buffer {
  if (!session || session.vault.unlockedBy !== 'commander' || !session.vault.dataKey?.length) throw new HttpError(403, 'غرفة المشروع للقائد وحده.');
  return deriveBridgeKey(deriveKnowledgeKey(session.vault.dataKey));
}

function projectOf(id: string | null) {
  const project = loadSystemConfig().watchedProjects.find((p) => p.id === id);
  if (!project) throw new HttpError(404, 'المشروع غير موجود.');
  return project;
}

/**
 * Hint بالعربي: دالة إرجاع مسارات غرفة المشروع.
 */
export function getRoomRoutes(): RouteDefinition[] {
  const commander = { requiresSession: true, commanderOnly: true } as const;
  return [
    {
      method: 'GET',
      path: '/api/room',
      ...commander,
      handler: ({ res, query, session }) => {
        const project = projectOf(query.get('projectId'));
        // 5.6.0: مهمة «تعمل» هنا بلا محرّك عامل ← «متوقفة» (القرار 15)
        recoverStaleTasks({ bk: bkOf(session), device: thisDevice() }, project.id);
        const data = readBridge(bkOf(session));
        const details = getProjectDetails(project) as { project: Record<string, unknown>; report: Record<string, unknown>; changelog: string[]; conversations: Array<{ file: string; title: string; modifiedAt: string }> };
        sendJson(res, 200, {
          project: {
            id: project.id,
            name: project.name,
            summaryAr: details.project.summaryAr || details.project.descriptionAr || '',
            status: details.project.status,
            pathExists: details.project.pathExists,
            stack: details.report.stack,
            gitBranch: details.report.gitBranch,
            lastCommitMessage: details.report.lastCommitMessage,
            lastCommitDate: details.report.lastCommitDate,
            uncommittedChanges: details.report.uncommittedChanges,
            runCommands: details.report.runCommands,
            scannedAt: details.report.scannedAt,
          },
          // «🧭 أين وصلنا» تُكتب بعد كل خطوة من مدير العمل (5.7.0)
          handoff: roomHandoff(listTasks(data, project.id), thisDevice().id),
          posts: listRoomPosts(data, project.id, { limit: 60 }),
          // 5.4.1: قائمة @ في المحادثة
          agents: mentionableAgents(data),
          assistantConversations: listConversations(session!.vault, 'commander', project.id).slice(0, 20),
          agentConversations: details.conversations.slice(0, 20),
          worklog: details.changelog.slice(0, 15),
          archive: roomArchive(data, project.id),
          // 5.5.0: المهام وفريق المشروع
          tasks: listTasks(data, project.id).slice(0, 30).map((t) => ({ ...taskView(t), here: t.runDevice.id === thisDevice().id })),
        });
      },
    },
    {
      method: 'GET',
      path: '/api/room/posts',
      ...commander,
      handler: ({ res, query, session }) => {
        const project = projectOf(query.get('projectId'));
        const since = query.get('since') ?? undefined;
        sendJson(res, 200, { posts: listRoomPosts(readBridge(bkOf(session)), project.id, { limit: 100, since: since && /^\d{4}-\d{2}-\d{2}T/.test(since) ? since : undefined }) });
      },
    },
    {
      method: 'POST',
      path: '/api/room/post',
      ...commander,
      handler: ({ res, body, session }) => {
        const project = projectOf(readString(body, 'projectId', 120));
        try {
          const p = postToRoom(bkOf(session), { projectId: project.id, from: 'commander', body: readString(body, 'body', 20000) });
          sendJson(res, 200, { ok: true, id: p.id, messageAr: '📣 كُتبت في غرفة المشروع، ويراها الوكلاء على كل أجهزتك.' });
        } catch (err) {
          if (err instanceof HttpError) throw err;
          throw new HttpError(400, err instanceof Error ? err.message : String(err));
        }
      },
    },
    {
      method: 'POST',
      path: '/api/room/delete',
      ...commander,
      handler: ({ res, body, session }) => {
        try {
          deleteRoomPost(bkOf(session), readString(body, 'id', 40));
          sendJson(res, 200, { ok: true, messageAr: '🗑️ حُذفت الرسالة من الغرفة على كل الأجهزة.' });
        } catch (err) {
          if (err instanceof HttpError) throw err;
          throw new HttpError(400, err instanceof Error ? err.message : String(err));
        }
      },
    },
    {
      method: 'GET',
      path: '/api/room/task-options',
      ...commander,
      handler: ({ res, query, session }) => {
        const project = projectOf(query.get('projectId'));
        const data = readBridge(bkOf(session));
        const me = thisDevice();
        // القرار 10: القائد يختار. و 5.8.0: جهاز آخر معتمد يعمل وفيه المشروع
        const others = otherDevices(session, project.id, me.id);
        sendJson(res, 200, { team: teamOf(data, project.id), devices: [{ id: me.id, name: me.name, available: true, here: true }, ...others], git: gitState(project.path) });
      },
    },
    {
      method: 'POST',
      path: '/api/room/team',
      ...commander,
      handler: ({ res, body, session }) => {
        const project = projectOf(readString(body, 'projectId', 120));
        try {
          saveTeam(bkOf(session), project.id, body.roles);
          sendJson(res, 200, { ok: true, messageAr: '👥 حُفظ فريق المشروع.' });
        } catch (err) {
          if (err instanceof HttpError) throw err;
          throw new HttpError(400, err instanceof Error ? err.message : String(err));
        }
      },
    },
    {
      method: 'POST',
      path: '/api/room/task/create',
      ...commander,
      handler: ({ res, body, session }) => {
        const project = projectOf(readString(body, 'projectId', 120));
        const me = thisDevice();
        const runId = readString(body, 'runDeviceId', 80) || me.id;
        let runDevice = me;
        if (runId !== me.id) {
          const ctx = buildSyncContext();
          const t = ctx ? readTrust(ctx).find((x) => x.deviceId === runId && !x.revokedAt) : undefined;
          if (!t) throw new HttpError(400, 'جهاز التنفيذ غير معتمد.');
          runDevice = { id: t.deviceId, name: t.deviceName };
        }
        const dirtyAction = body.dirtyAction === 'commit' || body.dirtyAction === 'stash' ? body.dirtyAction : null;
        try {
          const r = createTask(bkOf(session), {
            projectId: project.id,
            projectPath: project.path,
            title: readString(body, 'title', 200),
            goal: readString(body, 'goal', 20000),
            roles: body.roles,
            useProjectTeam: body.useProjectTeam === true,
            saveAsProjectTeam: body.saveAsProjectTeam === true,
            approvalMode: body.approvalMode,
            retries: body.retries,
            runDevice,
            thisDevice: me,
            dirtyAction,
          });
          sendJson(res, 200, { ok: true, task: taskView(r.task), messageAr: `🛠 أُنشئت المهمة «${r.task.title}». ${r.gitNoteAr}` });
        } catch (err) {
          if (err instanceof DirtyRepoError) {
            throw new HttpError(409, err.message, { needsDirtyChoice: true, dirty: { count: err.state.dirtyCount, branch: err.state.branch, files: err.state.dirtyFiles } });
          }
          if (err instanceof HttpError) throw err;
          throw new HttpError(400, err instanceof Error ? err.message.split('\n')[0] : String(err));
        }
      },
    },
    {
      method: 'POST',
      path: '/api/room/task/cancel',
      ...commander,
      handler: async ({ res, body, session }) => {
        try {
          const id = readString(body, 'id', 20);
          if (isTaskRunning(id)) {
            const { task, project } = taskOf(session, id);
            await stopTask(runContext(session, project, task), id);
          }
          const t = cancelTask(bkOf(session), id);
          sendJson(res, 200, { ok: true, messageAr: `✖️ أُلغيت المهمة «${t.title}». ${t.statusNoteAr}` });
        } catch (err) {
          fail(err);
        }
      },
    },
    {
      method: 'GET',
      path: '/api/room/task',
      ...commander,
      handler: ({ res, query, session }) => {
        const { task } = taskOf(session, query.get('id') ?? '');
        sendJson(res, 200, { task: taskView(task), here: task.runDevice.id === thisDevice().id });
      },
    },
    {
      method: 'POST',
      path: '/api/room/task/start',
      ...commander,
      handler: ({ res, body, session }) => {
        const { task, project } = taskOf(session, readString(body, 'id', 20));
        const dirtyAction = body.dirtyAction === 'commit' || body.dirtyAction === 'stash' ? body.dirtyAction : null;
        // 5.8.0: جهاز التنفيذ آخر ← أمر موقّع بعد كلمة المرور الرئيسية (يعدّل كوداً هناك)
        if (task.runDevice.id !== thisDevice().id) {
          if (task.status !== 'ready' && task.status !== 'stopped') throw new HttpError(400, task.status === 'waiting' ? 'المهمة تنتظر قرارك: اعتمد أو أعد.' : 'المهمة تعمل أو منتهية.');
          if (!verifyMasterPassword(readString(body, 'masterPassword', 512), session!.vault.vaultFilePath)) throw new HttpError(400, 'كلمة المرور الرئيسية غير صحيحة: التشغيل على جهاز آخر يحتاجها.', { needsPassword: true });
          const msg = sendRun(session, task, 'run');
          sendJson(res, 200, { ok: !msg.startsWith('⚠️'), task: taskView(task), remote: true, messageAr: msg });
          return;
        }
        try {
          const t = startTask(runContext(session, project, task), task.id, dirtyAction);
          sendJson(res, 200, { ok: true, task: taskView(t), messageAr: `▶️ بدأ مدير العمل «${t.title}» على هذا الجهاز. ستصلك الخطوات في الغرفة، وتنبيه حين تنتظرك.` });
        } catch (err) {
          fail(err);
        }
      },
    },
    {
      method: 'POST',
      path: '/api/room/task/decide',
      ...commander,
      handler: ({ res, body, session }) => {
        const { task, project } = taskOf(session, readString(body, 'id', 20));
        const kind = body.kind === 'redo' ? 'redo' : body.kind === 'approve' ? 'approve' : null;
        if (!kind) throw new HttpError(400, 'القرار غير صالح.');
        try {
          const t = decideStep(runContext(session, project, task), task.id, readString(body, 'stepId', 20), kind, readString(body, 'noteAr', 4000));
          // 5.8.0: جهاز التنفيذ آخر ← يصله القرار أمراً فيكمل وحده
          const remote = t.status !== 'done' && t.runDevice.id !== thisDevice().id ? ` ${sendRun(session, t, 'run')}` : '';
          sendJson(res, 200, { ok: true, task: taskView(t), messageAr: (t.status === 'done' ? `✅ اكتملت «${t.title}».` : kind === 'approve' ? '✅ اعتمدتها، ويكمل مدير العمل.' : '↩️ أُعيدت بملاحظتك، ويكمل مدير العمل.') + remote });
        } catch (err) {
          fail(err);
        }
      },
    },
    {
      method: 'POST',
      path: '/api/room/task/stop',
      ...commander,
      handler: async ({ res, body, session }) => {
        const { task, project } = taskOf(session, readString(body, 'id', 20));
        if (task.runDevice.id !== thisDevice().id && task.status === 'running') {
          const msg = sendRun(session, task, 'stop');
          sendJson(res, 200, { ok: !msg.startsWith('⚠️'), messageAr: msg });
          return;
        }
        try {
          const t = await stopTask(runContext(session, project, task), task.id);
          sendJson(res, 200, { ok: true, messageAr: t ? `⏹️ أُوقفت «${t.title}». «▶️ أكمل» يعيدها حيث كانت.` : 'المهمة منتهية.' });
        } catch (err) {
          fail(err);
        }
      },
    },
    {
      // 5.7.0: «▶️ أكمل من هنا»: جلب الفرع ونقل المهمة إلى هذا الجهاز
      method: 'POST',
      path: '/api/room/task/continue',
      ...commander,
      handler: ({ res, body, session }) => {
        const { task, project } = taskOf(session, readString(body, 'id', 20));
        const dirtyAction = body.dirtyAction === 'commit' || body.dirtyAction === 'stash' ? body.dirtyAction : null;
        try {
          const t = continueHere(runContext(session, project, task), task.id, dirtyAction);
          sendJson(res, 200, { ok: true, task: taskView(t), messageAr: t.status === 'waiting' ? `📲 «${t.title}» على هذا الجهاز الآن، وتنتظر قرارك.` : `▶️ «${t.title}» تكمل على هذا الجهاز.` });
        } catch (err) {
          fail(err);
        }
      },
    },
    {
      // 5.7.0: «🔀 ادمج في الرئيسي» بعد الاعتماد النهائي
      method: 'POST',
      path: '/api/room/task/merge',
      ...commander,
      handler: ({ res, body, session }) => {
        const { task, project } = taskOf(session, readString(body, 'id', 20));
        try {
          const t = mergeTask(runContext(session, project, task), task.id);
          sendJson(res, 200, { ok: true, task: taskView(t), messageAr: t.merged?.noteAr.startsWith('كان فرع المهمة مدموجاً') ? `🔀 ${t.merged.noteAr}` : `🔀 دُمجت «${t.title}» في «${t.baseBranch}»${t.merged?.pushed ? ' ورُفعت' : ''}.${t.merged?.noteAr ? ` ${t.merged.noteAr}` : ''}` });
        } catch (err) {
          fail(err);
        }
      },
    },
    {
      method: 'GET',
      path: '/api/room/task/diff',
      ...commander,
      handler: ({ res, query, session }) => {
        const { task, project } = taskOf(session, query.get('id') ?? '');
        const step = task.steps.find((s) => s.id === query.get('stepId'));
        if (!step || !step.commit) throw new HttpError(404, 'لا تغييرات مودَعة لهذه الخطوة.');
        try {
          sendJson(res, 200, { diff: commitDiff(project.path, step.commit, 200000) });
        } catch (err) {
          // 5.7.0: على جهاز آخر يظهر الفرق بعد جلب الفرع («▶️ أكمل من هنا»)
          if (task.runDevice.id !== thisDevice().id) throw new HttpError(400, `الإيداع في مستودع «${task.runDevice.name}» ولم يُجلب هنا بعد: «▶️ أكمل من هنا» يجلبه.`);
          fail(err);
        }
      },
    },
    {
      method: 'GET',
      path: '/api/room/badges',
      ...commander,
      handler: ({ res, session }) => {
        const out: Record<string, { waiting: number; running: number }> = {};
        for (const t of readBridge(bkOf(session)).tasks.values()) {
          if (t.status !== 'waiting' && t.status !== 'running') continue;
          out[t.projectId] ??= { waiting: 0, running: 0 };
          out[t.projectId][t.status] += 1;
        }
        sendJson(res, 200, { badges: out });
      },
    },
  ];
}
