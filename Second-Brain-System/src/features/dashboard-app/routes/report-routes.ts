/**
 * ============================================================================
 * الملف: src/features/dashboard-app/routes/report-routes.ts
 * القسم: Dashboard App -> Routes (التقارير، الإصدار 4.7.0 — docs/12 القسم 4.2)
 * Hint بالعربي: كلها للقائد فقط (requiresSession و commanderOnly).
 *               - GET  /api/reports/state          التقارير المحفوظة (بلا نصها) وتفضيلات الجدولة.
 *               - GET  /api/reports/view?id=        تقرير كامل بأقسامه ونصه.
 *               - POST /api/reports/generate        { kind, day? } الآن (الفترة التي تحوي اليوم، أو day).
 *               - POST /api/reports/delete          { id }
 *               - POST /api/reports/prefs           { schedule: { daily, weekly, monthly }, obsidian }
 *               - 4.7.1: POST /api/reports/ai-write  { id } «✨ صغه بالذكاء» بحارس الأرقام (ثم القالب إن فشل مرتين).
 *                        POST /api/reports/revert    { id } العودة إلى القالب الثابت.
 *                        POST /api/reports/ai-provider { choice } مزوّد الصياغة لهذا الجهاز.
 * ============================================================================
 */

import { deriveKnowledgeKey } from '../../knowledge/knowledge-store.ts';
import { automationKey } from '../../automation/alerts-service.ts';
import { deleteReport, generateReport, listReports, readReportPrefs, saveReportPrefs } from '../../reports/report-service.ts';
import { REPORT_ID, REPORT_KINDS, REPORT_KIND_LABELS_AR, type ReportKind } from '../../reports/report-types.ts';
import { isDay, localDay } from '../../tasks/task-types.ts';
import { readTasks } from '../../tasks/task-store.ts';
import { syncTick } from '../../sync/sync-service.ts';
import { HttpError, sendJson, type RouteContext, type RouteDefinition } from '../http-utils.ts';
import { ReportWriterError, getReportsAiProvider, revertToTemplate, setReportsAiProvider, writeReportWithAi } from '../../reports/report-writer.ts';
import { providerChat, resolveExtractionProviders } from '../../knowledge/extraction-service.ts';
import { PROVIDER_LABELS_AR } from './knowledge-routes.ts';
import { providerOptions } from './inbox-routes.ts';
import { isActiveVaultSession } from '../session-manager.ts';

const AI_TIMEOUT_MS = 240_000;

function keys(session: RouteContext['session']): { tk: Buffer; kk: Buffer } {
  const tk = automationKey(session?.vault);
  if (!tk || !session?.vault.dataKey) throw new HttpError(403, 'التقارير للقائد وحده.');
  return { tk, kk: deriveKnowledgeKey(session.vault.dataKey) };
}

function run<T>(fn: () => T): T {
  try {
    return fn();
  } catch (err) {
    if (err instanceof HttpError) throw err;
    throw new HttpError(400, err instanceof Error ? err.message : String(err));
  }
}

/**
 * Hint بالعربي: دالة إرجاع مسارات التقارير.
 */
