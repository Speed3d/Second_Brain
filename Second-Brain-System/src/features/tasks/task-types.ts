/**
 * ============================================================================
 * الملف: src/features/tasks/task-types.ts
 * القسم: Features -> Tasks (المهام والأهداف، الإصدار 4.4.0، والتطور الشخصي 4.4.1 — docs/12 القسم 3.4)
 * Hint بالعربي: أنواع المهام والأهداف وسجل الإنجازات وعُقد التطور، والتحقق منها، وحساب التكرار (دوال نقية بلا قرص):
 *               - التطور الشخصي (4.4.1): «مجال تعلّم» يضم «مهارات»، ولكل مهارة مستواها الحالي والمستهدف (0–5).
 *                 المهمة والهدف والإنجاز ترتبط بمهارة (skillId)، فيُحسب تمرّن المهارة من سجل الإنجازات.
 *               - التواريخ أيام بصيغة YYYY-MM-DD (بلا ساعة)، و«اليوم» بتوقيت الجهاز (localDay).
 *               - المتكررة (قرار القائد): الإنجاز يُسجَّل، والمهمة نفسها تنتقل إلى موعدها التالي بعد اليوم.
 * ============================================================================
 */

export const TASK_STATUSES = ['todo', 'doing', 'waiting', 'done'] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];
export const TASK_STATUS_LABELS_AR: Record<TaskStatus, string> = { todo: 'للتنفيذ', doing: 'قيد العمل', waiting: 'بانتظار', done: 'منجزة' };

export const TASK_PRIORITIES = ['high', 'normal', 'low'] as const;
export type TaskPriority = (typeof TASK_PRIORITIES)[number];
export const PRIORITY_LABELS_AR: Record<TaskPriority, string> = { high: 'عالية', normal: 'عادية', low: 'منخفضة' };

export const RECURRENCE_KINDS = ['daily', 'weekly', 'monthly', 'weekdays'] as const;
export type RecurrenceKind = (typeof RECURRENCE_KINDS)[number];

export const GOAL_LEVELS = ['year', 'month'] as const;
export type GoalLevel = (typeof GOAL_LEVELS)[number];
export const GOAL_STATUSES = ['active', 'done', 'dropped'] as const;
export type GoalStatus = (typeof GOAL_STATUSES)[number];

export const GROWTH_KINDS = ['area', 'skill'] as const;
export type GrowthKind = (typeof GROWTH_KINDS)[number];
export const GROWTH_KIND_LABELS_AR: Record<GrowthKind, string> = { area: 'مجال تعلّم', skill: 'مهارة' };
export const GROWTH_STATUSES = ['active', 'archived'] as const;
export type GrowthStatus = (typeof GROWTH_STATUSES)[number];
export const SKILL_LEVEL_MAX = 5;

export const TASK_ID = /^TS-[a-f0-9]{12}$/;
export const GROWTH_ID = /^GR-[a-f0-9]{12}$/;
export const GOAL_ID = /^GL-[a-f0-9]{12}$/;
export const DONE_ID = /^AC-[a-f0-9]{16}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const KNOWLEDGE_NODE = /^K-[A-Za-z0-9-]{1,160}$/;

export const TASK_LIMITS = { title: 300, notes: 5000, person: 120, project: 200, every: 365 } as const;

/** التكرار: كل N يوم أو أسبوع أو شهر، أو أيام محددة من الأسبوع (0 الأحد … 6 السبت) */
export interface Recurrence {
  kind: RecurrenceKind;
  every: number;
  /** للأسبوعي بأيام محددة */
  days?: number[];
  /** للشهري: يوم الشهر الأصلي (فموعد 31 يعود 31 بعد شهر قصير) */
  monthDay?: number;
}

