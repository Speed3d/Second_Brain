/**
 * ============================================================================
 * الملف: src/features/dashboard-app/routes/inbox-routes.ts
 * القسم: Dashboard App -> Routes (صندوق الوارد الذكي، الإصدار 4.5.0 — docs/12 القسم 3.5)
 * Hint بالعربي: كلها للقائد فقط (requiresSession و commanderOnly)، ومفتاحها من مفتاح معرفته.
 *               - GET  /api/inbox/state    الجديد باقتراحه، وآخر المعتمد والمتجاهَل، والمشاريع.
 *               - GET  /api/inbox/count    عدد الجديد (لشارة 📥 و«بانتظار قرارك»).
 *               - POST /api/inbox/capture  { text } إلقاء سريع (يُصنَّف محلياً).
 *               - POST /api/inbox/update   { id, text } تعديل النص وإعادة التصنيف.
 *               - POST /api/inbox/file     { id, type, title, projectId, due } الاعتماد: مهمة أو عقدة معرفة.
 *               - POST /api/inbox/dismiss و /restore و /delete   { id }
 * ============================================================================
 */

import { loadSystemConfig } from '../../../core/config-manager.ts';
import { deriveKnowledgeKey } from '../../knowledge/knowledge-store.ts';
import { deriveTaskKey, readTasks } from '../../tasks/task-store.ts';
import { isDay, localDay } from '../../tasks/task-types.ts';
import { captureInbox, deleteInbox, dismissInbox, fileInbox, inboxNewCount, restoreInbox, updateInboxText } from '../../inbox/inbox-service.ts';
import { INBOX_ID, INBOX_TYPE_LABELS_AR, type InboxItem } from '../../inbox/inbox-types.ts';
import { HttpError, sendJson, type RouteContext, type RouteDefinition } from '../http-utils.ts';
import { dayAr } from './task-routes.ts';

function keysOf(session: RouteContext['session']): { kk: Buffer; tk: Buffer } {
  const kk = deriveKnowledgeKey(session!.vault.dataKey);
  return { kk, tk: deriveTaskKey(kk) };
}

function run<T>(fn: () => T): T {
  try {
    return fn();
  } catch (err) {
    if (err instanceof Error) throw new HttpError(400, err.message);
    throw err;
  }
}

function idOf(v: unknown): string {
  if (typeof v !== 'string' || !INBOX_ID.test(v)) throw new HttpError(400, 'معرّف عنصر الوارد غير صالح.');
  return v;
}

function projectsList(): Array<{ id: string; name: string }> {
  return loadSystemConfig().watchedProjects.map((p) => ({ id: p.id, name: p.name }));
}

function itemView(it: InboxItem, projects: Map<string, string>): Record<string, unknown> {
  return {
    ...it,
    typeAr: INBOX_TYPE_LABELS_AR[it.suggestion.type],
    projectName: it.suggestion.projectId ? projects.get(it.suggestion.projectId) ?? it.suggestion.projectId : '',
    dueAr: dayAr(it.suggestion.due),
  };
}

const RECENT = 30;

/**
 * Hint بالعربي: دالة إرجاع مسارات صندوق الوارد.
 */
export function getInboxRoutes(): RouteDefinition[] {
  const commander = { requiresSession: true, commanderOnly: true } as const;
  return [
    {
      method: 'GET',
      path: '/api/inbox/state',
      ...commander,
      handler: ({ res, session }) => {
        const { tk } = keysOf(session);
        const data = readTasks(tk);
        const list = projectsList();
        const projects = new Map(list.map((p) => [p.id, p.name]));
        const all = [...data.inbox.values()];
        const fresh = all.filter((i) => i.status === 'new').sort((a, b) => b.createdAt.localeCompare(a.createdAt));
        const byUpdate = (a: InboxItem, b: InboxItem) => b.updatedAt.localeCompare(a.updatedAt);
        sendJson(res, 200, {
          items: fresh.map((i) => itemView(i, projects)),
          filed: all.filter((i) => i.status === 'filed').sort(byUpdate).slice(0, RECENT).map((i) => itemView(i, projects)),
          dismissed: all.filter((i) => i.status === 'dismissed').sort(byUpdate).slice(0, RECENT).map((i) => itemView(i, projects)),
          counts: { new: fresh.length, filed: all.filter((i) => i.status === 'filed').length, dismissed: all.filter((i) => i.status === 'dismissed').length },
          types: Object.entries(INBOX_TYPE_LABELS_AR).map(([id, labelAr]) => ({ id, labelAr })),
          projects: list,
          today: localDay(),
        });
      },
    },
    {
      method: 'GET',
      path: '/api/inbox/count',
      ...commander,
      handler: ({ res, session }) => {
        sendJson(res, 200, { new: inboxNewCount(keysOf(session).tk) });
      },
    },
    {
      method: 'POST',
      path: '/api/inbox/capture',
      ...commander,
      handler: ({ res, body, session }) => {
        const it = run(() => captureInbox(keysOf(session).tk, { text: body.text, url: body.url }, projectsList()));
        sendJson(res, 200, { ok: true, item: it, messageAr: `📥 في الوارد. الاقتراح: ${INBOX_TYPE_LABELS_AR[it.suggestion.type]}.` });
      },
    },
    {
      method: 'POST',
      path: '/api/inbox/update',
      ...commander,
      handler: ({ res, body, session }) => {
        const it = run(() => updateInboxText(keysOf(session).tk, idOf(body.id), body.text, projectsList()));
        sendJson(res, 200, { ok: true, item: it });
      },
    },
    {
      method: 'POST',
      path: '/api/inbox/file',
      ...commander,
      handler: ({ res, body, session }) => {
        if (body.projectId && !projectsList().some((p) => p.id === String(body.projectId))) throw new HttpError(400, 'اختر مشروعاً من الرادار.');
        if (body.due && !isDay(body.due)) throw new HttpError(400, 'الموعد غير صالح (YYYY-MM-DD).');
        const { kk, tk } = keysOf(session);
        const r = run(() => fileInbox(tk, kk, idOf(body.id), { type: body.type, title: body.title, projectId: body.projectId, due: body.due }));
        const where = r.type === 'task' ? 'في «✅ المهام»' : 'في «🧠 المعرفة»';
        sendJson(res, 200, { ok: true, item: r.item, ref: r.ref, type: r.type, messageAr: `${INBOX_TYPE_LABELS_AR[r.type]}: حُفظ ${where}.` });
      },
    },
    {
      method: 'POST',
      path: '/api/inbox/dismiss',
      ...commander,
      handler: ({ res, body, session }) => {
        run(() => dismissInbox(keysOf(session).tk, idOf(body.id)));
        sendJson(res, 200, { ok: true, messageAr: '🗃️ تُجوهل (تجده في «المتجاهَلة»).' });
      },
    },
    {
      method: 'POST',
      path: '/api/inbox/restore',
      ...commander,
      handler: ({ res, body, session }) => {
        run(() => restoreInbox(keysOf(session).tk, idOf(body.id)));
        sendJson(res, 200, { ok: true, messageAr: '↩️ عاد إلى الوارد.' });
      },
    },
    {
      method: 'POST',
      path: '/api/inbox/delete',
      ...commander,
      handler: ({ res, body, session }) => {
        run(() => deleteInbox(keysOf(session).tk, idOf(body.id)));
        sendJson(res, 200, { ok: true, messageAr: '🗑️ حُذف من الوارد (وما صار مهمة أو معرفة يبقى).' });
      },
    },
  ];
}
