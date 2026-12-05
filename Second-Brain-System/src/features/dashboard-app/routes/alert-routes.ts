/**
 * ============================================================================
 * الملف: src/features/dashboard-app/routes/alert-routes.ts
 * القسم: Dashboard App -> Routes (مركز التنبيهات وقواعد الأتمتة، الإصدار 4.6.0 — docs/12 القسم 4.1)
 * Hint بالعربي: كلها للقائد فقط (requiresSession و commanderOnly).
 *               - GET  /api/alerts/state      التنبيهات بالأحدث (حتى 150) وعدد غير المقروء.
 *               - GET  /api/alerts/count      عدد غير المقروء والمهم منه (للجرس و«بانتظار قرارك»).
 *               - POST /api/alerts/read       { id | 'all' }، و /api/alerts/dismiss { id }.
 *               - POST /api/alerts/act        { id } إجراء «تنفيذ بموافقة» بضغطة القائد: نسخة احتياطية أو مهمة.
 *               - GET  /api/automation/rules  القواعد السبع بمستوياتها، و POST { ruleId, level }.
 *               - 4.6.1: POST /api/notifications/test  إشعار تجريبي ثابت الآن (بلا ساعات هدوء ولا حدّ تكرار).
 * ============================================================================
 */

import { createEncryptedSystemBackup } from '../../family-emergency/backup-service.ts';
import { RULE_LEVEL_LABELS_AR } from '../../automation/alert-types.ts';
import { automationKey, readPrefs, saveRuleLevel, setAlertStatus, unreadCount } from '../../automation/alerts-service.ts';
import { LOCKED_ACTION_KINDS, RULES, levelOf } from '../../automation/rules-engine.ts';
import { readTasks } from '../../tasks/task-store.ts';
import { saveTask } from '../../tasks/task-service.ts';
import { HttpError, sendJson, type RouteContext, type RouteDefinition } from '../http-utils.ts';
import { syncTick } from '../../sync/sync-service.ts';
import { sendOsNotification } from '../../automation/os-notify.ts';

function tkOf(session: RouteContext['session']): Buffer {
  const tk = automationKey(session?.vault);
  if (!tk) throw new HttpError(403, 'التنبيهات للقائد وحده.');
  return tk;
}

function run<T>(fn: () => T): T {
  try {
    return fn();
  } catch (err) {
    if (err instanceof HttpError) throw err;
    throw new HttpError(400, err instanceof Error ? err.message : String(err));
  }
}

function alertId(v: unknown): string {
  if (typeof v !== 'string' || !/^AL-[a-f0-9]{12}$/.test(v)) throw new HttpError(400, 'معرّف التنبيه غير صالح.');
  return v;
}

/**
 * Hint بالعربي: دالة إرجاع مسارات التنبيهات والقواعد.
 */
