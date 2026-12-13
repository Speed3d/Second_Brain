/**
 * ============================================================================
 * الملف: src/features/automation/rules-engine.ts
 * القسم: Features -> Automation (القواعد السبع، الإصدار 4.6.0 — docs/11 الموضوع 4، و docs/12 القسم 4.1)
 * Hint بالعربي: لكل حدث قاعدة، ولكل قاعدة مستوى يختاره القائد (الافتراضي «اقتراح»):
 *               - 👁️ مراقبة: يُسجَّل التنبيه مقروءاً (في السجل، بلا شارة).
 *               - 💡 اقتراح: تنبيه غير مقروء بشارة، ورابط إلى المكان المعني.
 *               - ✅ تنفيذ بموافقة: ومعه زر إجراء («💾 أنشئ نسخة الآن»…) لا يعمل إلا بضغطة القائد.
 *               **لا ذكاء تلقائياً** (قرار القائد 2026-12-05): النص بقوالب ثابتة، والذكاء بزر فقط.
 *               **القائمة المقفلة** (الحذف، والنشر، وتعديل الأجهزة): لا يوجد مستوى «تنفيذ تلقائي» أصلاً، وأي إجراء
 *               من هذه الأنواع لا تقبله القواعد، فلا يُنفَّذ إلا من مكانه بموافقة صريحة، ولا يغيّر ذلك أي ضبط.
 * ============================================================================
 */

import type { AutomationEvent, AutomationEventType } from './event-bus.ts';
import { AR_COUNT, countAr } from '../../shared/arabic-count.ts';
import { RULE_LEVELS, type AlertActionKind, type AlertRecord, type AlertSeverity, type AutomationPrefs, type RuleLevel } from './alert-types.ts';

export interface RuleDef {
  id: string;
  events: AutomationEventType[];
  titleAr: string;
  actionAr: string;
  /** المستويات المتاحة لهذه القاعدة («تنفيذ بموافقة» لمن له إجراء فقط) */
  levels: RuleLevel[];
  /** مهمة: تُرسل لها إشعارات النظام (4.6.1) */
  important: boolean;
  /** ملاحظة لمصدر لم يُبنَ بعد */
  noteAr?: string;
}

/** القواعد السبع من ملف القائد (docs/11 الموضوع 4) */
export const RULES: readonly RuleDef[] = [
  { id: 'project-changed', events: ['project.changed'], titleAr: 'تغيّر ملفات مشروع', actionAr: 'تنبيه بما تغيّر (وسجل المشروع في Obsidian يُحدَّث تلقائياً كما كان)', levels: ['watch', 'suggest'], important: false },
  { id: 'secret-found', events: ['secret.found'], titleAr: 'ظهور ملف حساس', actionAr: 'تنبيه ومراجعة تأمينه', levels: ['watch', 'suggest'], important: true },
  { id: 'sync-failed', events: ['sync.failed', 'sync.conflict'], titleAr: 'فشل المزامنة أو تعارض', actionAr: 'تنبيه وتسجيل السبب', levels: ['watch', 'suggest'], important: true },
  { id: 'backup-overdue', events: ['backup.overdue', 'drill.overdue'], titleAr: 'مرور فترة طويلة دون نسخة احتياطية', actionAr: 'تذكير بإنشائها (وبتمرين الاستعادة)', levels: ['watch', 'suggest', 'approve'], important: true },
  { id: 'project-completed', events: ['project.completed'], titleAr: 'وصول مشروع إلى «مكتمل»', actionAr: 'اقتراح توثيق الإصدار', levels: ['watch', 'suggest', 'approve'], important: false },
  { id: 'task-completed', events: ['task.completed'], titleAr: 'انتهاء مهمة', actionAr: 'تحديث تقدّم المشروع', levels: ['watch', 'suggest'], important: false },
  { id: 'workflow', events: ['workflow.waiting', 'workflow.done', 'workflow.stopped'], titleAr: 'مدير العمل: مهمة تنتظرك أو اكتملت أو توقفت', actionAr: 'تنبيه وإشعار النظام، والشارة على المشروع', levels: ['watch', 'suggest'], important: true },
  { id: 'device-problem', events: ['device.problem'], titleAr: 'مشكلة في جهاز', actionAr: 'إضافتها إلى تقرير حالة الأجهزة', levels: ['watch', 'suggest'], important: true, noteAr: 'يعمل مع مركز الأجهزة (المرحلة 5).' },
];

