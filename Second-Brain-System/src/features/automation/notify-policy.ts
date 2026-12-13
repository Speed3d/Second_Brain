/**
 * ============================================================================
 * الملف: src/features/automation/notify-policy.ts
 * القسم: Features -> Automation (سياسة إشعارات النظام، الإصدار 4.6.1 — قرار القائد 2026-12-06)
 * Hint بالعربي: متى يصل إشعار إلى Windows أو الماك:
 *               - للقواعد المهمة وحدها (ملف حساس، وفشل المزامنة أو تعارضها، وتأخر النسخة، ومشكلة جهاز)، وليس بمستوى «مراقبة».
 *               - على الجهاز الذي وقع فيه الحدث وحده: يُستدعى عند إطلاق الحدث محلياً، لا عند وصول تنبيه بالمزامنة.
 *               - مرة لكل قاعدة كل 6 ساعات (الحالة في data/automation-notify.json على هذا الجهاز، لا تُزامَن).
 *               - لا شيء في ساعات الهدوء (الافتراضي 11 ليلاً – 7 صباحاً، من الإعدادات)، ولا شيء إن أُطفئت.
 *               - نص عام بلا أسرار: لا أسماء ملفات ولا مشاريع ولا أسباب تقنية؛ التفاصيل داخل البرنامج.
 *               يعمل والخزنة مقفلة أيضاً (مستوى القاعدة من آخر ضبط معروف في الذاكرة، وإلا الافتراضي).
 * ============================================================================
 */

import * as path from 'node:path';
import { loadSystemConfig } from '../../core/config-manager.ts';
import { readJsonFileSafe, writeFileAtomic } from '../../shared/file-helpers.ts';
import { AR_COUNT, countAr } from '../../shared/arabic-count.ts';
import type { AutomationPrefs } from './alert-types.ts';
import type { AutomationEvent } from './event-bus.ts';
import { levelOf, ruleFor } from './rules-engine.ts';
import { sendOsNotification } from './os-notify.ts';

export const NOTIFY_THROTTLE_HOURS = 6;

let prefsCache: AutomationPrefs | null = null;

/** آخر ضبط معروف للقواعد (يُحدَّث كلما فُتحت الخزنة أو غُيّر ضبط) */
export function setNotifyPrefsCache(p: AutomationPrefs | null): void {
  prefsCache = p;
}

/** نص الإشعار العام لكل حدث مهم، أو null لما لا يُشعَر به */
export function osTextFor(event: AutomationEvent): { title: string; body: string } | null {
  switch (event.type) {
    case 'secret.found':
      return { title: 'Second Brain: ملف حساس', body: 'ظهر ملف حساس في أحد مشاريعك. التفاصيل داخل البرنامج.' };
    case 'sync.failed':
      return { title: 'Second Brain: فشلت المزامنة', body: 'افتح البرنامج لمعرفة السبب.' };
    case 'sync.conflict':
      return { title: 'Second Brain: تعارض في المزامنة', body: 'تعارض ينتظر قرارك داخل البرنامج.' };
    case 'backup.overdue':
      return { title: 'Second Brain: النسخة الاحتياطية متأخرة', body: event.ageDays === null ? 'لا توجد نسخة احتياطية بعد.' : `مرّ ${countAr(event.ageDays, AR_COUNT.day)} على آخر نسخة احتياطية.` };
    case 'device.problem':
      return { title: 'Second Brain: مشكلة في جهاز', body: 'التفاصيل داخل البرنامج.' };
    case 'workflow.waiting':
      return { title: 'Second Brain: مهمة تنتظر اعتمادك', body: 'افتح غرفة المشروع.' };
    case 'workflow.done':
      return { title: 'Second Brain: اكتملت مهمة', body: 'افتح غرفة المشروع.' };
    case 'workflow.stopped':
      return { title: 'Second Brain: توقفت مهمة', body: 'السبب داخل البرنامج.' };
    default:
      return null;
  }
}

/** هل الساعة داخل ساعات الهدوء؟ (البداية والنهاية متساويتان = لا هدوء، وتلتف بعد منتصف الليل) */
export function isQuietHour(hour: number, start: number, end: number): boolean {
  if (start === end) return false;
  return start < end ? hour >= start && hour < end : hour >= start || hour < end;
}

function stateFile(): string {
  return path.join(loadSystemConfig().paths.rootDir, 'Second-Brain-System', 'data', 'automation-notify.json');
}

/**
 * Hint بالعربي: قرار الإشعار لحدث (ويُرسَل إن كان «sent»). يُرجع السبب للاختبار والسجل.
 */
export function maybeNotify(event: AutomationEvent, now: Date = new Date(), send: typeof sendOsNotification = sendOsNotification): 'sent' | 'not-important' | 'watch' | 'disabled' | 'quiet' | 'throttled' | 'no-text' {
  const rule = ruleFor(event.type);
  if (!rule || !rule.important) return 'not-important';
  const text = osTextFor(event);
  if (!text) return 'no-text';
  if (levelOf(rule, prefsCache) === 'watch') return 'watch';
  const cfg = loadSystemConfig().notifications ?? { enabled: true, quietStart: 23, quietEnd: 7 };
  if (!cfg.enabled) return 'disabled';
  if (isQuietHour(now.getHours(), cfg.quietStart, cfg.quietEnd)) return 'quiet';
  const file = stateFile();
  const state = readJsonFileSafe<{ lastSent?: Record<string, string> }>(file, {});
  // 5.6.0: مدير العمل: لكل مرحلة من كل مهمة إشعارها (الخطة ثم الاعتماد النهائي لا يُكتم أحدهما بالآخر)
  const key = 'taskId' in event ? `${rule.id}:${event.taskId}:${event.stage}` : rule.id;
  const last = state.lastSent?.[key];
  if (last && now.getTime() - Date.parse(last) < NOTIFY_THROTTLE_HOURS * 3600 * 1000) return 'throttled';
  writeFileAtomic(file, JSON.stringify({ lastSent: { ...(state.lastSent ?? {}), [key]: now.toISOString() } }, null, 2));
  void send(text.title, text.body);
  return 'sent';
}
