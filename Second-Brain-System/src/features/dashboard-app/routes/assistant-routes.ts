/**
 * ============================================================================
 * الملف: src/features/dashboard-app/routes/assistant-routes.ts
 * القسم: Features -> Dashboard App -> Routes (مسارات المساعد الذكي)
 * Hint بالعربي: - سؤال المساعد برد كامل (/api/assistant) أو برد متدفق SSE (/api/assistant/stream).
 *               - حالة المزوّدين (مهيّأ / متاح) لعرضها في الواجهة.
 *               - حفظ مفاتيح Claude و Gemini داخل الخزنة المشفرة (للقائد فقط).
 *               - اختبار الاتصال بمزوّد واحد برسالة قصيرة ثابتة (/api/assistant/test).
 *               - حفظ كل سؤال وجوابه في محادثة مشفّرة بمفتاح الخزنة (عندما تكون الخزنة مفتوحة).
 *               - 4.4.2: مع الرد في وضع القائد «مهام مقترحة» (suggestedTasks) من استخراج محلي سريع، لبطاقة
 *                 «أضيفها كمهمة؟». لا يُنشأ شيء هنا: الإنشاء من البطاقة بموافقة القائد (/api/tasks/save).
 * ============================================================================
 */

import { isLocalOrPrivateUrl, loadSystemConfig, readRawSettings, updateSystemSettings } from '../../../core/config-manager.ts';
import { listModelSources, probeSource, sourceKeySecretId, LOCAL_OLLAMA_SOURCE_ID } from '../../assistant/model-sources.ts';
import type { ModelSourceConfig } from '../../../shared/types.ts';
import { assertSettingsAuth } from './state-routes.ts';
import { logSystemInfo } from '../../../core/logger.ts';
import type { AIProviderId } from '../../../shared/types.ts';
import { askSecondBrainAssistant } from '../../assistant/assistant-engine.ts';
import { testProviderConnection, TESTABLE_PROVIDERS } from '../../assistant/provider-tester.ts';
import { buildProviderById, buildProviders, PROVIDER_KEY_SECRET_IDS, resolveProviderKeys } from '../../assistant/providers/provider-registry.ts';
import { appendConversationTurn } from '../../conversations/conversation-store.ts';
import { appendFamilyLog } from '../../family-emergency/family-portal.ts';
import { redactSecrets } from '../../../shared/secret-redaction.ts';
import { checkWriteAccess } from '../../sync/sync-context.ts';
import { deleteVaultSecret, upsertVaultSecret } from '../../vault/vault-manager.ts';
import { HttpError, readString, sendJson, type RouteContext, type RouteDefinition } from '../http-utils.ts';
import { isActiveVaultSession } from '../session-manager.ts';
import { deriveKnowledgeKey } from '../../knowledge/knowledge-store.ts';
import { deriveBridgeKey, readBridge } from '../../agent-bridge/bridge-store.ts';
import { postToRoom, roomContextText } from '../../project-room/room-service.ts';
import { deriveTaskKey, readTasks } from '../../tasks/task-store.ts';
import { suggestTasks, type TaskSuggestion } from '../../tasks/task-suggest.ts';
import { localDay } from '../../tasks/task-types.ts';

/**
 * Hint بالعربي: 4.4.2: المهام المقترحة من السؤال والرد، للقائد وحده في وضعه (العائلة لا ترى المهام).
 *               أي خطأ هنا لا يُسقط الرد: تُرجع قائمة فارغة.
 */
export function suggestedTasksFor(session: RouteContext['session'], mode: 'commander' | 'wife_emergency', question: string, answer: string, today: string = localDay()): TaskSuggestion[] {
  if (mode !== 'commander' || !session || session.vault.unlockedBy !== 'commander' || !isActiveVaultSession(session)) return [];
  try {
    const data = readTasks(deriveTaskKey(deriveKnowledgeKey(session.vault.dataKey)));
    const openTitles = [...data.tasks.values()].filter((t) => t.status !== 'done').map((t) => t.title);
    const projects = loadSystemConfig().watchedProjects.map((p) => ({ id: p.id, name: p.name }));
    return suggestTasks({ question, answer, today, projects, openTitles });
  } catch (err) {
    logSystemInfo('Tasks', `تعذر اقتراح المهام: ${err instanceof Error ? err.message : String(err)}`);
    return [];
  }
}

