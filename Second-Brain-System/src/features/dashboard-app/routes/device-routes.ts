/**
 * ============================================================================
 * الملف: src/features/dashboard-app/routes/device-routes.ts
 * القسم: Dashboard App -> Routes (مركز الأجهزة، الإصدار 5.0.0 — docs/12 المرحلة 5)
 * Hint بالعربي: للقائد وحده (requiresSession و commanderOnly)، فالمقاييس والمشاريع بيانات شخصية:
 *               - GET  /api/devices          البطاقات وجدول «المشاريع × الأجهزة» (هذا الجهاز حياً، والبقية من Drive).
 *               - POST /api/devices/measure  «📏 قِس الآن»: قياس فوري لهذا الجهاز، وتُكتب حالته المختومة.
 * ============================================================================
 */

import { measureNow } from '../../devices/device-metrics.ts';
import { getDeviceCenter, refreshDeviceStatusNow } from '../../sync/sync-service.ts';
import { HttpError, sendJson, type RouteDefinition } from '../http-utils.ts';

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
  ];
}
