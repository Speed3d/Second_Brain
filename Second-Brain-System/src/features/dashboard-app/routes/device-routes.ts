/**
 * ============================================================================
 * الملف: src/features/dashboard-app/routes/device-routes.ts
 * القسم: Dashboard App -> Routes (مركز الأجهزة، الإصدار 5.0.0 — docs/12 المرحلة 5)
 * Hint بالعربي: للقائد وحده (requiresSession و commanderOnly)، فالمقاييس والمشاريع بيانات شخصية:
 *               - GET  /api/devices          البطاقات وجدول «المشاريع × الأجهزة» (هذا الجهاز حياً، والبقية من Drive).
 *               - POST /api/devices/measure  «📏 قِس الآن»: قياس فوري لهذا الجهاز، وتُكتب حالته المختومة.
 *               - 5.1.0: POST /api/devices/enroll   «✅ اعتمد هذا الجهاز» (بكلمة المرور الرئيسية: assertSettingsAuth).
 *                        POST /api/devices/revoke   { trustId } «🚫 ألغِ اعتماده» (بكلمة المرور الرئيسية).
 *                        POST /api/devices/command  { to, type } أمر موقّع آمن (measure أو sync) إلى جهاز معتمد.
 * ============================================================================
 */

import { measureNow } from '../../devices/device-metrics.ts';
import { COMMAND_LABELS_AR, COMMAND_TYPES, type CommandType } from '../../devices/device-commands.ts';
import { enrollThisDevice, revokeDevice, sendCommandTo } from '../../devices/device-service.ts';
import { buildSyncContext } from '../../sync/sync-context.ts';
import { getDeviceCenter, refreshDeviceStatusNow, syncTick } from '../../sync/sync-service.ts';
import { HttpError, readString, sendJson, type RouteDefinition } from '../http-utils.ts';
import { assertSettingsAuth } from './state-routes.ts';

function requireSyncCtx() {
  const ctx = buildSyncContext();
  if (!ctx) throw new HttpError(400, 'المزامنة غير جاهزة على هذا الجهاز: الاعتماد والأوامر تمر عبر مجلد المزامنة على Drive.');
  return ctx;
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
 * Hint بالعربي: دالة إرجاع مسارات مركز الأجهزة.
 */
export function getDeviceRoutes(): RouteDefinition[] {
  const commander = { requiresSession: true, commanderOnly: true } as const;
  return [
    {
      method: 'GET',
      path: '/api/devices',
      ...commander,
      handler: ({ res, session }) => {
        if (!session) throw new HttpError(401, 'افتح الخزنة أولاً.');
        sendJson(res, 200, getDeviceCenter(session.vault));
      },
    },
    {
      method: 'POST',
      path: '/api/devices/measure',
      ...commander,
      handler: async ({ res, session }) => {
        if (!session) throw new HttpError(401, 'افتح الخزنة أولاً.');
        await measureNow();
        refreshDeviceStatusNow(session.vault);
        sendJson(res, 200, { ok: true, messageAr: '📏 قيس هذا الجهاز الآن، وكُتبت حالته المشفّرة للأجهزة الأخرى.', ...getDeviceCenter(session.vault) });
      },
    },
    {
      method: 'POST',
      path: '/api/devices/enroll',
      ...commander,
      handler: ({ res, session }) => {
        assertSettingsAuth(session);
        const ctx = requireSyncCtx();
        const r = run(() => enrollThisDevice(ctx, session!.vault));
        syncTick(session!.vault); // يصل السجل إلى الأجهزة الأخرى
        sendJson(res, 200, {
          ok: true,
          messageAr: r.created ? `✅ اعتُمد «${r.record.deviceName}» (بصمة المفتاح ${r.record.keyFingerprint}). يصل إلى أجهزتك مع المزامنة التالية.` : '✅ هذا الجهاز معتمد من قبل.',
          ...getDeviceCenter(session!.vault),
        });
      },
    },
    {
      method: 'POST',
      path: '/api/devices/revoke',
      ...commander,
      handler: ({ res, session, body }) => {
        assertSettingsAuth(session);
        const ctx = requireSyncCtx();
        const rec = run(() => revokeDevice(ctx, readString(body, 'trustId', 120)));
        syncTick(session!.vault);
        sendJson(res, 200, { ok: true, messageAr: `🚫 أُلغي اعتماد «${rec.deviceName}»: لا تُقبل أوامره ولا قناة جسره بعد الآن.`, ...getDeviceCenter(session!.vault) });
      },
    },
    {
      method: 'POST',
      path: '/api/devices/command',
      ...commander,
      handler: ({ res, session, body }) => {
        const ctx = requireSyncCtx();
        const type = readString(body, 'type', 20) as CommandType;
        // 5.8.0: «task-run» لا يُرسَل من هنا: من غرفة المشروع وحدها (بكلمة المرور ومعرّف المهمة)
        if (!COMMAND_TYPES.includes(type) || type === 'task-run') throw new HttpError(400, 'أمر غير معروف.');
        const cmd = run(() => sendCommandTo(ctx, session!.vault, readString(body, 'to', 80), type));
        sendJson(res, 200, { ok: true, id: cmd.id, messageAr: `📨 أُرسل «${COMMAND_LABELS_AR[type]}» موقّعاً. يصل عبر Drive خلال دقيقة أو أكثر، وصلاحيته 5 دقائق، ونتيجته في صفحة الجهاز.` });
      },
    },
  ];
}
