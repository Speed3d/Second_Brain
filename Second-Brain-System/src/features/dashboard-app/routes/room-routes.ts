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
import { TASK_STATUS_LABELS_AR } from '../../agent-bridge/bridge-types.ts';
import { readTrust } from '../../devices/device-service.ts';
import { buildSyncContext, readDeviceInfo } from '../../sync/sync-context.ts';
import { gitState } from '../../workflow/git-ops.ts';
import { cancelTask, createTask, DirtyRepoError, listTasks, rolesLineAr, saveTeam, teamOf } from '../../workflow/task-service.ts';

/** هذا الجهاز (معرّفه واسمه) */
function thisDevice(): { id: string; name: string } {
  const info = readDeviceInfo(path.join(loadSystemConfig().paths.rootDir, 'Second-Brain-System', 'data'));
  return info ? { id: info.deviceId, name: info.deviceName } : { id: 'this-device', name: os.hostname() };
}

function taskView(t: import('../../agent-bridge/bridge-types.ts').TaskRecord) {
  return { ...t, statusAr: TASK_STATUS_LABELS_AR[t.status], rolesAr: rolesLineAr(t.roles) };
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
          // «🧭 أين وصلنا» تُكتب بعد كل خطوة من مدير العمل (5.5.0 – 5.7.0)
          handoff: null,
          posts: listRoomPosts(data, project.id, { limit: 60 }),
          // 5.4.1: قائمة @ في المحادثة
          agents: mentionableAgents(data),
          assistantConversations: listConversations(session!.vault, 'commander', project.id).slice(0, 20),
          agentConversations: details.conversations.slice(0, 20),
          worklog: details.changelog.slice(0, 15),
          archive: roomArchive(data, project.id),
          // 5.5.0: المهام وفريق المشروع
          tasks: listTasks(data, project.id).slice(0, 30).map(taskView),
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
        const ctx = buildSyncContext();
        // القرار 10: القائد يختار. والتشغيل على جهاز آخر معتمد يأتي في 5.8.0
        const others = ctx ? readTrust(ctx).filter((t) => !t.revokedAt && t.deviceId !== me.id).map((t) => ({ id: t.deviceId, name: t.deviceName, available: false, noteAr: 'التشغيل عليه في 5.8.0' })) : [];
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
      handler: ({ res, body, session }) => {
        try {
          const t = cancelTask(bkOf(session), readString(body, 'id', 20));
          sendJson(res, 200, { ok: true, messageAr: `✖️ أُلغيت المهمة «${t.title}». ${t.statusNoteAr}` });
        } catch (err) {
          if (err instanceof HttpError) throw err;
          throw new HttpError(400, err instanceof Error ? err.message : String(err));
        }
      },
    },
  ];
}
