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
 *               - 4.5.1: POST /api/inbox/upload  { kind: file|voice, name, mime, dataBase64, durationSec?, text? } (JSON بحد 36MB،
 *                        فالمرفق حتى 25MB بعد فك base64).
 *                        GET  /api/inbox/attachment?id=IN-…  المرفق مفكوكاً: الصور والصوت تُعرض داخل الصفحة بسياسة
 *                        «sandbox» وبلا تخمين نوع، وما سواها تنزيل فقط (لا يُعرض HTML أو SVG مرفوع داخل البرنامج أبداً).
 *               - 4.5.2: POST /api/inbox/ai-classify { id }   «✨ صنّف بالذكاء» لعنصر جديد (اقتراح فقط، لا اعتماد).
 *                        POST /api/inbox/ai-provider { choice }   مزوّده على هذا الجهاز (والاختيار والقائمة في /state).
 * ============================================================================
 */

import { loadSystemConfig } from '../../../core/config-manager.ts';
import { deriveKnowledgeKey } from '../../knowledge/knowledge-store.ts';
import { deriveTaskKey, readTasks } from '../../tasks/task-store.ts';
import { isDay, localDay } from '../../tasks/task-types.ts';
import { captureAttachment, captureInbox, deleteInbox, dismissInbox, fileInbox, inboxNewCount, restoreInbox, updateInboxText } from '../../inbox/inbox-service.ts';
import { ATTACHMENTS_WARN_BYTES, MAX_ATTACHMENT_BYTES, listBlobFiles, readBlob } from '../../inbox/inbox-blobs.ts';
import { INBOX_ID, INBOX_TYPE_LABELS_AR, type InboxItem } from '../../inbox/inbox-types.ts';
import { HttpError, sendJson, type RouteContext, type RouteDefinition } from '../http-utils.ts';
import { InboxAiError, InboxAiReplyError, classifyInboxWithAi, getInboxAiProvider, setInboxAiProvider } from '../../inbox/inbox-ai.ts';
import { providerChat, resolveExtractionProviders } from '../../knowledge/extraction-service.ts';
import { PROVIDER_LABELS_AR } from './knowledge-routes.ts';
import { isActiveVaultSession } from '../session-manager.ts';

/** مهلة «صنّف بالذكاء» (Claude عبر الاشتراك قد يأخذ عشرات الثواني) */
const AI_TIMEOUT_MS = 180_000;

function aiProviders(session: RouteContext['session']): { choice: string; providers: Array<{ id: string; labelAr: string; configured: boolean }> } {
  return providerOptions(session, getInboxAiProvider());
}

/** 4.7.1: قائمة المزوّدين بحالة تهيئتها واختيار الجهاز (للوارد وللتقارير) */
export function providerOptions(session: RouteContext['session'], choice: string): { choice: string; providers: Array<{ id: string; labelAr: string; configured: boolean }> } {
  const vault = session!.vault;
  const order = resolveExtractionProviders('auto', vault).map((p) => PROVIDER_LABELS_AR[p.id] ?? p.id);
  return {
    choice,
    providers: (['auto', 'claude-cli', 'claude', 'gemini', 'ollama'] as const).map((id) => ({
      id,
      labelAr: id === 'auto' ? `حسب ترتيب المساعد (${order.join(' ← ') || 'لا مزوّد'})` : PROVIDER_LABELS_AR[id],
      configured: id === 'auto' ? order.length > 0 : resolveExtractionProviders(id, vault)[0].isConfigured(),
    })),
  };
}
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

/** الأنواع التي تُعرض داخل الصفحة (صور وصوت). SVG خارجها: قد يحمل سكربتاً */
export const INLINE_MIME = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'audio/webm', 'audio/ogg', 'audio/mp4', 'audio/mpeg', 'audio/wav', 'audio/x-wav']);