export interface TaskRecord {
  id: string;
  title: string;
  notes: string;
  status: TaskStatus;
  priority: TaskPriority;
  important: boolean;
  start: string | null;
  due: string | null;
  recurrence: Recurrence | null;
  waitingFor: string;
  projectId: string | null;
  goalId: string | null;
  /** 4.4.1: المهارة التي تنمّيها */
  skillId: string | null;
  /** القرار الذي أنتجها (عقدة في المعرفة) */
  decisionId: string | null;
  doneCount: number;
  lastDoneAt: string | null;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface GoalRecord {
  id: string;
  title: string;
  notes: string;
  level: GoalLevel;
  /** 2026 للسنوي، و 2026-12 للشهري */
  period: string;
  parentId: string | null;
  projectId: string | null;
  /** 4.4.1: المهارة التي يخدمها */
  skillId: string | null;
  status: GoalStatus;
  createdAt: string;
  updatedAt: string;
}

/** سجل إنجاز: لا يُحذف بحذف المهمة (قرار القائد: سجل الإنجازات) */
export interface DoneRecord {
  id: string;
  taskId: string;
  title: string;
  projectId: string | null;
  goalId: string | null;
  /** 4.4.1: المهارة (فيُعدّ الإنجاز تمرّناً لها) */
  skillId: string | null;
  /** الموعد الذي أُنجز (للمتكررة: موعد هذه المرة) */
  occurrence: string | null;
  recurring: boolean;
  completedAt: string;
}

/**
 * 4.4.1: عقدة تطور شخصي: «مجال تعلّم» (area) أو «مهارة» (skill) تحت مجال.
 * المستوى للمهارة وحدها: الحالي (level) والمستهدف (target)، من 0 إلى 5 بتقدير القائد.
 */
export interface GrowthRecord {
  id: string;
  kind: GrowthKind;
  title: string;
  notes: string;
  /** للمهارة: مجالها (اختياري). المجال بلا أب */
  areaId: string | null;
  level: number;
  target: number;
  status: GrowthStatus;
  createdAt: string;
  updatedAt: string;
}

// ===================== التواريخ =====================

/** اليوم بتوقيت الجهاز YYYY-MM-DD */
export function localDay(now: Date = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`;
}

function parseDay(day: string): { y: number; m: number; d: number } {
  const [y, m, d] = day.split('-').map(Number);
  return { y, m, d };
}

function fromUtc(t: number): string {
  return new Date(t).toISOString().slice(0, 10);
}

export function addDays(day: string, n: number): string {
  const { y, m, d } = parseDay(day);
  return fromUtc(Date.UTC(y, m - 1, d + n));
}

export function weekdayOf(day: string): number {
  const { y, m, d } = parseDay(day);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

function daysInMonth(y: number, m: number): number {
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

export function isDay(v: unknown): v is string {
  if (typeof v !== 'string' || !DAY.test(v)) return false;
  const { y, m, d } = parseDay(v);
  return m >= 1 && m <= 12 && d >= 1 && d <= daysInMonth(y, m);
}

// ===================== التكرار =====================

/** الموعد التالي مباشرة بعد day حسب القاعدة */
export function nextOccurrence(day: string, r: Recurrence): string {
  if (r.kind === 'daily') return addDays(day, r.every);
  if (r.kind === 'weekly') return addDays(day, 7 * r.every);
  if (r.kind === 'weekdays') {
    const set = new Set(r.days ?? []);
    for (let i = 1; i <= 7; i++) {
      const next = addDays(day, i);
      if (set.has(weekdayOf(next))) return next;
    }
    return addDays(day, 7);
  }
  // شهري: نفس يوم الشهر الأصلي، أو آخر الشهر إن كان أقصر
  const { y, m, d } = parseDay(day);
  const target = r.monthDay ?? d;
  const total = y * 12 + (m - 1) + r.every;
  const ny = Math.floor(total / 12);
  const nm = (total % 12) + 1;
  const p = (n: number) => String(n).padStart(2, '0');
  return `${ny}-${p(nm)}-${p(Math.min(target, daysInMonth(ny, nm)))}`;
}

/**
 * Hint بالعربي: الموعد التالي بعد الإنجاز: أول موعد بعد due وبعد اليوم معاً، فالمتكررة المتأخرة أياماً
 *               لا تعود متأخرة بعد إنجازها (قرار القائد: لا يتراكم المتأخر).
 */
export function advanceRecurring(due: string, r: Recurrence, today: string): string {
  let next = nextOccurrence(due, r);
  for (let i = 0; next <= today && i < 5000; i++) next = nextOccurrence(next, r);
  return next;
}

// ===================== التحقق =====================

function obj(v: unknown, what: string): Record<string, unknown> {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error(`${what} غير صالح.`);
  return v as Record<string, unknown>;
}

export function text(v: unknown, what: string, max: number, required = false): string {
  if (v === undefined || v === null) v = '';
  if (typeof v !== 'string') throw new Error(`${what} يجب أن يكون نصاً.`);
  const clean = v.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').replace(/\r\n/g, '\n');
  if (clean.length > max) throw new Error(`${what} أطول من ${max} حرفاً.`);
  if (required && !clean.trim()) throw new Error(`${what} مطلوب.`);
  return clean;
}

function oneOf<T extends string>(v: unknown, list: readonly T[], what: string): T {
  if (typeof v !== 'string' || !(list as readonly string[]).includes(v)) throw new Error(`${what} يجب أن يكون أحد: ${list.join('، ')}.`);
  return v as T;
}

function iso(v: unknown, what: string): string {
  if (typeof v !== 'string' || Number.isNaN(Date.parse(v))) throw new Error(`${what}: وقت غير صالح.`);
  return v;
}

function optDay(v: unknown, what: string): string | null {
  if (v === undefined || v === null || v === '') return null;
  if (!isDay(v)) throw new Error(`${what}: تاريخ غير صالح (YYYY-MM-DD).`);
  return v;
}

function optId(v: unknown, re: RegExp, what: string): string | null {
  if (v === undefined || v === null || v === '') return null;
  if (typeof v !== 'string' || !re.test(v)) throw new Error(`${what} غير صالح.`);
  return v;
}

function optProject(v: unknown): string | null {
  if (v === undefined || v === null || v === '') return null;
  return text(v, 'المشروع', TASK_LIMITS.project).trim() || null;
}

export function validateRecurrence(v: unknown): Recurrence | null {
  if (v === undefined || v === null || v === '') return null;
  const o = obj(v, 'التكرار');
  const kind = oneOf(o.kind, RECURRENCE_KINDS, 'نوع التكرار');
  const every = o.every === undefined ? 1 : Number(o.every);
  if (!Number.isInteger(every) || every < 1 || every > TASK_LIMITS.every) throw new Error(`فاصل التكرار من 1 إلى ${TASK_LIMITS.every}.`);
  const out: Recurrence = { kind, every: kind === 'weekdays' ? 1 : every };
  if (kind === 'weekdays') {
    if (!Array.isArray(o.days) || !o.days.length) throw new Error('اختر يوماً واحداً على الأقل من الأسبوع.');
    const days = [...new Set(o.days.map(Number))].sort((a, b) => a - b);
    if (days.some((d) => !Number.isInteger(d) || d < 0 || d > 6)) throw new Error('أيام الأسبوع من 0 (الأحد) إلى 6 (السبت).');
    out.days = days;
  }
  if (kind === 'monthly' && o.monthDay !== undefined && o.monthDay !== null) {
    const md = Number(o.monthDay);
    if (!Number.isInteger(md) || md < 1 || md > 31) throw new Error('يوم الشهر من 1 إلى 31.');
    out.monthDay = md;
  }
  return out;
}

export function validateTask(v: unknown): TaskRecord {
  const o = obj(v, 'المهمة');
  if (typeof o.id !== 'string' || !TASK_ID.test(o.id)) throw new Error('معرّف المهمة غير صالح.');
  const recurrence = validateRecurrence(o.recurrence);
  const start = optDay(o.start, 'البدء');
  const due = optDay(o.due, 'الاستحقاق');
  if (recurrence && !due) throw new Error('المهمة المتكررة تحتاج موعداً.');
  if (start && due && start > due) throw new Error('البدء بعد الاستحقاق.');
  const status = oneOf(o.status, TASK_STATUSES, 'حالة المهمة');
  if (recurrence && status === 'done') throw new Error('المتكررة لا تُغلق: إنجازها ينقلها إلى موعدها التالي.');
  const doneCount = o.doneCount === undefined ? 0 : Number(o.doneCount);
  if (!Number.isInteger(doneCount) || doneCount < 0) throw new Error('عدد مرات الإنجاز غير صالح.');
  return {
    id: o.id,
    title: text(o.title, 'عنوان المهمة', TASK_LIMITS.title, true).trim(),
    notes: text(o.notes, 'الملاحظات', TASK_LIMITS.notes),
    status,
    priority: oneOf(o.priority ?? 'normal', TASK_PRIORITIES, 'الأولوية'),
    important: o.important === true,
    start,
    due,
    recurrence,
    waitingFor: text(o.waitingFor, 'تنتظر', TASK_LIMITS.person).trim(),
    projectId: optProject(o.projectId),
    goalId: optId(o.goalId, GOAL_ID, 'الهدف'),
    skillId: optId(o.skillId, GROWTH_ID, 'المهارة'),
    decisionId: optId(o.decisionId, KNOWLEDGE_NODE, 'القرار'),
    doneCount,
    lastDoneAt: o.lastDoneAt === null || o.lastDoneAt === undefined ? null : iso(o.lastDoneAt, 'آخر إنجاز'),
    completedAt: o.completedAt === null || o.completedAt === undefined ? null : iso(o.completedAt, 'وقت الإنجاز'),
    createdAt: iso(o.createdAt, 'الإنشاء'),
    updatedAt: iso(o.updatedAt, 'التحديث'),
  };
}

export function validateGoal(v: unknown): GoalRecord {
  const o = obj(v, 'الهدف');
  if (typeof o.id !== 'string' || !GOAL_ID.test(o.id)) throw new Error('معرّف الهدف غير صالح.');
  const level = oneOf(o.level, GOAL_LEVELS, 'مستوى الهدف');
  const period = typeof o.period === 'string' ? o.period : '';
  if (level === 'year' ? !/^\d{4}$/.test(period) : !/^\d{4}-(0[1-9]|1[0-2])$/.test(period)) throw new Error(level === 'year' ? 'فترة الهدف السنوي سنة (2026).' : 'فترة الهدف الشهري شهر (2026-12).');
  const parentId = optId(o.parentId, GOAL_ID, 'الهدف الأب');
  if (level === 'year' && parentId) throw new Error('الهدف السنوي بلا هدف أب.');
  if (parentId === o.id) throw new Error('الهدف لا يكون أباً لنفسه.');
  return {
    id: o.id,
    title: text(o.title, 'عنوان الهدف', TASK_LIMITS.title, true).trim(),
    notes: text(o.notes, 'الملاحظات', TASK_LIMITS.notes),
    level,
    period,
    parentId,
    projectId: optProject(o.projectId),
    skillId: optId(o.skillId, GROWTH_ID, 'المهارة'),
    status: oneOf(o.status ?? 'active', GOAL_STATUSES, 'حالة الهدف'),
    createdAt: iso(o.createdAt, 'الإنشاء'),
    updatedAt: iso(o.updatedAt, 'التحديث'),
  };
}

export function validateDone(v: unknown): DoneRecord {
  const o = obj(v, 'الإنجاز');
  if (typeof o.id !== 'string' || !DONE_ID.test(o.id)) throw new Error('معرّف الإنجاز غير صالح.');
  if (typeof o.taskId !== 'string' || !TASK_ID.test(o.taskId)) throw new Error('مهمة الإنجاز غير صالحة.');
  return {
    id: o.id,
    taskId: o.taskId,
    title: text(o.title, 'عنوان الإنجاز', TASK_LIMITS.title, true).trim(),
    projectId: optProject(o.projectId),
    goalId: optId(o.goalId, GOAL_ID, 'الهدف'),
    skillId: optId(o.skillId, GROWTH_ID, 'المهارة'),
    occurrence: optDay(o.occurrence, 'الموعد'),
    recurring: o.recurring === true,
    completedAt: iso(o.completedAt, 'وقت الإنجاز'),
  };
}

function levelOf(v: unknown, what: string): number {
  const n = v === undefined || v === null || v === '' ? 0 : Number(v);
  if (!Number.isInteger(n) || n < 0 || n > SKILL_LEVEL_MAX) throw new Error(`${what} من 0 إلى ${SKILL_LEVEL_MAX}.`);
  return n;
}

/** 4.4.1: عقدة التطور. المجال بلا مجال أب ولا مستوى، والمهارة تحت مجال (اختياري) بمستواها */
export function validateGrowth(v: unknown): GrowthRecord {
  const o = obj(v, 'عقدة التطور');
  if (typeof o.id !== 'string' || !GROWTH_ID.test(o.id)) throw new Error('معرّف عقدة التطور غير صالح.');
  const kind = oneOf(o.kind, GROWTH_KINDS, 'نوع العقدة');
  const areaId = optId(o.areaId, GROWTH_ID, 'المجال');
  if (kind === 'area' && areaId) throw new Error('المجال لا يكون تحت مجال آخر.');
  if (areaId === o.id) throw new Error('العقدة لا تكون تحت نفسها.');
  const level = kind === 'skill' ? levelOf(o.level, 'المستوى الحالي') : 0;
  const target = kind === 'skill' ? levelOf(o.target ?? SKILL_LEVEL_MAX, 'المستوى المستهدف') : 0;
  return {
    id: o.id,
    kind,
    title: text(o.title, kind === 'area' ? 'اسم المجال' : 'اسم المهارة', TASK_LIMITS.title, true).trim(),
    notes: text(o.notes, 'الملاحظات', TASK_LIMITS.notes),
    areaId,
    level,
    target,
    status: oneOf(o.status ?? 'active', GROWTH_STATUSES, 'حالة العقدة'),
    createdAt: iso(o.createdAt, 'الإنشاء'),
    updatedAt: iso(o.updatedAt, 'التحديث'),
  };
}
