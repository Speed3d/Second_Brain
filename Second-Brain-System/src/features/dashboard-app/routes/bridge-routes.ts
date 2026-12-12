/**
 * ============================================================================
 * الملف: src/features/dashboard-app/routes/bridge-routes.ts
 * القسم: Dashboard App -> Routes (جسر الوكلاء، الإصدار 4.2.0 — docs/12 القسم 3.3)
 * Hint بالعربي: كلها للقائد فقط (requiresSession و commanderOnly): الجسر سياقه، ومفتاحه من مفتاح المعرفة.
 *               وهنا وحدها يُعتمد أو يُرجع أو يُوجَّه، فلا أداة MCP تفعل ذلك.
 *               - GET  /api/bridge/state              الوكلاء، والخيوط، وما ينتظر القائد، والمشاريع، والنمط الافتراضي.
 *               - GET  /api/bridge/thread?id=         خيط كامل: الضوابط بإصداراتها، وكل جولاته بحالاتها.
 *               - POST /api/bridge/agents/save        إضافة وكيل أو تعديله (ولوكيل Ollama يكتب ملف MCP المستقل، 4.10.0).
 *               - POST /api/bridge/agents/adopt       { id } اعتماد اسم البرنامج الذي ظهر آخر مرة بمعرّفه.
 *               - POST /api/bridge/threads/create     { projectId, title, lead, supervisor, executors, mode, charter? }
 *               - POST /api/bridge/threads/update     { id, title?, lead?, supervisor?, executors?, status? }
 *               - POST /api/bridge/threads/mode       { id, mode: A | B }
 *               - POST /api/bridge/charter            { threadId, body } إصدار ضوابط جديد يكتبه القائد.
 *               - POST /api/bridge/messages/approve   { id, body?, note?, useSuggested? }
 *               - POST /api/bridge/messages/return    { id, note }
 *               - POST /api/bridge/directive          { threadId, to: [], body }
 *               - POST /api/bridge/default-mode       { mode: A | B } النمط الافتراضي للخيوط الجديدة.
 * ============================================================================
 */

import * as path from 'node:path';
import { loadSystemConfig, readRawSettings, updateSystemSettings } from '../../../core/config-manager.ts';
import { deriveKnowledgeKey } from '../../knowledge/knowledge-store.ts';
import { deriveBridgeKey, readBridge, type BridgeData } from '../../agent-bridge/bridge-store.ts';
import {
  BridgeError,
  adoptLastSeenClient,
  approveMessage,
  createThread,
  deleteThread,
  currentCharter,
  returnMessage,
  saveAgent,
  sendDirective,
  setThreadMode,
  updateThread,
  writeCharterByCommander,
} from '../../agent-bridge/bridge-service.ts';
import {
  AGENT_HARNESSES,
  COMMANDER,
  HARNESS_LABELS_AR,
  MESSAGE_ID,
  MESSAGE_STATUS_LABELS_AR,
  MESSAGE_TYPE_LABELS_AR,
  THREAD_ID,
  VERDICT_LABELS_AR,
  type AgentRecord,
  type ApprovalMode,
  type MessageRecord,
  type ThreadRecord,
} from '../../agent-bridge/bridge-types.ts';
import { ollamaLaunchInfo, writeOllamaLaunchConfig } from '../../agent-bridge/ollama-launch.ts';
import { AR_COUNT, countAr } from '../../../shared/arabic-count.ts';
import { HttpError, readString, sendJson, type RouteContext, type RouteDefinition } from '../http-utils.ts';
import { syncTick } from '../../sync/sync-service.ts';
import { assertSettingsAuth } from './state-routes.ts';

function bkOf(session: RouteContext['session']): Buffer {
  return deriveBridgeKey(deriveKnowledgeKey(session!.vault.dataKey));
}

/** أخطاء الجسر (قواعده) تصل إلى الواجهة 400 برسالتها */
function run<T>(fn: () => T): T {
  try {
    return fn();
  } catch (err) {
    if (err instanceof BridgeError || err instanceof Error) throw new HttpError(400, err.message);
    throw err;
  }
}

