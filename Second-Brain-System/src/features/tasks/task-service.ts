/**
 * ============================================================================
 * الملف: src/features/tasks/task-service.ts
 * القسم: Features -> Tasks (منطق المهام والأهداف وسجل الإنجازات، الإصدار 4.4.0 — docs/12 القسم 3.4)
 * Hint بالعربي: - الحفظ والإنجاز وإعادة الفتح والحذف، والأهداف ونسبة تقدّمها، والقوائم (المتأخرة، واليوم،
 *                 وهذا الأسبوع، وتنتظر شخصاً، ولاحقاً، وبلا موعد).
 *               - الإنجاز يكتب سجلاً في «سجل الإنجازات» دائماً. والمتكررة تنتقل إلى موعدها التالي بعد اليوم
 *                 (قرار القائد)، وغير المتكررة تُغلق. وحذف المهمة لا يحذف إنجازاتها.
 *               - «اليوم» يأتي من المستدعي (localDay بتوقيت الجهاز)، فالدوال قابلة للاختبار بأي يوم.
 * ============================================================================
 */

import * as crypto from 'node:crypto';
import { redactSecrets } from '../../shared/secret-redaction.ts';
import { readTasks, removeTaskRecord, resolveTasksDir, writeTaskValue, type TaskData } from './task-store.ts';
import {
  GOAL_ID,
  TASK_ID,
  advanceRecurring,
  addDays,
  isDay,
  localDay,
  nextOccurrence,
  validateGoal,
  weekdayOf,
  validateRecurrence,
  validateTask,
  type DoneRecord,
  type GoalRecord,
  type Recurrence,
  type TaskRecord,
} from './task-types.ts';

export class TaskError extends Error {}

const nowIso = (now: Date) => now.toISOString();
const clean = (s: string) => redactSecrets(s).text;

function wrap<T>(fn: () => T): T {
  try {
    return fn();
  } catch (err) {
    if (err instanceof TaskError) throw err;
    throw new TaskError(err instanceof Error ? err.message : String(err));
  }
}

// ===================== المهام =====================

export interface TaskInput {
  id?: unknown;
  title?: unknown;
  notes?: unknown;
  status?: unknown;
  priority?: unknown;
  important?: unknown;
  start?: unknown;
  due?: unknown;
  recurrence?: unknown;
  waitingFor?: unknown;
  projectId?: unknown;
  goalId?: unknown;
  decisionId?: unknown;
}

/**
 * Hint بالعربي: إضافة مهمة أو تعديلها. المتكررة بلا موعد تأخذ البدء أو اليوم موعداً، والشهرية تحفظ يوم شهرها.
 *               «منجزة» لا تُضبط من هنا (للإنجاز completeTask، فيُكتب سجل الإنجاز).
 */