export function getReportRoutes(): RouteDefinition[] {
  const commander = { requiresSession: true, commanderOnly: true } as const;
  return [
    {
      method: 'GET',
      path: '/api/reports/state',
      ...commander,
      handler: ({ res, session }) => {
        const { tk } = keys(session);
        sendJson(res, 200, {
          reports: listReports(tk).slice(0, 60).map(({ sections: _s, textAr: _t, ...meta }) => meta),
          prefs: readReportPrefs(tk),
          ai: providerOptions(session, getReportsAiProvider()),
          kinds: REPORT_KINDS.map((k) => ({ id: k, labelAr: REPORT_KIND_LABELS_AR[k] })),
        });
      },
    },
    {
      method: 'GET',
      path: '/api/reports/view',
      ...commander,
      handler: ({ res, query, session }) => {
        const id = query.get('id') ?? '';
        if (!REPORT_ID.test(id)) throw new HttpError(400, 'معرّف التقرير غير صالح.');
        const r = readTasks(keys(session).tk).reports.get(id);
        if (!r) throw new HttpError(404, 'التقرير غير موجود.');
        sendJson(res, 200, { report: r });
      },
    },
    {
      method: 'POST',
      path: '/api/reports/generate',
      ...commander,
      handler: ({ res, body, session }) => {
        const { tk, kk } = keys(session);
        if (!(REPORT_KINDS as readonly unknown[]).includes(body.kind)) throw new HttpError(400, 'نوع التقرير: daily أو weekly أو monthly.');
        const day = body.day === undefined || body.day === null || body.day === '' ? localDay() : body.day;
        if (!isDay(day)) throw new HttpError(400, 'اليوم غير صالح (YYYY-MM-DD).');
        const r = run(() => generateReport(tk, body.kind as ReportKind, day as string, { kk }));
        syncTick(session!.vault);
        sendJson(res, 200, { ok: true, report: r, messageAr: `📊 جاهز: ${r.labelAr}.` });
      },
    },
    {
      method: 'POST',
      path: '/api/reports/delete',
      ...commander,
      handler: ({ res, body, session }) => {
        const removed = run(() => deleteReport(keys(session).tk, String(body.id ?? '')));
        if (!removed) throw new HttpError(404, 'التقرير غير موجود.');
        sendJson(res, 200, { ok: true, messageAr: '🗑️ حُذف التقرير (ونسخته في Obsidian إن وُجدت).' });
      },
    },
    {
      method: 'POST',
      path: '/api/reports/prefs',
      ...commander,
      handler: ({ res, body, session }) => {
        const p = run(() => saveReportPrefs(keys(session).tk, { schedule: body.schedule, obsidian: body.obsidian }));
        syncTick(session!.vault);
        const on = REPORT_KINDS.filter((k) => p.schedule[k]).map((k) => REPORT_KIND_LABELS_AR[k]);
        sendJson(res, 200, { ok: true, prefs: p, messageAr: on.length ? `📅 الجدولة: ${on.join('، ')}${p.obsidian ? '، ونسخة في Obsidian' : ''}.` : '📅 لا تقارير مجدولة (عند الطلب فقط).' });
      },
    },
    {
      method: 'POST',
      path: '/api/reports/ai-provider',
      ...commander,
      handler: ({ res, body }) => {
        const choice = run(() => setReportsAiProvider(body.choice));
        sendJson(res, 200, { ok: true, choice, messageAr: `✨ مزوّد صياغة التقارير: ${choice === 'auto' ? 'حسب ترتيب المساعد' : PROVIDER_LABELS_AR[choice]}.` });
      },
    },
    {
      method: 'POST',
      path: '/api/reports/revert',
      ...commander,
      handler: ({ res, body, session }) => {
        const r = run(() => revertToTemplate(keys(session).tk, String(body.id ?? '')));
        sendJson(res, 200, { ok: true, report: r, messageAr: '↩️ عاد التقرير إلى القالب الثابت.' });
      },
    },
    {
      method: 'POST',
      path: '/api/reports/ai-write',
      ...commander,
      handler: async ({ res, body, session }) => {
        const { tk } = keys(session);
        const choice = getReportsAiProvider();
        const providers = resolveExtractionProviders(choice, session!.vault).filter((p) => p.isConfigured());
        if (!providers.length) {
          throw new HttpError(400, choice === 'auto' ? 'لا يوجد مزوّد مهيّأ في ترتيب المساعد. اختر مزوّداً من القائمة بجانب الزر.' : `المزوّد «${PROVIDER_LABELS_AR[choice]}» غير مهيّأ على هذا الجهاز. اختر غيره.`);
        }
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), AI_TIMEOUT_MS);
        res.on('close', () => {
          if (!res.writableFinished) controller.abort();
        });
        const base = providerChat(providers);
        const chat: typeof base = async (s, u, sig) => {
          const out = await base(s, u, sig);
          return { ...out, providerUsed: PROVIDER_LABELS_AR[out.providerUsed] ?? out.providerUsed };
        };
        try {
          const r = await writeReportWithAi(tk, String(body.id ?? ''), chat, { signal: controller.signal });
          if (!isActiveVaultSession(session)) throw new HttpError(401, 'قُفلت الخزنة أثناء الصياغة.');
          syncTick(session!.vault);
          sendJson(res, 200, {
            ok: true,
            report: r.report,
            usedAi: r.usedAi,
            rejected: r.rejected,
            messageAr: r.usedAi
              ? `✨ صاغه ${r.providerUsed}${r.attempts > 1 ? ' (في المحاولة الثانية)' : ''}، وكل رقم فيه متحقق منه.`
              : `🛡️ رفض حارس الأرقام صياغة ${r.providerUsed ?? 'المزوّد'} مرتين${r.rejected.length ? ` (أرقام ليست في بياناتك: ${r.rejected.slice(0, 8).join('، ')})` : ''}، فبقي القالب الثابت.`,
          });
        } catch (err) {
          if (err instanceof HttpError) throw err;
          if (controller.signal.aborted) throw new HttpError(504, 'انتهت مهلة المزوّد. جرّب مزوّداً آخر.');
          throw new HttpError(err instanceof ReportWriterError ? 400 : 502, err instanceof Error ? err.message : String(err));
        } finally {
          clearTimeout(timer);
        }
      },
    },
  ];
}
