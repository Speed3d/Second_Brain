/**
 * ============================================================================
 * الملف: src/features/automation/alert-types.ts
 * القسم: Features -> Automation (أنواع التنبيهات وتفضيلات القواعد، الإصدار 4.6.0 — docs/12 القسم 4.1)
 * Hint بالعربي: التنبيه سجل مشفّر مع المهام (data/tasks/alerts/AL-*.enc.json) يُزامَن ليراه كل جهاز (task:alert/<id>).
 *               وتفضيلات القواعد (مستوى كل قاعدة) سجل واحد مشفّر يُزامَن (data/tasks/prefs/PF-automation.enc.json)،
 *               فالضبط واحد على الجهازين. أنواع نقية بلا قرص، يستوردها مخزن المهام.
 * ============================================================================
 */

export const ALERT_ID = /^AL-[a-f0-9]{12}$/;
export const PREF_ID = /^PF-[a-z]{2,20}$/;

/** المستويات (docs/11): مراقبة، أو اقتراح، أو تنفيذ بموافقة. لا مستوى «تنفيذ تلقائي» إطلاقاً */
export const RULE_LEVELS = ['watch', 'suggest', 'approve'] as const;
export type RuleLevel = (typeof RULE_LEVELS)[number];
export const RULE_LEVEL_LABELS_AR: Record<RuleLevel, string> = { watch: '👁️ مراقبة', suggest: '💡 اقتراح', approve: '✅ تنفيذ بموافقة' };

export const ALERT_STATUSES = ['unread', 'read', 'done', 'dismissed'] as const;
export type AlertStatus = (typeof ALERT_STATUSES)[number];
export const ALERT_SEVERITIES = ['info', 'warn', 'danger'] as const;
export type AlertSeverity = (typeof ALERT_SEVERITIES)[number];
export const ALERT_VIEWS = ['project', 'sync', 'emergency', 'tasks', 'settings', 'inbox', 'reports', 'room'] as const;
export type AlertView = (typeof ALERT_VIEWS)[number];
/** إجراءات تُنفَّذ بزر القائد وحده (مستوى «تنفيذ بموافقة») */
export const ALERT_ACTIONS = ['create-backup', 'create-task'] as const;
export type AlertActionKind = (typeof ALERT_ACTIONS)[number];

export interface AlertRecord {
  id: string;
  ruleId: string;
  event: string;
  level: RuleLevel;
  severity: AlertSeverity;
  titleAr: string;
  bodyAr: string;
  link: { view: AlertView; id: string | null } | null;
  action: { kind: AlertActionKind; labelAr: string; title: string | null; projectId: string | null } | null;
  status: AlertStatus;
  /** عدد مرات تكرار الحدث نفسه (يُجمع في تنبيه واحد خلال نافذة التكرار) */
  count: number;
  dedupeKey: string;
  deviceName: string;
  createdAt: string;
  updatedAt: string;
}

export interface AutomationPrefs {
  id: string;
  rules: Record<string, RuleLevel>;
  updatedAt: string;
}

function obj(v: unknown, what: string): Record<string, unknown> {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error(`${what} غير صالح.`);
  return v as Record<string, unknown>;
}

function str(v: unknown, what: string, max: number): string {
  if (typeof v !== 'string') throw new Error(`${what} يجب أن يكون نصاً.`);
  const clean = v.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '');
  return clean.length > max ? clean.slice(0, max) : clean;
}

function oneOf<T extends string>(v: unknown, list: readonly T[], what: string): T {
  if (typeof v !== 'string' || !(list as readonly string[]).includes(v)) throw new Error(`${what} غير صالح.`);
  return v as T;
}

function iso(v: unknown, what: string): string {
  if (typeof v !== 'string' || Number.isNaN(Date.parse(v))) throw new Error(`${what}: وقت غير صالح.`);
  return v;
}

export function validateAlert(v: unknown): AlertRecord {
  const o = obj(v, 'التنبيه');
  if (typeof o.id !== 'string' || !ALERT_ID.test(o.id)) throw new Error('معرّف التنبيه غير صالح.');
  let link: AlertRecord['link'] = null;
  if (o.link) {
    const l = obj(o.link, 'رابط التنبيه');
    link = { view: oneOf(l.view, ALERT_VIEWS, 'صفحة التنبيه'), id: typeof l.id === 'string' && l.id.length <= 200 ? l.id : null };
  }
  let action: AlertRecord['action'] = null;
  if (o.action) {
    const a = obj(o.action, 'إجراء التنبيه');
    action = {
      kind: oneOf(a.kind, ALERT_ACTIONS, 'نوع الإجراء'),
      labelAr: str(a.labelAr, 'اسم الإجراء', 80),
      title: typeof a.title === 'string' ? str(a.title, 'عنوان الإجراء', 300) : null,
      projectId: typeof a.projectId === 'string' && a.projectId.length <= 200 ? a.projectId : null,
    };
  }
  const level = oneOf(o.level, RULE_LEVELS, 'مستوى التنبيه');
  const count = Number(o.count ?? 1);
  if (!Number.isInteger(count) || count < 1) throw new Error('عدد التكرار غير صالح.');
  return {
    id: o.id,
    ruleId: str(o.ruleId, 'القاعدة', 60),
    event: str(o.event, 'الحدث', 60),
    level,
    severity: oneOf(o.severity ?? 'info', ALERT_SEVERITIES, 'الأهمية'),
    titleAr: str(o.titleAr, 'العنوان', 300),
    bodyAr: str(o.bodyAr ?? '', 'النص', 3000),
    link,
    // الإجراء يُعرض بمستوى «تنفيذ بموافقة» وحده
    action: level === 'approve' ? action : null,
    status: oneOf(o.status, ALERT_STATUSES, 'حالة التنبيه'),
    count,
    dedupeKey: str(o.dedupeKey, 'مفتاح التكرار', 300),
    deviceName: str(o.deviceName ?? '', 'الجهاز', 120),
    createdAt: iso(o.createdAt, 'الإنشاء'),
    updatedAt: iso(o.updatedAt, 'التحديث'),
  };
}

/** التفضيلات: القواعد المعروفة بمستوياتها المسموحة وحدها (مستوى غير معروف أو «تلقائي» يُسقط) */
export function validatePrefs(v: unknown): AutomationPrefs {
  const o = obj(v, 'تفضيلات الأتمتة');
  if (typeof o.id !== 'string' || !PREF_ID.test(o.id)) throw new Error('معرّف التفضيلات غير صالح.');
  const rules: Record<string, RuleLevel> = {};
  const raw = o.rules && typeof o.rules === 'object' && !Array.isArray(o.rules) ? (o.rules as Record<string, unknown>) : {};
  for (const [k, lv] of Object.entries(raw)) {
    if (/^[a-z][a-z-]{1,40}$/.test(k) && (RULE_LEVELS as readonly unknown[]).includes(lv)) rules[k] = lv as RuleLevel;
  }
  return { id: o.id, rules, updatedAt: iso(o.updatedAt, 'التحديث') };
}