export function saveTask(tk: Buffer, input: TaskInput, dir: string = resolveTasksDir(), now: Date = new Date(), today: string = localDay(now)): TaskRecord {
  const data = readTasks(tk, dir);
  let old: TaskRecord | undefined;
  if (input.id !== undefined && input.id !== null && input.id !== '') {
    if (typeof input.id !== 'string' || !TASK_ID.test(input.id)) throw new TaskError('معرّف المهمة غير صالح.');
    old = data.tasks.get(input.id);
    if (!old) throw new TaskError('المهمة غير موجودة.');
  }
  const pick = <K extends keyof TaskInput>(k: K, fallback: unknown) => (input[k] === undefined ? fallback : input[k]);
  let recurrence = wrap(() => validateRecurrence(pick('recurrence', old?.recurrence ?? null))) as Recurrence | null;
  let due = pick('due', old?.due ?? null) as unknown;
  const start = pick('start', old?.start ?? null) as unknown;
  if (recurrence && (due === null || due === '' || due === undefined)) due = (typeof start === 'string' && start) || today;
  if (recurrence && recurrence.kind === 'monthly' && !recurrence.monthDay && typeof due === 'string') recurrence = { ...recurrence, monthDay: Number(due.slice(8, 10)) };
  // أيام محددة: الموعد الأول يقع على أحد أيامها (مهمة الأحد والأربعاء لا تبدأ يوم جمعة)
  if (recurrence && recurrence.kind === 'weekdays' && isDay(due) && !(recurrence.days ?? []).includes(weekdayOf(due))) due = nextOccurrence(due, recurrence);
  let status = pick('status', old?.status ?? 'todo');
  if (status === 'done' && (!old || old.status !== 'done')) throw new TaskError('للإنجاز استعمل «✅ أنجزت» (فيُسجَّل في سجل الإنجازات).');
  if (recurrence && status === 'done') status = 'todo';
  const goalId = pick('goalId', old?.goalId ?? null);
  if (goalId && typeof goalId === 'string' && !data.goals.has(goalId)) throw new TaskError('الهدف غير موجود.');
  const id = old?.id ?? `TS-${crypto.randomBytes(6).toString('hex')}`;
  const draft = {
    id,
    title: clean(String(pick('title', old?.title ?? ''))),
    notes: clean(String(pick('notes', old?.notes ?? '') ?? '')),
    status,
    priority: pick('priority', old?.priority ?? 'normal'),
    important: pick('important', old?.important ?? false) === true,
    start,
    due,
    recurrence,
    waitingFor: pick('waitingFor', old?.waitingFor ?? ''),
    projectId: pick('projectId', old?.projectId ?? null),
    goalId,
    decisionId: pick('decisionId', old?.decisionId ?? null),
    doneCount: old?.doneCount ?? 0,
    lastDoneAt: old?.lastDoneAt ?? null,
    completedAt: old?.completedAt ?? null,
    createdAt: old?.createdAt ?? nowIso(now),
    updatedAt: nowIso(now),
  };
  const task = wrap(() => validateTask(draft));
  return writeTaskValue(tk, 'task', task, dir);
}

function newDone(task: TaskRecord, now: Date): DoneRecord {
  return {
    id: `AC-${crypto.randomBytes(8).toString('hex')}`,
    taskId: task.id,
    title: task.title,
    projectId: task.projectId,
    goalId: task.goalId,
    occurrence: task.due,
    recurring: Boolean(task.recurrence),
    completedAt: nowIso(now),
  };
}

/**
 * Hint بالعربي: الإنجاز. يُكتب في سجل الإنجازات دائماً. المتكررة تنتقل إلى موعدها التالي بعد اليوم وتعود «للتنفيذ»،
 *               وغير المتكررة تُغلق «منجزة».
 */
export function completeTask(tk: Buffer, id: string, dir: string = resolveTasksDir(), now: Date = new Date(), today: string = localDay(now)): { task: TaskRecord; done: DoneRecord } {
  const task = readTasks(tk, dir).tasks.get(id);
  if (!task) throw new TaskError('المهمة غير موجودة.');
  if (task.status === 'done') throw new TaskError('أُنجزت هذه المهمة من قبل.');
  const done = writeTaskValue(tk, 'done', newDone(task, now), dir);
  const next: TaskRecord = task.recurrence
    ? { ...task, status: 'todo', due: advanceRecurring(task.due ?? today, task.recurrence, today), start: null, doneCount: task.doneCount + 1, lastDoneAt: nowIso(now), updatedAt: nowIso(now) }
    : { ...task, status: 'done', doneCount: task.doneCount + 1, lastDoneAt: nowIso(now), completedAt: nowIso(now), updatedAt: nowIso(now) };
  return { task: writeTaskValue(tk, 'task', next, dir), done };
}

/** إعادة فتح مهمة منجزة (غير متكررة). سجل إنجازها يبقى للتاريخ */
export function reopenTask(tk: Buffer, id: string, dir: string = resolveTasksDir(), now: Date = new Date()): TaskRecord {
  const task = readTasks(tk, dir).tasks.get(id);
  if (!task) throw new TaskError('المهمة غير موجودة.');
  if (task.status !== 'done') throw new TaskError('المهمة ليست منجزة.');
  return writeTaskValue(tk, 'task', { ...task, status: 'todo', completedAt: null, updatedAt: nowIso(now) }, dir);
}