export function getAlertRoutes(): RouteDefinition[] {
  const commander = { requiresSession: true, commanderOnly: true } as const;
  return [
    {
      method: 'GET',
      path: '/api/alerts/state',
      ...commander,
      handler: ({ res, session }) => {
        const tk = tkOf(session);
        const all = [...readTasks(tk).alerts.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
        sendJson(res, 200, { alerts: all.slice(0, 150), total: all.length, ...unreadCount(tk) });
      },
    },
    {
      method: 'GET',
      path: '/api/alerts/count',
      ...commander,
      handler: ({ res, session }) => {
        sendJson(res, 200, unreadCount(tkOf(session)));
      },
    },
    {
      method: 'POST',
      path: '/api/alerts/read',
      ...commander,
      handler: ({ res, body, session }) => {
        const n = run(() => setAlertStatus(tkOf(session), body.id === 'all' ? 'all' : alertId(body.id), 'read'));
        sendJson(res, 200, { ok: true, count: n });
      },
    },
    {
      method: 'POST',
      path: '/api/alerts/dismiss',
      ...commander,
      handler: ({ res, body, session }) => {
        run(() => setAlertStatus(tkOf(session), alertId(body.id), 'dismissed'));
        sendJson(res, 200, { ok: true, messageAr: '🗃️ أُخفي التنبيه.' });
      },
    },
    {
      method: 'POST',
      path: '/api/alerts/act',
      ...commander,
      handler: ({ res, body, session }) => {
        const tk = tkOf(session);
        const alert = readTasks(tk).alerts.get(alertId(body.id));
        if (!alert) throw new HttpError(404, 'التنبيه غير موجود.');
        if (alert.status === 'done') throw new HttpError(400, 'نُفّذ هذا الإجراء من قبل.');
        if (alert.level !== 'approve' || !alert.action) throw new HttpError(400, 'لا إجراء لهذا التنبيه (مستواه ليس «تنفيذ بموافقة»).');
        // القائمة المقفلة لا تُنفَّذ من التنبيهات أبداً، ولو وصلت في سجل معدّل يدوياً
        if (LOCKED_ACTION_KINDS.includes(alert.action.kind)) throw new HttpError(403, 'هذا الإجراء من القائمة المقفلة: يُنفَّذ من مكانه بموافقة صريحة.');
        let messageAr: string;
        if (alert.action.kind === 'create-backup') {
          const r = run(() => createEncryptedSystemBackup(session!.vault));
          messageAr = `💾 أُنشئت نسخة احتياطية مشفّرة: ${r.backupFilePath.split(/[\\/]/).pop()}.`;
        } else {
          const t = run(() => saveTask(tk, { title: alert.action!.title ?? alert.titleAr, projectId: alert.action!.projectId }));
          messageAr = `📝 أُضيفت المهمة «${t.title}».`;
        }
        setAlertStatus(tk, alert.id, 'done');
        sendJson(res, 200, { ok: true, messageAr });
      },
    },
    {
      method: 'GET',
      path: '/api/automation/rules',
      ...commander,
      handler: ({ res, session }) => {
        const prefs = readPrefs(tkOf(session));
        sendJson(res, 200, {
          rules: RULES.map((r) => ({
            id: r.id,
            titleAr: r.titleAr,
            actionAr: r.actionAr,
            level: levelOf(r, prefs),
            levels: r.levels.map((l) => ({ id: l, labelAr: RULE_LEVEL_LABELS_AR[l] })),
            important: r.important,
            noteAr: r.noteAr ?? null,
          })),
          lockedAr: 'الحذف والنشر وتعديل الأجهزة لا تُنفَّذ من القواعد أبداً: موافقتك الصريحة في مكانها، ولا يغيّر ذلك أي ضبط.',
        });
      },
    },
    {
      method: 'POST',
      path: '/api/automation/rules',
      ...commander,
      handler: ({ res, body, session }) => {
        const prefs = run(() => saveRuleLevel(tkOf(session), body.ruleId, body.level));
        syncTick(session!.vault); // الضبط يصل إلى الجهاز الآخر
        const rule = RULES.find((r) => r.id === body.ruleId)!;
        sendJson(res, 200, { ok: true, level: prefs.rules[rule.id], messageAr: `⚙️ «${rule.titleAr}»: ${RULE_LEVEL_LABELS_AR[prefs.rules[rule.id]]}.` });
      },
    },
    {
      method: 'POST',
      path: '/api/notifications/test',
      ...commander,
      handler: async ({ res }) => {
        const r = await sendOsNotification('Second Brain: إشعار تجريبي', 'هكذا تصلك التنبيهات المهمة على هذا الجهاز.');
        sendJson(res, 200, { ok: r.ok, platform: process.platform, messageAr: r.ok ? '🔔 أُرسل إشعار تجريبي: انظر زاوية الشاشة.' : `❌ ${r.errorAr ?? 'تعذر الإشعار.'}` });
      },
    },
  ];
}