export function bytesAr(n: number): string {
  if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)}MB`;
  if (n >= 1024) return `${Math.round(n / 1024)}KB`;
  return `${n}B`;
}

/** مجموع المرفقات على هذا الجهاز وتنبيهه (قرار القائد: تنبيه إن كبر) */
function attachmentsUsage(): { bytes: number; count: number; warnAr: string | null } {
  const files = listBlobFiles();
  const bytes = files.reduce((a, f) => a + f.size, 0);
  return {
    bytes,
    count: files.length,
    warnAr: bytes > ATTACHMENTS_WARN_BYTES ? `⚠️ المرفقات ${bytesAr(bytes)}: تكبر النسخ الكاملة في Drive (آخر 10 تُبقى). احذف ما لم تعد تحتاجه من الوارد.` : null,
  };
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
          attachments: attachmentsUsage(),
          ai: aiProviders(session),
          maxAttachmentBytes: MAX_ATTACHMENT_BYTES,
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
      path: '/api/inbox/upload',
      ...commander,
      // 25MB بعد base64 (×4/3) مع هامش للحقول الأخرى
      maxBodyBytes: Math.ceil((MAX_ATTACHMENT_BYTES * 4) / 3) + 64 * 1024,
      handler: ({ res, body, session }) => {
        const b64 = typeof body.dataBase64 === 'string' ? body.dataBase64 : '';
        if (!b64 || !/^[A-Za-z0-9+/]+=*$/.test(b64)) throw new HttpError(400, 'بيانات المرفق غير صالحة.');
        const data = Buffer.from(b64, 'base64');
        if (data.length > MAX_ATTACHMENT_BYTES) throw new HttpError(413, 'المرفق أكبر من 25MB.');
        const it = run(() => captureAttachment(keysOf(session).tk, { kind: body.kind, name: body.name, mime: body.mime, data, durationSec: body.durationSec, text: body.text }, projectsList()));
        const usage = attachmentsUsage();
        sendJson(res, 200, {
          ok: true,
          item: it,
          messageAr: (it.kind === 'voice' ? '🎙️ حُفظ التسجيل في الوارد (بانتظار التحويل إلى نص).' : `📎 حُفظ «${it.attachment!.name}» في الوارد (${bytesAr(it.attachment!.size)}).`) + (usage.warnAr ? ` ${usage.warnAr}` : ''),
        });
      },
    },
    {
      method: 'GET',
      path: '/api/inbox/attachment',
      ...commander,
      handler: ({ res, query, session }) => {
        const { tk } = keysOf(session);
        const item = readTasks(tk).inbox.get(idOf(query.get('id')));
        if (!item || !item.attachment) throw new HttpError(404, 'لا مرفق لهذا العنصر.');
        const data = run(() => readBlob(tk, item.attachment!.id));
        const inline = INLINE_MIME.has(item.attachment.mime) && query.get('download') !== '1';
        const ascii = item.attachment.name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
        res.writeHead(200, {
          'Content-Type': inline ? item.attachment.mime : 'application/octet-stream',
          'Content-Length': String(data.length),
          'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(item.attachment.name)}`,
          'Content-Security-Policy': "sandbox; default-src 'none'",
          'Cache-Control': 'no-store',
        });
        res.end(data);
      },
    },
    {
      method: 'POST',
      path: '/api/inbox/ai-provider',
      ...commander,
      handler: ({ res, body }) => {
        const choice = run(() => setInboxAiProvider(body.choice));
        sendJson(res, 200, { ok: true, choice, messageAr: `✨ مزوّد التصنيف بالذكاء: ${choice === 'auto' ? 'حسب ترتيب المساعد' : PROVIDER_LABELS_AR[choice]}.` });
      },
    },
    {
      method: 'POST',
      path: '/api/inbox/ai-classify',
      ...commander,
      handler: async (ctx) => {
        const { res, body, session } = ctx;
        const id = idOf(body.id);
        const choice = getInboxAiProvider();
        const providers = resolveExtractionProviders(choice, session!.vault).filter((p) => p.isConfigured());
        if (!providers.length) {
          throw new HttpError(400, choice === 'auto' ? 'لا يوجد مزوّد مهيّأ في ترتيب المساعد. اختر مزوّداً من القائمة بجانب الزر، أو أضف مفتاحاً في الإعدادات.' : `المزوّد «${PROVIDER_LABELS_AR[choice]}» غير مهيّأ على هذا الجهاز. اختر غيره.`);
        }
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), AI_TIMEOUT_MS);
        // إغلاق المتصفح للاتصال يوقف المزوّد (حدث الرد لا الطلب: الطلب يُغلق بمجرد قراءة جسمه)
        res.on('close', () => {
          if (!res.writableFinished) controller.abort();
        });
        try {
          // اسم المزوّد بتسميته في الواجهة («Ollama»، «Claude (اشتراكك)») في السبب والرسالة
          const base = providerChat(providers);
          const chat: typeof base = async (system, user, signal) => {
            const out = await base(system, user, signal);
            return { ...out, providerUsed: PROVIDER_LABELS_AR[out.providerUsed] ?? out.providerUsed };
          };
          const r = await classifyInboxWithAi(keysOf(session).tk, id, chat, projectsList(), { signal: controller.signal });
          // ISS-051: الجلسة قد قُفلت أثناء انتظار المزوّد؛ ما كُتب اقتراح فقط، فلا خطر، لكن لا نعيد بيانات لجلسة منتهية
          if (!isActiveVaultSession(session)) throw new HttpError(401, 'قُفلت الخزنة أثناء التصنيف.');
          sendJson(res, 200, { ok: true, item: r.item, providerUsed: r.providerUsed, messageAr: `✨ اقتراح ${r.providerUsed}: ${INBOX_TYPE_LABELS_AR[r.item.suggestion.type]} — «${r.item.suggestion.title}». راجعه ثم اعتمد.` });
        } catch (err) {
          if (err instanceof HttpError) throw err;
          if (controller.signal.aborted) throw new HttpError(504, 'انتهت مهلة المزوّد. جرّب مزوّداً آخر.');
          // خطأ الطلب (عنصر غير جديد، أو بلا نص) 400، ورد المزوّد غير الصالح أو فشله 502
          throw new HttpError(err instanceof InboxAiError && !(err instanceof InboxAiReplyError) ? 400 : 502, err instanceof Error ? err.message : String(err));
        } finally {
          clearTimeout(timer);
        }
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