/** تغيير الحالة (للتنفيذ، أو قيد العمل، أو بانتظار). «منجزة» عبر completeTask وحدها */
export function setTaskStatus(tk: Buffer, id: string, status: unknown, dir: string = resolveTasksDir(), now: Date = new Date()): TaskRecord {
  if (status !== 'todo' && status !== 'doing' && status !== 'waiting') throw new TaskError('الحالة: للتنفيذ، أو قيد العمل، أو بانتظار.');
  const task = readTasks(tk, dir).tasks.get(id);
  if (!task) throw new TaskError('المهمة غير موجودة.');
  return writeTaskValue(tk, 'task', { ...task, status, completedAt: null, updatedAt: nowIso(now) }, dir);
}

/** حذف مهمة. إنجازاتها تبقى في السجل */
export function deleteTask(id: string, dir: string = resolveTasksDir()): boolean {
  if (!TASK_ID.test(id)) throw new TaskError('معرّف المهمة غير صالح.');
  return removeTaskRecord('task', id, dir);
}

// ===================== الأهداف =====================

export interface GoalInput {
  id?: unknown;
  title?: unknown;
  notes?: unknown;
  level?: unknown;
  period?: unknown;
  parentId?: unknown;
  projectId?: unknown;
  status?: unknown;
}

export function saveGoal(tk: Buffer, input: GoalInput, dir: string = resolveTasksDir(), now: Date = new Date()): GoalRecord {
  const data = readTasks(tk, dir);
  let old: GoalRecord | undefined;
  if (input.id !== undefined && input.id !== null && input.id !== '') {
    if (typeof input.id !== 'string' || !GOAL_ID.test(input.id)) throw new TaskError('معرّف الهدف غير صالح.');
    old = data.goals.get(input.id);
    if (!old) throw new TaskError('الهدف غير موجود.');
  }
  const pick = <K extends keyof GoalInput>(k: K, fallback: unknown) => (input[k] === undefined ? fallback : input[k]);
  const parentId = pick('parentId', old?.parentId ?? null);
  const level = pick('level', old?.level ?? 'year');
  if (parentId && typeof parentId === 'string') {
    const parent = data.goals.get(parentId);
    if (!parent) throw new TaskError('الهدف الأب غير موجود.');
    if (parent.level !== 'year' || level !== 'month') throw new TaskError('الشهري وحده تحت سنوي.');
    const period = String(pick('period', old?.period ?? ''));
    if (period.slice(0, 4) !== parent.period) throw new TaskError('شهر الهدف خارج سنة هدفه الأب.');
  }
  const goal = wrap(() =>
    validateGoal({
      id: old?.id ?? `GL-${crypto.randomBytes(6).toString('hex')}`,
      title: clean(String(pick('title', old?.title ?? ''))),
      notes: clean(String(pick('notes', old?.notes ?? '') ?? '')),
      level,
      period: pick('period', old?.period ?? ''),
      parentId,
      projectId: pick('projectId', old?.projectId ?? null),
      status: pick('status', old?.status ?? 'active'),
      createdAt: old?.createdAt ?? nowIso(now),
      updatedAt: nowIso(now),
    })
  );
  return writeTaskValue(tk, 'goal', goal, dir);
}

/** حذف هدف: مهامه وأهدافه الفرعية تبقى بلا هدف (لا يُحذف شيء معه) */
export function deleteGoal(tk: Buffer, id: string, dir: string = resolveTasksDir(), now: Date = new Date()): boolean {
  if (!GOAL_ID.test(id)) throw new TaskError('معرّف الهدف غير صالح.');
  const data = readTasks(tk, dir);
  if (!data.goals.has(id)) return false;
  for (const t of data.tasks.values()) if (t.goalId === id) writeTaskValue(tk, 'task', { ...t, goalId: null, updatedAt: nowIso(now) }, dir);
  for (const g of data.goals.values()) if (g.parentId === id) writeTaskValue(tk, 'goal', { ...g, parentId: null, updatedAt: nowIso(now) }, dir);
  return removeTaskRecord('goal', id, dir);
}