/** النمط الافتراضي للخيوط الجديدة (الإعدادات، الافتراضي A) */
export function readDefaultBridgeMode(): ApprovalMode {
  const raw = readRawSettings() as { bridge?: { defaultMode?: unknown } };
  return raw.bridge?.defaultMode === 'B' ? 'B' : 'A';
}

/** سطر إعداد MCP لوكيل: الخادم نفسه بمعرّفه */
export function mcpConfigFor(agentId: string): { serverPath: string; json: string } {
  const serverPath = path.join(loadSystemConfig().paths.rootDir, 'Second-Brain-System', 'src', 'tools', 'mcp-memory-server.ts').replace(/\\/g, '/');
  return { serverPath, json: JSON.stringify({ 'second-brain': { command: 'node', args: [serverPath, `--agent=${agentId}`] } }, null, 2) };
}

function name(data: BridgeData, id: string): string {
  return id === COMMANDER ? 'القائد' : data.agents.get(id)?.nameAr ?? id;
}

function agentView(a: AgentRecord): Record<string, unknown> {
  // 4.10.0: لوكيل «Claude Code على Ollama» ملف MCP مستقل وسطر تشغيل (ollama-launch.ts)
  return { ...a, harnessAr: HARNESS_LABELS_AR[a.harness], mcp: mcpConfigFor(a.id), ollamaLaunch: ollamaLaunchInfo(a) };
}

function messageView(data: BridgeData, m: MessageRecord): Record<string, unknown> {
  const t = data.threads.get(m.threadId);
  return {
    ...m,
    threadTitle: t?.title ?? '',
    projectId: t?.projectId ?? '',
    typeAr: MESSAGE_TYPE_LABELS_AR[m.type],
    statusAr: MESSAGE_STATUS_LABELS_AR[m.status],
    fromName: name(data, m.from),
    toNames: m.to.map((x) => name(data, x)),
    readByNames: Object.keys(m.readBy).map((x) => name(data, x)),
    answeredByNames: Object.keys(m.answeredBy).map((x) => name(data, x)),
    endorsement: m.endorsement ? { ...m.endorsement, byName: name(data, m.endorsement.by), verdictAr: VERDICT_LABELS_AR[m.endorsement.verdict] } : null,
  };
}

function threadView(data: BridgeData, t: ThreadRecord, projects: Map<string, string>): Record<string, unknown> {
  const msgs = [...data.messages.values()].filter((m) => m.threadId === t.id);
  return {
    ...t,
    projectName: projects.get(t.projectId) ?? t.projectId,
    leadName: name(data, t.lead),
    supervisorName: t.supervisor ? name(data, t.supervisor) : null,
    executorNames: t.executors.map((e) => name(data, e)),
    charterVersion: currentCharter(data, t.id)?.version ?? 0,
    counts: {
      awaiting: msgs.filter((m) => m.status === 'awaiting_endorsement').length,
      pending: msgs.filter((m) => m.status === 'pending').length,
      approved: msgs.filter((m) => m.status === 'approved').length,
    },
  };
}

function projectsMap(): Map<string, string> {
  return new Map(loadSystemConfig().watchedProjects.map((p) => [p.id, p.name]));
}

function threadIdOf(v: unknown): string {
  if (typeof v !== 'string' || !THREAD_ID.test(v)) throw new HttpError(400, 'معرّف الخيط غير صالح.');
  return v;
}

function messageIdOf(v: unknown): string {
  if (typeof v !== 'string' || !MESSAGE_ID.test(v)) throw new HttpError(400, 'معرّف الجولة غير صالح.');
  return v;
}

/**
 * Hint بالعربي: دالة إرجاع مسارات جسر الوكلاء.
 */
