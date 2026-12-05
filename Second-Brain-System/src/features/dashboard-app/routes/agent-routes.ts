/**
 * ============================================================================
 * الملف: src/features/dashboard-app/routes/agent-routes.ts
 * القسم: Dashboard App -> Routes (الوكلاء والتحليل الشامل، الإصدار 4.8.0 — docs/12 القسم 4.3)
 * Hint بالعربي: كلها للقائد فقط (requiresSession و commanderOnly)، فجلسة العائلة لا تصل إليها أبداً.
 *               - GET  /api/agents/state        الأدوار السبعة (طريقتها وأدوات قراءتها) والتحليلات المحفوظة (بلا نصها) والحدود.
 *               - GET  /api/agents/view?id=     تحليل كامل.
 *               - POST /api/agents/analyze      { roles: [programmer|business-analyst|researcher] } «🧠 تحليل شامل لمشاريعي».
 *               - POST /api/agents/delete       { id }
 *               المزوّد هو مزوّد صفحة التقارير لهذا الجهاز (reports.aiProvider). وإن لم يُهيّأ: القواعد وحدها.
 * ============================================================================
 */

import { deriveKnowledgeKey } from '../../knowledge/knowledge-store.ts';
import { automationKey } from '../../automation/alerts-service.ts';
import { providerChat, resolveExtractionProviders } from '../../knowledge/extraction-service.ts';
import { getReportsAiProvider } from '../../reports/report-writer.ts';
import { readTasks } from '../../tasks/task-store.ts';
import { syncTick } from '../../sync/sync-service.ts';
import { ROLE_DEFS, READ_TOOLS } from '../../agents/agent-roles.ts';
import { ANALYSIS_TIMEOUT_MS, AgentLimitError, MAX_AI_CALLS, MAX_OPTIONAL_ROLES, validateOptionalRoles } from '../../agents/agent-orchestrator.ts';
import { analyzeAndSave, collectAgentInputs, deleteAnalysis, listAnalyses } from '../../agents/analysis-service.ts';
import { ANALYSIS_ID } from '../../agents/agent-types.ts';
import { HttpError, sendJson, type RouteContext, type RouteDefinition } from '../http-utils.ts';
import { PROVIDER_LABELS_AR } from './knowledge-routes.ts';
import { isActiveVaultSession } from '../session-manager.ts';

function keys(session: RouteContext['session']): { tk: Buffer; kk: Buffer } {
  const tk = automationKey(session?.vault);
  if (!tk || !session?.vault.dataKey) throw new HttpError(403, 'الوكلاء للقائد وحده.');
  return { tk, kk: deriveKnowledgeKey(session.vault.dataKey) };
}

/** هل يعمل تحليل الآن (واحد في الوقت نفسه، فلا تتضاعف استدعاءات الذكاء) */
let running = false;

/**
 * Hint بالعربي: دالة إرجاع مسارات الوكلاء.
 */
export function getAgentRoutes(): RouteDefinition[] {
  const commander = { requiresSession: true, commanderOnly: true } as const;
  return [
    {
      method: 'GET',
      path: '/api/agents/state',
      ...commander,
      handler: ({ res, session }) => {
        const { tk } = keys(session);
        sendJson(res, 200, {
          roles: ROLE_DEFS.map((r) => ({ ...r, toolsAr: r.tools.map((t) => READ_TOOLS[t]) })),
          analyses: listAnalyses(tk).slice(0, 40).map(({ factsAr: _f, textAr: _t, roles, ...meta }) => ({ ...meta, roles: roles.map((r) => ({ roleId: r.roleId, status: r.status, ms: r.ms })) })),
          limits: { aiCalls: MAX_AI_CALLS, optionalRoles: MAX_OPTIONAL_ROLES, seconds: ANALYSIS_TIMEOUT_MS / 1000 },
          running,
        });
      },
    },
    {
      method: 'GET',
      path: '/api/agents/view',
      ...commander,
      handler: ({ res, query, session }) => {
        const id = query.get('id') ?? '';
        if (!ANALYSIS_ID.test(id)) throw new HttpError(400, 'معرّف التحليل غير صالح.');
        const a = readTasks(keys(session).tk).analyses.get(id);
        if (!a) throw new HttpError(404, 'التحليل غير موجود.');
        sendJson(res, 200, { analysis: a });
      },
    },
    {
      method: 'POST',
      path: '/api/agents/delete',
      ...commander,
      handler: ({ res, body, session }) => {
        let removed = false;
        try {
          removed = deleteAnalysis(keys(session).tk, String(body.id ?? ''));
        } catch (err) {
          throw new HttpError(400, err instanceof Error ? err.message : String(err));
        }
        if (!removed) throw new HttpError(404, 'التحليل غير موجود.');
        sendJson(res, 200, { ok: true, messageAr: '🗑️ حُذف التحليل.' });
      },
    },
    {
      method: 'POST',
      path: '/api/agents/analyze',
      ...commander,
      handler: async ({ res, body, session }) => {
        const { tk, kk } = keys(session);
        let optional;
        try {
          optional = validateOptionalRoles(body.roles);
        } catch (err) {
          throw new HttpError(400, err instanceof AgentLimitError ? err.message : 'الأدوار غير صالحة.');
        }
        if (running) throw new HttpError(409, 'يعمل تحليل الآن. انتظر انتهاءه.');
        const choice = getReportsAiProvider();
        const providers = resolveExtractionProviders(choice, session!.vault).filter((p) => p.isConfigured());
        let chat = null;
        if (providers.length) {
          const base = providerChat(providers);
          chat = async (s: string, u: string, sig: AbortSignal) => {
            const out = await base(s, u, sig);
            return { ...out, providerUsed: PROVIDER_LABELS_AR[out.providerUsed] ?? out.providerUsed };
          };
        }
        const controller = new AbortController();
        res.on('close', () => {
          if (!res.writableFinished) controller.abort();
        });
        running = true;
        try {
          const inputs = collectAgentInputs(tk, kk, session!.vault);
          const a = await analyzeAndSave(tk, inputs, { optional, chat, signal: controller.signal });
          if (!isActiveVaultSession(session)) throw new HttpError(401, 'قُفلت الخزنة أثناء التحليل.');
          syncTick(session!.vault);
          const main = a.roles.find((r) => r.roleId === 'main');
          const secs = Math.max(1, Math.round(a.totalMs / 1000));
          sendJson(res, 200, {
            ok: true,
            analysis: a,
            messageAr:
              a.writtenBy === 'ai'
                ? `🧠 جاهز في ${secs} ثانية: ${a.aiCalls} استدعاء ذكاء (${a.providerUsed}).`
                : `🧠 جاهز في ${secs} ثانية. ${main?.noteAr || 'التحليل بالقواعد وحدها.'}`,
          });
        } finally {
          running = false;
        }
      },
    },
  ];
}