/**
 * Hint بالعربي: نسبة تقدّم هدف (0–100): المنجز من مهامه غير المتكررة، ومتوسط أهدافه الفرعية، معاً بالتساوي لكل عنصر.
 *               المنجز يدوياً = 100. والمتكررة لا تدخل النسبة (لا تنتهي)، وتظهر بعدد مرات إنجازها.
 */
export function goalProgress(data: TaskData, goalId: string, seen: Set<string> = new Set()): number {
  const goal = data.goals.get(goalId);
  if (!goal || seen.has(goalId)) return 0;
  if (goal.status === 'done') return 100;
  seen.add(goalId);
  const parts: number[] = [];
  for (const t of data.tasks.values()) if (t.goalId === goalId && !t.recurrence) parts.push(t.status === 'done' ? 100 : 0);
  for (const g of data.goals.values()) if (g.parentId === goalId && g.status !== 'dropped') parts.push(goalProgress(data, g.id, seen));
  return parts.length ? Math.round(parts.reduce((a, b) => a + b, 0) / parts.length) : 0;
}

// ===================== القوائم =====================

export const GROUPS = ['overdue', 'today', 'week', 'waiting', 'later', 'nodue'] as const;
export type GroupId = (typeof GROUPS)[number];
export const GROUP_LABELS_AR: Record<GroupId, string> = {
  overdue: '⏰ المتأخرة',
  today: '📅 اليوم',
  week: '🗓️ هذا الأسبوع',
  waiting: '⏳ تنتظر شخصاً',
  later: '🔭 لاحقاً',
  nodue: '📥 بلا موعد',
};

/** مجموعة المهمة (غير المنجزة). تنتظر شخصاً تتقدّم على المواعيد، إلا المتأخرة */
export function groupOf(t: TaskRecord, today: string): GroupId {
  if (t.due && t.due < today) return 'overdue';
  if (t.waitingFor || t.status === 'waiting') return 'waiting';
  if (t.start && t.start > today && (!t.due || t.due > addDays(today, 6))) return 'later';
  if (t.due === today) return 'today';
  if (t.due && t.due <= addDays(today, 6)) return 'week';
  if (t.due) return 'later';
  return 'nodue';
}

const PRIORITY_RANK: Record<string, number> = { high: 0, normal: 1, low: 2 };

/** الترتيب داخل المجموعة: المهم أولاً، ثم الأولوية، ثم الموعد، ثم الأقدم */
export function compareTasks(a: TaskRecord, b: TaskRecord): number {
  return (
    Number(b.important) - Number(a.important) ||
    PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority] ||
    (a.due ?? '9999').localeCompare(b.due ?? '9999') ||
    a.createdAt.localeCompare(b.createdAt)
  );
}

export function groupTasks(data: TaskData, today: string, projectId: string | null = null): Record<GroupId, TaskRecord[]> {
  const out = Object.fromEntries(GROUPS.map((g) => [g, [] as TaskRecord[]])) as Record<GroupId, TaskRecord[]>;
  for (const t of data.tasks.values()) {
    if (t.status === 'done') continue;
    if (projectId && t.projectId !== projectId) continue;
    out[groupOf(t, today)].push(t);
  }
  for (const g of GROUPS) out[g].sort(compareTasks);
  return out;
}

/** ما ينتظر القائد من المهام (لـ «بانتظار قرارك»): المتأخرة وما موعده اليوم */
export function taskSummary(data: TaskData, today: string): { overdue: number; today: number; open: number } {
  let overdue = 0;
  let todayCount = 0;
  let open = 0;
  for (const t of data.tasks.values()) {
    if (t.status === 'done') continue;
    open++;
    if (t.due && t.due < today) overdue++;
    else if (t.due === today) todayCount++;
  }
  return { overdue, today: todayCount, open };
}