/** القائمة المقفلة: أنواع إجراءات لا تُنفَّذ من القواعد أبداً (قرار القائد: الموافقة الصريحة ولا تُخفض) */
export const LOCKED_ACTION_KINDS: readonly string[] = ['delete', 'publish', 'device-modify'];

export const DEFAULT_LEVEL: RuleLevel = 'suggest';
/** نافذة جمع التكرار: الحدث نفسه خلالها يزيد عدد التنبيه القائم بدل تنبيه جديد */
export const DEDUPE_HOURS = 6;

export function ruleFor(type: AutomationEventType): RuleDef | undefined {
  return RULES.find((r) => r.events.includes(type));
}

/** مستوى القاعدة من التفضيلات، أو الافتراضي إن لم يُضبط أو لم يعد متاحاً لها */
export function levelOf(rule: RuleDef, prefs: AutomationPrefs | null): RuleLevel {
  const lv = prefs?.rules[rule.id];
  return lv && rule.levels.includes(lv) ? lv : DEFAULT_LEVEL;
}

/** ضبط مستوى قاعدة: يُرفض المستوى غير المتاح لها، ولا يوجد «تلقائي» */
export function setRuleLevel(prefs: AutomationPrefs | null, ruleId: unknown, level: unknown, now: Date = new Date()): AutomationPrefs {
  const rule = RULES.find((r) => r.id === ruleId);
  if (!rule) throw new Error('قاعدة غير معروفة.');
  if (!(RULE_LEVELS as readonly unknown[]).includes(level) || !rule.levels.includes(level as RuleLevel)) {
    throw new Error(`مستويات «${rule.titleAr}»: ${rule.levels.join('، ')}.`);
  }
  return { id: 'PF-automation', rules: { ...(prefs?.rules ?? {}), [rule.id]: level as RuleLevel }, updatedAt: now.toISOString() };
}

export type AlertDraft = Omit<AlertRecord, 'id' | 'status' | 'count' | 'deviceName' | 'createdAt' | 'updatedAt'>;

const n = (x: number) => String(x);

/**
 * Hint بالعربي: تحويل حدث إلى مسودة تنبيه بقالب ثابت (بلا ذكاء). يُرجع null إن لم يكن للحدث ما يُقال.
 *               الإجراء يُرفق بمستوى «تنفيذ بموافقة» وحده، ولا يكون أبداً من القائمة المقفلة.
 */
