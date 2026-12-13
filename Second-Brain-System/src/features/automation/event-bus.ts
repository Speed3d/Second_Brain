/**
 * ============================================================================
 * الملف: src/features/automation/event-bus.ts
 * القسم: Features -> Automation (ناقل الأحداث، الإصدار 4.6.0 — docs/12 القسم 4.1)
 * Hint بالعربي: المصادر (المراقب، والمزامنة، وفحص النسخ، والمشاريع، والمهام) تُطلق أحداثاً هنا، وخدمة الأتمتة
 *               تحوّلها إلى تنبيهات حسب قواعدها. الحدث لا يحمل أسراراً (أسماء ملفات حساسة تُعدّ ولا تُذكر).
 *               - الإطلاق لا يرمي أبداً ولا ينتظر: المصدر لا يتعطّل بسبب الأتمتة.
 *               - إن لم تكن الخزنة مفتوحة للقائد تُحفظ الأحداث في الذاكرة (حتى 200) وتُعالَج عند فتحها.
 * ============================================================================
 */

export type AutomationEvent =
  | { type: 'project.changed'; projectId: string; projectName: string; changes: string[] }
  | { type: 'secret.found'; projectId: string; projectName: string; newFiles: number; trackedByGit: number }
  | { type: 'sync.failed'; reasonAr: string }
  | { type: 'sync.conflict'; count: number }
  | { type: 'backup.overdue'; ageDays: number | null }
  | { type: 'drill.overdue'; ageDays: number | null }
  | { type: 'project.completed'; projectId: string; projectName: string }
  | { type: 'task.completed'; taskId: string; title: string; projectId: string | null; projectName: string }
  | { type: 'device.problem'; deviceName: string; problemAr: string }
  // 5.6.0: مدير العمل (القرار 12): تنتظرك مهمة، أو اكتملت، أو توقفت. stage يميّز المرحلة لتكرار الإشعار
  | { type: 'workflow.waiting' | 'workflow.done' | 'workflow.stopped'; taskId: string; title: string; projectId: string; projectName: string; noteAr: string; stage: string };

export type AutomationEventType = AutomationEvent['type'];

export const EVENT_TYPES: readonly AutomationEventType[] = [
  'project.changed',
  'secret.found',
  'sync.failed',
  'sync.conflict',
  'backup.overdue',
  'drill.overdue',
  'project.completed',
  'task.completed',
  'device.problem',
  'workflow.waiting',
  'workflow.done',
  'workflow.stopped',
];

const MAX_PENDING = 200;
const pending: Array<{ event: AutomationEvent; at: string }> = [];
let handler: ((event: AutomationEvent, at: string) => boolean) | null = null;
/** 4.6.1: مُشعِر النظام: يُستدعى عند الإطلاق نفسه (على جهاز الحدث، والخزنة مقفلة أيضاً) */
let notifier: ((event: AutomationEvent, now: Date) => void) | null = null;

export function setAutomationNotifier(fn: ((event: AutomationEvent, now: Date) => void) | null): void {
  notifier = fn;
}

/**
 * Hint بالعربي: تسجيل معالج الأحداث (خدمة الأتمتة). المعالج يُرجع false إن لم يستطع المعالجة الآن (الخزنة مقفلة)،
 *               فيبقى الحدث في الانتظار.
 */
export function setAutomationHandler(fn: ((event: AutomationEvent, at: string) => boolean) | null): void {
  handler = fn;
}

/** إطلاق حدث. لا يرمي أبداً */
export function emitAutomationEvent(event: AutomationEvent, now: Date = new Date()): void {
  const at = now.toISOString();
  try {
    notifier?.(event, now);
  } catch {
    // الإشعار لا يعطّل الحدث
  }
  try {
    if (handler && handler(event, at)) return;
  } catch {
    // المعالج فشل: يبقى الحدث في الانتظار ولا يتعطّل المصدر
  }
  pending.push({ event, at });
  if (pending.length > MAX_PENDING) pending.splice(0, pending.length - MAX_PENDING);
}

/** معالجة ما ينتظر (عند فتح الخزنة أو في كل دورة). يُرجع عدد ما عولج */
export function flushAutomationEvents(): number {
  if (!handler || !pending.length) return 0;
  let done = 0;
  while (pending.length) {
    const next = pending[0];
    let ok = false;
    try {
      ok = handler(next.event, next.at);
    } catch {
      ok = false;
    }
    if (!ok) break;
    pending.shift();
    done++;
  }
  return done;
}

export function pendingAutomationEvents(): number {
  return pending.length;
}

export function resetAutomationEventsForTests(): void {
  pending.length = 0;
  handler = null;
  notifier = null;
}