export function getBridgeRoutes(): RouteDefinition[] {
  const commander = { requiresSession: true, commanderOnly: true } as const;
  return [
    {
      method: 'GET',
      path: '/api/bridge/state',
      ...commander,
      handler: ({ res, session }) => {
        const data = readBridge(bkOf(session));
        const projects = projectsMap();
        // 5.3.0: الخيط المحذوف يختفي بجولاته من كل مكان (ومنها «بانتظار قرارك»)
        const alive = (threadId: string) => data.threads.get(threadId)?.status !== 'deleted';
        const queue = [...data.messages.values()]
          .filter((m) => (m.status === 'pending' || m.status === 'awaiting_endorsement') && alive(m.threadId))
          .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
          .map((m) => messageView(data, m));
        // كل ما في القائمة ينتظر قرار القائد (وما ينتظر توصية المشرف يعتمده إن شاء بلا انتظارها)
        const pending = queue.length;
        sendJson(res, 200, {
          agents: [...data.agents.values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt)).map(agentView),
          threads: [...data.threads.values()].filter((t) => t.status !== 'deleted').sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).map((t) => threadView(data, t, projects)),
          queue,
          pendingCount: pending,
          summaryAr: pending ? `⏳ بانتظار موافقتك: ${countAr(pending, AR_COUNT.round)}.` : '✅ لا شيء ينتظر موافقتك.',
          projects: [...projects].map(([id, n]) => ({ id, name: n })),
          harnesses: AGENT_HARNESSES.map((h) => ({ id: h, labelAr: HARNESS_LABELS_AR[h] })),
          defaultMode: readDefaultBridgeMode(),
          unreadable: data.unreadable,
        });
      },
    },
    {
      method: 'GET',
      path: '/api/bridge/thread',
      ...commander,
      handler: ({ res, query, session }) => {
        const id = threadIdOf(query.get('id'));
        const data = readBridge(bkOf(session));
        const t = data.threads.get(id);
        if (!t || t.status === 'deleted') throw new HttpError(404, 'الخيط غير موجود.');
        sendJson(res, 200, {
          thread: threadView(data, t, projectsMap()),
          charters: [...data.charters.values()].filter((c) => c.threadId === id).sort((a, b) => b.version - a.version),
          messages: [...data.messages.values()].filter((m) => m.threadId === id).sort((a, b) => a.seq - b.seq).map((m) => messageView(data, m)),
        });
      },
    },
    {
      method: 'POST',
      path: '/api/bridge/agents/save',
      ...commander,
      handler: ({ res, body, session }) => {
        const a = run(() => saveAgent(bkOf(session), { id: body.id, nameAr: body.nameAr, harness: body.harness, model: body.model, device: body.device, capability: body.capability, expectedClient: body.expectedClient, enabled: body.enabled }));
        const launch = writeOllamaLaunchConfig(a);
        sendJson(res, 200, { ok: true, agent: agentView(a), messageAr: `✅ حُفظ الوكيل «${a.nameAr}».${launch ? ' وكُتب ملف MCP المستقل له، وسطر التشغيل في بطاقته.' : ''}` });
      },
    },
    {
      method: 'POST',
      path: '/api/bridge/agents/adopt',
      ...commander,
      handler: ({ res, body, session }) => {
        const a = run(() => adoptLastSeenClient(bkOf(session), readString(body, 'id', 40)));
        sendJson(res, 200, { ok: true, agent: agentView(a), messageAr: `✅ اعتُمد البرنامج «${a.expectedClient}» للوكيل «${a.nameAr}».` });
      },
    },
    {
      method: 'POST',
      path: '/api/bridge/threads/create',
      ...commander,
      handler: ({ res, body, session }) => {
        const projectId = readString(body, 'projectId', 200);
        if (!projectsMap().has(projectId)) throw new HttpError(400, 'اختر مشروعاً من الرادار.');
        const t = run(() => createThread(bkOf(session), { projectId, title: body.title, lead: body.lead, supervisor: body.supervisor || null, executors: body.executors, mode: body.mode ?? readDefaultBridgeMode(), charter: body.charter }));
        sendJson(res, 200, { ok: true, thread: t, messageAr: `✅ أُنشئ الخيط «${t.title}».` });
      },
    },
    {
      method: 'POST',
      path: '/api/bridge/threads/update',
      ...commander,
      handler: ({ res, body, session }) => {
        const id = threadIdOf(body.id);
        if (body.projectId !== undefined) throw new HttpError(400, 'مشروع الخيط لا يتغيّر.');
        const t = run(() => updateThread(bkOf(session), id, { title: body.title, lead: body.lead, supervisor: body.supervisor === '' ? null : body.supervisor, executors: body.executors, status: body.status }));
        sendJson(res, 200, { ok: true, thread: t, messageAr: '✅ حُفظ الخيط.' });
      },
    },
    {
      // 5.3.0: «🗑️ حذف الخيط» (بكلمة المرور الرئيسية): يختفي بجولاته من كل الأجهزة
      method: 'POST',
      path: '/api/bridge/threads/delete',
      ...commander,
      handler: ({ res, body, session }) => {
        assertSettingsAuth(session);
        const t = run(() => deleteThread(bkOf(session), threadIdOf(body.id)));
        syncTick(session!.vault);
        sendJson(res, 200, { ok: true, messageAr: `🗑️ حُذف الخيط «${t.title}» بجولاته، ويختفي من أجهزتك مع المزامنة التالية.` });
      },
    },
    {
      method: 'POST',
      path: '/api/bridge/threads/mode',
      ...commander,
      handler: ({ res, body, session }) => {
        const t = run(() => setThreadMode(bkOf(session), threadIdOf(body.id), body.mode));
        sendJson(res, 200, { ok: true, thread: t, messageAr: t.mode === 'A' ? '✅ النمط (أ): كل جولة تمرّ عليك مباشرة.' : '✅ النمط (ب): جولات المنفّذين تمرّ على المشرف أولاً، ثم عليك.' });
      },
    },
    {
      method: 'POST',
      path: '/api/bridge/charter',
      ...commander,
      handler: ({ res, body, session }) => {
        const c = run(() => writeCharterByCommander(bkOf(session), threadIdOf(body.threadId), body.body));
        sendJson(res, 200, { ok: true, charter: c, messageAr: `✅ الضوابط الآن الإصدار v${c.version}.` });
      },
    },
    {
      method: 'POST',
      path: '/api/bridge/messages/approve',
      ...commander,
      handler: ({ res, body, session }) => {
        const m = run(() => approveMessage(bkOf(session), messageIdOf(body.id), { body: body.body, note: body.note, useSuggested: body.useSuggested === true }));
        sendJson(res, 200, { ok: true, message: { id: m.id, status: m.status, edited: m.originalBody !== null }, messageAr: m.originalBody !== null ? '✅ اعتُمدت بتعديلك، وأُرسلت.' : '✅ اعتُمدت وأُرسلت.' });
      },
    },
    {
      method: 'POST',
      path: '/api/bridge/messages/return',
      ...commander,
      handler: ({ res, body, session }) => {
        const m = run(() => returnMessage(bkOf(session), messageIdOf(body.id), body.note));
        sendJson(res, 200, { ok: true, message: { id: m.id, status: m.status }, messageAr: '↩️ أُرجعت إلى مرسلها بملاحظتك.' });
      },
    },
    {
      method: 'POST',
      path: '/api/bridge/directive',
      ...commander,
      handler: ({ res, body, session }) => {
        const m = run(() => sendDirective(bkOf(session), threadIdOf(body.threadId), body.to, body.body));
        sendJson(res, 200, { ok: true, message: { id: m.id, seq: m.seq }, messageAr: '✅ أُرسل التوجيه (معتمد فوراً).' });
      },
    },
    {
      method: 'POST',
      path: '/api/bridge/default-mode',
      ...commander,
      handler: ({ res, body }) => {
        if (body.mode !== 'A' && body.mode !== 'B') throw new HttpError(400, 'النمط يجب أن يكون A أو B.');
        const raw = readRawSettings() as { bridge?: Record<string, unknown> };
        updateSystemSettings({ bridge: { ...(raw.bridge ?? {}), defaultMode: body.mode } });
        sendJson(res, 200, { ok: true, defaultMode: body.mode });
      },
    },
  ];
}