export function draftAlert(event: AutomationEvent, prefs: AutomationPrefs | null): AlertDraft | null {
  const rule = ruleFor(event.type);
  if (!rule) return null;
  const level = levelOf(rule, prefs);
  const base = (severity: AlertSeverity, titleAr: string, bodyAr: string, dedupeKey: string, link: AlertDraft['link'], action: { kind: AlertActionKind; labelAr: string; title?: string; projectId?: string | null } | null = null): AlertDraft => {
    if (action && LOCKED_ACTION_KINDS.includes(action.kind)) throw new Error('إجراء من القائمة المقفلة لا يُقبل في القواعد.');
    return {
      ruleId: rule.id,
      event: event.type,
      level,
      severity,
      titleAr,
      bodyAr,
      link,
      action: level === 'approve' && action ? { kind: action.kind, labelAr: action.labelAr, title: action.title ?? null, projectId: action.projectId ?? null } : null,
      dedupeKey,
    };
  };
  switch (event.type) {
    case 'project.changed': {
      const lines = event.changes.filter((c) => !c.startsWith('أول فحص')).slice(0, 8);
      if (!lines.length) return null;
      return base('info', `🔄 تغيّر مشروع «${event.projectName}»`, lines.map((l) => `• ${l}`).join('\n'), `project.changed:${event.projectId}`, { view: 'project', id: event.projectId });
    }
    case 'secret.found': {
      const parts = [event.newFiles ? `ملفات حساسة جديدة: ${n(event.newFiles)}` : '', event.trackedByGit ? `ملفات حساسة صارت مرفوعة على Git: ${n(event.trackedByGit)}` : ''].filter(Boolean);
      return base(
        event.trackedByGit ? 'danger' : 'warn',
        `🔐 ملف حساس في «${event.projectName}»`,
        `${parts.join('، و')}. راجع تأمينه في صفحة المشروع ← «▶️ التشغيل و Git» ← «🔐 الملفات الحساسة».${event.trackedByGit ? ' المرفوع على Git: احذفه من المستودع، وأضفه إلى .gitignore، وغيّر أي سرّ كان فيه.' : ''}`,
        `secret.found:${event.projectId}`,
        { view: 'project', id: event.projectId }
      );
    }
    case 'sync.failed':
      return base('danger', '⚠️ فشلت المزامنة', `السبب: ${event.reasonAr}`, 'sync.failed', { view: 'sync', id: null });
    case 'sync.conflict':
      return base('warn', '⚠️ تعارض في المزامنة', `${countAr(event.count, AR_COUNT.conflict)} بانتظار قرارك: اختر النسخة التي تبقى.`, 'sync.conflict', { view: 'sync', id: null });
    case 'backup.overdue':
      return base(
        'warn',
        '💾 لا نسخة احتياطية حديثة',
        event.ageDays === null ? 'لا توجد نسخة احتياطية مشفّرة بعد.' : `آخر نسخة احتياطية عمرها ${countAr(event.ageDays, AR_COUNT.day)} (الحد 7 أيام).`,
        'backup.overdue',
        { view: 'emergency', id: 'backup' },
        { kind: 'create-backup', labelAr: '💾 أنشئ نسخة الآن' }
      );
    case 'drill.overdue':
      return base('info', '🧪 تمرين الاستعادة متأخر', event.ageDays === null ? 'لم يُجرَ تمرين استعادة بعد.' : `آخر تمرين استعادة قبل ${countAr(event.ageDays, AR_COUNT.day)} (الحد 30 يوماً).`, 'drill.overdue', { view: 'emergency', id: 'backup' });
    case 'project.completed':
      return base(
        'info',
        `🎉 اكتمل مشروع «${event.projectName}»`,
        'اقتراح: وثّق إصداره (ما بُني، وكيف يُشغَّل، وما تبقّى).',
        `project.completed:${event.projectId}`,
        { view: 'project', id: event.projectId },
        { kind: 'create-task', labelAr: '📝 أضف مهمة «توثيق الإصدار»', title: `توثيق إصدار «${event.projectName}»`, projectId: event.projectId }
      );
    case 'task.completed':
      if (!event.projectId) return null;
      return base('info', `✅ أُنجزت مهمة في «${event.projectName}»`, `«${event.title}».`, `task.completed:${event.taskId}`, { view: 'tasks', id: event.projectId });
    case 'device.problem':
      return base('warn', `🖥️ مشكلة في «${event.deviceName}»`, event.problemAr, `device.problem:${event.deviceName}`, null);
    case 'workflow.waiting':
      return base('warn', `✋ مهمة تنتظر اعتمادك في «${event.projectName}»`, `«${event.title}»: ${event.noteAr}`, `workflow:${event.taskId}:${event.stage}`, { view: 'room', id: event.projectId });
    case 'workflow.done':
      return base('info', `✅ اكتملت مهمة في «${event.projectName}»`, `«${event.title}»: ${event.noteAr}`, `workflow:${event.taskId}:done`, { view: 'room', id: event.projectId });
    case 'workflow.stopped':
      return base('warn', `⏸️ توقفت مهمة في «${event.projectName}»`, `«${event.title}»: ${event.noteAr}`, `workflow:${event.taskId}:${event.stage}`, { view: 'room', id: event.projectId });
  }
  return null;
}