/**
 * Hint بالعربي: دالة قراءة السؤال والوضع وسجل المحادثة من جسم الطلب والتحقق منها.
 */
export function readAssistantInput(body: Record<string, unknown>): {
  question: string;
  mode: 'commander' | 'wife_emergency';
  history: unknown;
  conversationId?: string;
  modelChoice?: { sourceId: string; model: string } | null;
  projectId?: string;
} {
  const question = readString(body, 'question', 8000).trim();
  if (!question) throw new HttpError(400, 'يرجى كتابة السؤال.');
  const conversationId = typeof body.conversationId === 'string' && /^[a-z0-9-]{8,64}$/.test(body.conversationId) ? body.conversationId : undefined;
  // 5.2.0: نموذج مثبّت من قائمة المحادثة (المعرّف بالحروف المسموحة، واسم النموذج بلا محارف تحكم)
  const mc = (body.modelChoice && typeof body.modelChoice === 'object' ? body.modelChoice : null) as { sourceId?: unknown; model?: unknown } | null;
  const modelChoice =
    mc && typeof mc.sourceId === 'string' && /^[a-z0-9][a-z0-9-]{1,39}$/.test(mc.sourceId) && typeof mc.model === 'string' && /^[\w.:/@+-]{1,160}$/.test(mc.model)
      ? { sourceId: mc.sourceId, model: mc.model }
      : null;
  // 5.4.0: غرفة مشروع مفتوحة في «القيادة»
  const projectId = typeof body.projectId === 'string' && /^[A-Za-z0-9_-]{1,120}$/.test(body.projectId) ? body.projectId : undefined;
  return { question, mode: body.mode === 'wife_emergency' ? 'wife_emergency' : 'commander', history: body.history, conversationId, modelChoice, projectId };
}

/**
 * Hint بالعربي: 5.4.0: سياق غرفة المشروع للمساعد (جلسة القائد وحدها، ومشروع مسجّل). null إن لم تكن غرفة.
 */
export function roomFor(session: RouteContext['session'], input: ReturnType<typeof readAssistantInput>): { projectId: string; projectName: string; recentText: string } | null {
  if (!input.projectId || input.mode !== 'commander' || !session || session.vault.unlockedBy !== 'commander' || !session.vault.dataKey?.length) return null;
  const project = loadSystemConfig().watchedProjects.find((p) => p.id === input.projectId);
  if (!project) return null;
  try {
    const data = readBridge(deriveBridgeKey(deriveKnowledgeKey(session.vault.dataKey)));
    return { projectId: project.id, projectName: project.name, recentText: roomContextText(data, project.id) };
  } catch {
    return { projectId: project.id, projectName: project.name, recentText: '' };
  }
}

/**
 * Hint بالعربي: 5.4.0: سؤال القائد وجواب المساعد يُكتبان في غرفة المشروع، فيقرؤهما الوكلاء على كل الأجهزة. لا يرمي.
 */
export function postTurnToRoom(session: RouteContext['session'], input: ReturnType<typeof readAssistantInput>, reply: { answerAr: string; sourceLabel?: string; providerUsed: AIProviderId; model: string }): void {
  const room = roomFor(session, input);
  if (!room || !isActiveVaultSession(session!)) return;
  try {
    const bk = deriveBridgeKey(deriveKnowledgeKey(session!.vault.dataKey));
    postToRoom(bk, { projectId: room.projectId, from: 'commander', body: input.question });
    postToRoom(bk, { projectId: room.projectId, from: 'assistant', body: reply.answerAr });
  } catch (err) {
    logSystemInfo('Room', `تعذّرت كتابة المحادثة في غرفة المشروع: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/**
 * Hint بالعربي: دالة حفظ السؤال وجوابه في المحادثة المشفّرة إن كانت الخزنة مفتوحة.
 *               تُرجع معرّف المحادثة، أو null إن لم يمكن الحفظ (الخزنة مقفلة أو خطأ في الكتابة).
 */
export function saveAssistantTurn(
  session: RouteContext['session'],
  input: ReturnType<typeof readAssistantInput>,
  reply: { answerAr: string; providerUsed: AIProviderId; model: string; sourceLabel?: string }
): string | null {
  if (!session) return null;
  // 3.9.8 (ISS-051): الجلسة قُرئت قبل انتظار المزوّد؛ إن قُفلت أو استُبدلت أثناءه فلا يُكتب بها شيء
  if (!isActiveVaultSession(session)) return null;
  // 3.1.0: سجل خطوات الطوارئ: سؤال العائلة للمساعد (أول 120 حرفاً، بعد تنقية الأسرار)
  if (session.vault.unlockedBy !== 'commander') {
    const excerpt = redactSecrets(input.question).text.replace(/\s+/g, ' ').slice(0, 120);
    appendFamilyLog(session.vault, { action: 'assistant_question', detailAr: excerpt + (input.question.length > 120 ? '…' : '') });
  }
  // وضع القراءة (المرحلة ج): المحادثات مشتركة بين الأجهزة، فلا تُحفظ إلا على حامل صلاحية الكتابة
  if (!checkWriteAccess().allowed) return null;
  try {
    return appendConversationTurn(session.vault, {
      conversationId: input.conversationId,
      mode: input.mode === 'wife_emergency' ? 'family' : 'commander',
      question: input.question,
      answer: reply.answerAr,
      providerUsed: reply.providerUsed,
      model: reply.model,
      source: reply.sourceLabel,
      ...(input.projectId && input.mode === 'commander' ? { projectId: input.projectId } : {}),
    });
  } catch (err) {
    logSystemInfo('Conversations', `تعذر حفظ المحادثة: ${err instanceof Error ? err.message : String(err)}`);
    return null;
  }
}

/**
 * Hint بالعربي: وضع القائد يحتاج جلسة قائد (ISS-053)؛ جلسة العائلة تسأل بوضع العائلة وحده.
 *               يُفحص قبل بدء البث، فيصل الرفض رداً JSON عادياً.
 */
function assertAssistantModeAllowed(session: RouteContext['session'], mode: 'commander' | 'wife_emergency'): void {
  if (mode === 'commander' && session?.vault.unlockedBy !== 'commander') {
    throw new HttpError(403, 'وضع القائد يحتاج فتح الخزنة بكلمة المرور الرئيسية. في جلسة العائلة استعملي وضع العائلة.');
  }
}

/**
 * Hint بالعربي: دالة سبب عدم حفظ المحادثة (لعرضه تحت الرد): الخزنة مقفلة، أو الجهاز في وضع القراءة.
 */
export function unsavedReasonAr(session: RouteContext['session'], conversationId: string | null): string | null {
  if (conversationId) return null;
  if (!session || !isActiveVaultSession(session)) return 'لم تُحفظ هذه المحادثة لأن الخزنة مقفلة. افتح الخزنة ليُحفظ ما بعدها.';
  const access = checkWriteAccess();
  return access.allowed ? 'تعذر حفظ المحادثة.' : `لم تُحفظ هذه المحادثة: ${access.reasonAr}`;
}

/**
 * Hint بالعربي: دالة كتابة حدث SSE واحد إلى المتصفح.
 */
export function writeSseEvent(ctx: RouteContext, eventName: string, data: unknown): void {
  if (!ctx.res.writableEnded) ctx.res.write(`event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`);
}

/**
 * Hint بالعربي: دالة إرجاع قائمة مسارات المساعد الذكي.
 */
export function getAssistantRoutes(): RouteDefinition[] {
  return [
    {
      method: 'POST',
      path: '/api/assistant',
      // 3.9.10 (ISS-053): المساعد يرسل سياق القائد إلى مزوّد ويستهلك حصته، فيحتاج جلسة
      requiresSession: true,
      handler: async ({ res, body, session }) => {
        const input = readAssistantInput(body);
        assertAssistantModeAllowed(session, input.mode);
        const reply = await askSecondBrainAssistant(input.question, input.mode, { history: input.history, vault: session?.vault, modelChoice: input.modelChoice, room: roomFor(session, input) });
        const conversationId = saveAssistantTurn(session, input, reply);
        postTurnToRoom(session, input, reply);
        sendJson(res, 200, { ...reply, conversationId, saved: Boolean(conversationId), saveBlockedAr: unsavedReasonAr(session, conversationId), suggestedTasks: suggestedTasksFor(session, input.mode, input.question, reply.answerAr) });
      },
    },
    {
      method: 'POST',
      path: '/api/assistant/stream',
      requiresSession: true,
      handler: async (ctx) => {
        const input = readAssistantInput(ctx.body);
        assertAssistantModeAllowed(ctx.session, input.mode);
        const controller = new AbortController();
        ctx.res.on('close', () => {
          if (!ctx.res.writableFinished) controller.abort();
        });
        ctx.res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-store',
          'X-Accel-Buffering': 'no',
        });
        try {
          const reply = await askSecondBrainAssistant(input.question, input.mode, {
            history: input.history,
            vault: ctx.session?.vault,
            signal: controller.signal,
            modelChoice: input.modelChoice,
            room: roomFor(ctx.session, input),
            onDelta: (text) => writeSseEvent(ctx, 'delta', { text }),
            onReset: () => writeSseEvent(ctx, 'reset', {}),
          });
          const conversationId = saveAssistantTurn(ctx.session, input, reply);
          postTurnToRoom(ctx.session, input, reply);
          // 4.1.0: معرّفات العُقد التي استند إليها الرد (وضع القائد وحده، وإلا فارغة)، لزر «في المخطط»
          writeSseEvent(ctx, 'done', { providerUsed: reply.providerUsed, model: reply.model, sourceLabel: reply.sourceLabel ?? null, pinnedNoticeAr: reply.pinnedNoticeAr ?? null, attempts: reply.attempts, referencedKnowledge: reply.referencedKnowledge ?? [], conversationId, saved: Boolean(conversationId), saveBlockedAr: unsavedReasonAr(ctx.session, conversationId), suggestedTasks: suggestedTasksFor(ctx.session, input.mode, input.question, reply.answerAr) });
        } catch (err) {
          writeSseEvent(ctx, 'error', { error: err instanceof Error ? err.message : 'حدث خطأ غير متوقع' });
        }
        ctx.res.end();
      },
    },
    {
      method: 'GET',
      path: '/api/assistant/providers',
      handler: async ({ res, session }) => {
        const config = loadSystemConfig();
        const providers = buildProviders(config, resolveProviderKeys(session?.vault), {
          assistantNameAr: config.assistantNameAr,
          familyTitle: config.familyMemberTitle,
          projects: [],
          projectReports: [],
          memoryCount: 0,
        });
        // 4.9.0: Antigravity خارج الترتيب الافتراضي، فتُعرض حالة تثبيته أيضاً (inOrder: false) لبطاقته في «الذكاء»
        const keys = resolveProviderKeys(session?.vault);
        const extra = providers.some((p) => p.id === 'antigravity-cli')
          ? []
          : [buildProviderById('antigravity-cli', config, keys, { assistantNameAr: config.assistantNameAr, familyTitle: config.familyMemberTitle, projects: [], projectReports: [], memoryCount: 0 })];
        const list = await Promise.all(
          [...providers.map((p) => ({ p, inOrder: true })), ...extra.map((p) => ({ p, inOrder: false }))].map(async ({ p, inOrder }) => {
            const configured = p.isConfigured();
            const availability = configured ? await p.checkAvailability() : { ok: false, reasonAr: 'غير مهيّأ' };
            return { id: p.id, labelAr: p.labelAr, configured, available: availability.ok, reasonAr: availability.reasonAr ?? null, inOrder };
          })
        );
        sendJson(res, 200, { vaultUnlocked: Boolean(session), providers: list });
      },
    },
    {
      method: 'POST',
      path: '/api/assistant/test',
      commanderOnly: true,
      handler: async ({ res, body, session }) => {
        const providerId = String(body.provider ?? '');
        if (!TESTABLE_PROVIDERS.includes(providerId as never)) throw new HttpError(400, 'المزوّد يجب أن يكون claude-cli أو antigravity-cli أو claude أو gemini أو ollama.');
        sendJson(res, 200, await testProviderConnection(providerId as (typeof TESTABLE_PROVIDERS)[number], session?.vault));
      },
    },
    {
      method: 'POST',
      path: '/api/assistant/keys',
      requiresSession: true,
      commanderOnly: true,
      handler: ({ res, body, session }) => {
        const provider = body.provider === 'gemini' ? 'gemini' : body.provider === 'claude' ? 'claude' : null;
        if (!provider) throw new HttpError(400, 'المزوّد يجب أن يكون claude أو gemini.');
        const apiKey = readString(body, 'apiKey', 500).trim();
        const secretId = PROVIDER_KEY_SECRET_IDS[provider];
        if (!apiKey) {
          deleteVaultSecret(session!.vault, secretId);
          sendJson(res, 200, { ok: true, messageAr: `تم حذف مفتاح ${provider} من الخزنة.` });
          return;
        }
        upsertVaultSecret(session!.vault, {
          id: secretId,
          category: 'api_key',
          title: provider === 'claude' ? 'مفتاح Claude API (للمساعد الذكي)' : 'مفتاح Gemini API (للمساعد الذكي)',
          secretValue: apiKey,
          notesForCommanderAr: 'يستخدمه المساعد الذكي داخل البرنامج فقط، ولا يُقرأ إلا والخزنة مفتوحة.',
          notesForWifeAr: 'مفتاح تقني يشغّل المساعد الذكي. لا تشاركيه مع أحد.',
        });
        sendJson(res, 200, { ok: true, messageAr: `🔒 تم حفظ مفتاح ${provider} مشفراً داخل الخزنة.` });
      },
    },
    {
      // 5.2.0: قائمة النماذج في المحادثة: كل مصدر وحالته ونماذجه (تُفحص كل 15 ثانية من الواجهة)
      method: 'GET',
      path: '/api/assistant/models',
      requiresSession: true,
      commanderOnly: true,
      handler: async ({ res, session }) => {
        const sources = listModelSources(loadSystemConfig(), session!.vault.secrets);
        sendJson(res, 200, { sources: await Promise.all(sources.map((s) => probeSource(s))) });
      },
    },
    {
      // 5.2.0: إضافة مصدر أو تعديله (بكلمة المرور الرئيسية). مفتاح Unsloth يُحفظ في الخزنة لا في الإعدادات
      method: 'POST',
      path: '/api/assistant/sources/save',
      requiresSession: true,
      commanderOnly: true,
      handler: ({ res, body, session }) => {
        assertSettingsAuth(session);
        const kind = body.kind === 'unsloth' ? 'unsloth' : body.kind === 'ollama' ? 'ollama' : null;
        if (!kind) throw new HttpError(400, 'النوع يجب أن يكون Ollama أو Unsloth Studio.');
        const label = readString(body, 'label', 60).trim();
        if (!label) throw new HttpError(400, 'اكتب اسماً للمصدر (مثل «MacBook»).');
        const url = readString(body, 'url', 200).trim().replace(/\/+$/, '');
        if (!isLocalOrPrivateUrl(url)) throw new HttpError(400, 'العنوان يجب أن يكون على هذا الجهاز أو في شبكة البيت (192.168.x أو 10.x أو 172.16–31.x أو اسم ‎.local)، مثل http://192.168.1.20:11434. والوصول من خارج البيت يأتي مع Cloudflare.');
        const requested = readString(body, 'id', 40).trim();
        const id = requested || `${kind}-${label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 24) || 'source'}-${Date.now().toString(36).slice(-4)}`;
        if (!/^[a-z0-9][a-z0-9-]{1,39}$/.test(id) || id === LOCAL_OLLAMA_SOURCE_ID) throw new HttpError(400, 'معرّف المصدر غير صالح.');
        const raw = readRawSettings() as { aiConfig?: Record<string, unknown> };
        const list = (Array.isArray(raw.aiConfig?.modelSources) ? raw.aiConfig!.modelSources : []) as ModelSourceConfig[];
        const others = list.filter((x) => x && x.id !== id);
        if (!list.some((x) => x && x.id === id) && others.length >= 12) throw new HttpError(400, 'الحد 12 مصدراً.');
        const entry: ModelSourceConfig = { id, label, kind, url };
        if (kind === 'unsloth') {
          const key = readString(body, 'apiKey', 300).trim();
          const secretId = sourceKeySecretId(id);
          if (key) {
            if (!/^[\x21-\x7e]{8,300}$/.test(key)) throw new HttpError(400, 'المفتاح غير صالح (انسخه كما يظهر في Unsloth Studio).');
            upsertVaultSecret(session!.vault, {
              id: secretId,
              category: 'api_key',
              title: `مفتاح Unsloth Studio (${label})`,
              secretValue: key,
              notesForCommanderAr: 'يستعمله المساعد للنماذج على Unsloth Studio، ولا يُقرأ إلا والخزنة مفتوحة.',
              notesForWifeAr: 'مفتاح تقني لنماذج الذكاء على الجهاز. لا تشاركيه مع أحد.',
            });
          } else if (!session!.vault.secrets.some((x) => x.id === secretId)) {
            throw new HttpError(400, 'أدخل مفتاح Unsloth Studio (Studio ← الإعدادات ← API ← Create).');
          }
          entry.keySecretId = secretId;
        }
        updateSystemSettings({ aiConfig: { ...(raw.aiConfig ?? {}), modelSources: [...others, entry] } });
        sendJson(res, 200, { ok: true, id, messageAr: `✅ حُفظ المصدر «${label}»${kind === 'unsloth' ? '، ومفتاحه مشفّر في الخزنة' : ''}. يظهر في قائمة النماذج بالمحادثة.` });
      },
    },
    {
      method: 'POST',
      path: '/api/assistant/sources/delete',
      requiresSession: true,
      commanderOnly: true,
      handler: ({ res, body, session }) => {
        assertSettingsAuth(session);
        const id = readString(body, 'id', 40).trim();
        const raw = readRawSettings() as { aiConfig?: Record<string, unknown> };
        const list = (Array.isArray(raw.aiConfig?.modelSources) ? raw.aiConfig!.modelSources : []) as ModelSourceConfig[];
        const found = list.find((x) => x && x.id === id);
        if (!found) throw new HttpError(404, 'المصدر غير موجود.');
        if (found.keySecretId) deleteVaultSecret(session!.vault, found.keySecretId);
        updateSystemSettings({ aiConfig: { ...(raw.aiConfig ?? {}), modelSources: list.filter((x) => x && x.id !== id) } });
        sendJson(res, 200, { ok: true, messageAr: `🗑️ حُذف المصدر «${found.label}»${found.keySecretId ? ' ومفتاحه من الخزنة' : ''}.` });
      },
    },
  ];
}
