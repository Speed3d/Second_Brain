/**
 * ============================================================================
 * الملف: src/features/dashboard-app/routes/task-routes.ts
 * القسم: Dashboard App -> Routes (المهام والأهداف وسجل الإنجازات 4.4.0، واللوحة والتطور 4.4.1 — docs/12 القسم 3.4)
 * Hint بالعربي: كلها للقائد فقط (requiresSession و commanderOnly): المهام سياقه، ومفتاحها من مفتاح معرفته.
 *               «اليوم» بتوقيت هذا الجهاز (localDay)، ويمكن تمريره (?today=) للاختبار.
 *               - GET  /api/tasks/state?project=   القوائم (المتأخرة، واليوم، وهذا الأسبوع، وتنتظر، ولاحقاً، وبلا موعد)، والأهداف بتقدّمها.
 *               - GET  /api/tasks/summary          ما ينتظر القائد (المتأخرة وما موعده اليوم) لـ «بانتظار قرارك».
 *               - GET  /api/tasks/achievements     سجل الإنجازات بالأحدث.
 *               - POST /api/tasks/save             إضافة مهمة أو تعديلها.
 *               - POST /api/tasks/complete         { id } الإنجاز (والمتكررة إلى موعدها التالي).
 *               - POST /api/tasks/reopen           { id }
 *               - POST /api/tasks/status           { id, status: todo | doing | waiting }
 *               - POST /api/tasks/delete           { id } (إنجازاتها تبقى)
 *               - POST /api/goals/save و /api/goals/delete
 *               - 4.4.1: GET  /api/tasks/board?project=   لوحة Kanban (للتنفيذ، وقيد العمل، وبانتظار، ومنجز).
 *                        POST /api/tasks/move            { id, to } النقل بين الأعمدة («منجز» إنجاز حقيقي).
 *                        GET  /api/growth/state          مجالات التعلّم ومهاراتها بإحصاء التمرّن.
 *                        POST /api/growth/save و /api/growth/delete
 * ============================================================================
 */

import { loadSystemConfig } from '../../../core/config-manager.ts';
import { deriveKnowledgeKey } from '../../knowledge/knowledge-store.ts';
import { deriveTaskKey, readTasks, type TaskData } from '../../tasks/task-store.ts';
import {
  BOARD_COLUMNS,
  BOARD_DONE_DAYS,
  GROUP_LABELS_AR,
  GROUPS,
  boardColumns,
  completeTask,
  deleteGrowth,
  moveTask,
  saveGrowth,
  skillStats,
  deleteGoal,
  deleteTask,
  goalProgress,
  groupOf,
  groupTasks,
  reopenTask,
  saveGoal,
  saveTask,
  setTaskStatus,
  taskSummary,
} from '../../tasks/task-service.ts';
import {
  GOAL_ID,
  GROWTH_ID,
  GROWTH_KIND_LABELS_AR,
  PRIORITY_LABELS_AR,
  SKILL_LEVEL_MAX,
  TASK_ID,
  TASK_STATUS_LABELS_AR,
  isDay,
  localDay,
  type GoalRecord,
  type GrowthRecord,
  type Recurrence,
  type TaskRecord,
} from '../../tasks/task-types.ts';
import { AR_COUNT, countAr } from '../../../shared/arabic-count.ts';
import { HttpError, sendJson, type RouteContext, type RouteDefinition } from '../http-utils.ts';
import { emitAutomationEvent } from '../../automation/event-bus.ts';

/** 4.6.0: إنجاز مهمة بمشروع حدث لقاعدة «انتهاء مهمة» (تقدّم المشروع) */
function emitTaskCompleted(t: TaskRecord): void {
  if (!t.projectId) return;
  emitAutomationEvent({ type: 'task.completed', taskId: t.id, title: t.title, projectId: t.projectId, projectName: projectsMap().get(t.projectId) ?? t.projectId });
}

function tkOf(session: RouteContext['session']): Buffer {
  return deriveTaskKey(deriveKnowledgeKey(session!.vault.dataKey));
}

function run<T>(fn: () => T): T {
  try {
    return fn();
  } catch (err) {
    if (err instanceof Error) throw new HttpError(400, err.message);
    throw err;
  }
}

function todayOf(query: URLSearchParams): string {
  const t = query.get('today');
  if (t !== null) {
    if (!isDay(t)) throw new HttpError(400, 'اليوم غير صالح (YYYY-MM-DD).');
    return t;
  }
  return localDay();
}

const WEEKDAYS_AR = ['الأحد', 'الإثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];

/** يوم بالعربية: «السبت 5 ديسمبر» */
export function dayAr(day: string | null): string {
  if (!day) return '';
  const months = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];
  const [y, m, d] = day.split('-').map(Number);
  return `${WEEKDAYS_AR[new Date(Date.UTC(y, m - 1, d)).getUTCDay()]} ${d} ${months[m - 1]}`;
}

/** وصف التكرار بالعربية */
export function recurrenceAr(r: Recurrence | null): string {
  if (!r) return '';
  if (r.kind === 'weekdays') return '🔁 كل ' + (r.days ?? []).map((d) => WEEKDAYS_AR[d]).join(' و');
  const one = { daily: 'كل يوم', weekly: 'كل أسبوع', monthly: 'كل شهر' }[r.kind];
  const many = { daily: ['يومين', 'أيام', 'يوماً'], weekly: ['أسبوعين', 'أسابيع', 'أسبوعاً'], monthly: ['شهرين', 'أشهر', 'شهراً'] }[r.kind];
  if (r.every === 1) return '🔁 ' + one;
  if (r.every === 2) return '🔁 كل ' + many[0];
  return '🔁 كل ' + r.every + ' ' + (r.every <= 10 ? many[1] : many[2]);
}

function projectsMap(): Map<string, string> {
  return new Map(loadSystemConfig().watchedProjects.map((p) => [p.id, p.name]));
}

function taskView(data: TaskData, t: TaskRecord, today: string, projects: Map<string, string>): Record<string, unknown> {
  return {
    ...t,
    group: t.status === 'done' ? 'done' : groupOf(t, today),
    statusAr: TASK_STATUS_LABELS_AR[t.status],
    priorityAr: PRIORITY_LABELS_AR[t.priority],
    recurrenceAr: recurrenceAr(t.recurrence),
    projectName: t.projectId ? projects.get(t.projectId) ?? t.projectId : '',
    goalTitle: t.goalId ? data.goals.get(t.goalId)?.title ?? '' : '',
    skillTitle: t.skillId ? data.growth.get(t.skillId)?.title ?? '' : '',
  };
}

/** 4.4.1: مستوى المهارة بالنقاط: ●●●○○ */
export function levelDots(level: number, max: number = SKILL_LEVEL_MAX): string {
  return '●'.repeat(Math.max(0, Math.min(level, max))) + '○'.repeat(Math.max(0, max - level));
}

function growthView(data: TaskData, n: GrowthRecord, today: string): Record<string, unknown> {
  if (n.kind === 'area') return { ...n, kindAr: GROWTH_KIND_LABELS_AR.area };
  const stats = skillStats(data, n.id, today);
  return {
    ...n,
    kindAr: GROWTH_KIND_LABELS_AR.skill,
    levelAr: levelDots(n.level),
    progress: n.target ? Math.min(100, Math.round((n.level / n.target) * 100)) : 100,
    areaTitle: n.areaId ? data.growth.get(n.areaId)?.title ?? '' : '',
    ...stats,
    practiceAr: stats.practice ? `🏋️ تمرّنت ${countAr(stats.practice, AR_COUNT.time)}${stats.practice30 && stats.practice30 < stats.practice ? ` (${countAr(stats.practice30, AR_COUNT.time)} في آخر 30 يوماً)` : ''}` : '🏋️ لم تتمرّن بعد',
    openAr: stats.openTasks ? `📋 ${countAr(stats.openTasks, AR_COUNT.task)} مفتوحة` : '',
  };
}

function goalView(data: TaskData, g: GoalRecord, projects: Map<string, string>): Record<string, unknown> {
  const tasks = [...data.tasks.values()].filter((t) => t.goalId === g.id);
  return {
    ...g,
    progress: goalProgress(data, g.id),
    projectName: g.projectId ? projects.get(g.projectId) ?? g.projectId : '',
    skillTitle: g.skillId ? data.growth.get(g.skillId)?.title ?? '' : '',
    taskCount: tasks.length,
    openTasks: tasks.filter((t) => t.status !== 'done').length,
    recurringDone: tasks.filter((t) => t.recurrence).reduce((a, t) => a + t.doneCount, 0),
  };
}

function idOf(v: unknown, re: RegExp, what: string): string {
  if (typeof v !== 'string' || !re.test(v)) throw new HttpError(400, `معرّف ${what} غير صالح.`);
  return v;
}

/**
 * Hint بالعربي: دالة إرجاع مسارات المهام والأهداف.
 */
export function getTaskRoutes(): RouteDefinition[] {
  const commander = { requiresSession: true, commanderOnly: true } as const;
  return [
    {
      method: 'GET',
      path: '/api/tasks/state',
      ...commander,
      handler: ({ res, query, session }) => {
        const today = todayOf(query);
        const data = readTasks(tkOf(session));
        const projects = projectsMap();
        const project = query.get('project') || null;
        const groups = groupTasks(data, today, project);
        const summary = taskSummary(data, today);
        const goals = [...data.goals.values()].sort((a, b) => a.period.localeCompare(b.period) || a.createdAt.localeCompare(b.createdAt));
        sendJson(res, 200, {
          today,
          groups: GROUPS.map((g) => ({ id: g, labelAr: GROUP_LABELS_AR[g], tasks: groups[g].map((t) => taskView(data, t, today, projects)) })),
          doneRecently: [...data.tasks.values()]
            .filter((t) => t.status === 'done' && (!project || t.projectId === project))
            .sort((a, b) => (b.completedAt ?? '').localeCompare(a.completedAt ?? ''))
            .slice(0, 20)
            .map((t) => taskView(data, t, today, projects)),
          goals: goals.map((g) => goalView(data, g, projects)),
          skills: [...data.growth.values()]
            .filter((n) => n.kind === 'skill' && n.status === 'active')
            .sort((a, b) => a.title.localeCompare(b.title, 'ar'))
            .map((n) => ({ id: n.id, title: n.title, areaTitle: n.areaId ? data.growth.get(n.areaId)?.title ?? '' : '' })),
          projects: [...projects].map(([id, name]) => ({ id, name })),
          summary,
          summaryAr: summary.open ? `📋 ${countAr(summary.open, AR_COUNT.task)} مفتوحة${summary.overdue ? `، منها ${countAr(summary.overdue, AR_COUNT.task)} متأخرة` : ''}.` : '✨ لا مهام مفتوحة.',
          unreadable: data.unreadable,
        });
      },
    },
    {
      method: 'GET',
      path: '/api/tasks/summary',
      ...commander,
      handler: ({ res, query, session }) => {
        sendJson(res, 200, taskSummary(readTasks(tkOf(session)), todayOf(query)));
      },
    },
    {
      method: 'GET',
      path: '/api/tasks/achievements',
      ...commander,
      handler: ({ res, query, session }) => {
        const limit = Math.min(500, Math.max(1, Number(query.get('limit')) || 200));
        const data = readTasks(tkOf(session));
        const projects = projectsMap();
        const all = [...data.done.values()].sort((a, b) => b.completedAt.localeCompare(a.completedAt));
        sendJson(res, 200, {
          total: all.length,
          summaryAr: all.length ? `🏆 ${countAr(all.length, AR_COUNT.achievement)}.` : 'لا إنجازات بعد.',
          items: all.slice(0, limit).map((d) => ({ ...d, projectName: d.projectId ? projects.get(d.projectId) ?? d.projectId : '', goalTitle: d.goalId ? data.goals.get(d.goalId)?.title ?? '' : '', skillTitle: d.skillId ? data.growth.get(d.skillId)?.title ?? '' : '' })),
        });
      },
    },
    {
      method: 'POST',
      path: '/api/tasks/save',
      ...commander,
      handler: ({ res, body, session }) => {
        if (body.projectId && !projectsMap().has(String(body.projectId))) throw new HttpError(400, 'اختر مشروعاً من الرادار.');
        const t = run(() =>
          saveTask(tkOf(session), {
            id: body.id,
            title: body.title,
            notes: body.notes,
            status: body.status,
            priority: body.priority,
            important: body.important,
            start: body.start,
            due: body.due,
            recurrence: body.recurrence,
            waitingFor: body.waitingFor,
            projectId: body.projectId,
            goalId: body.goalId,
            skillId: body.skillId,
            decisionId: body.decisionId,
          })
        );
        sendJson(res, 200, { ok: true, task: t, messageAr: body.id ? '✅ حُفظت المهمة.' : '✅ أُضيفت المهمة.' });
      },
    },
    {
      method: 'POST',
      path: '/api/tasks/complete',
      ...commander,
      handler: ({ res, body, session }) => {
        const r = run(() => completeTask(tkOf(session), idOf(body.id, TASK_ID, 'المهمة')));
        emitTaskCompleted(r.task);
        sendJson(res, 200, {
          ok: true,
          task: r.task,
          messageAr: r.task.recurrence ? `🏆 أُنجزت، وموعدها التالي ${dayAr(r.task.due)}.` : '🏆 أُنجزت، وسُجّلت في سجل الإنجازات.',
        });
      },
    },
    {
      method: 'POST',
      path: '/api/tasks/reopen',
      ...commander,
      handler: ({ res, body, session }) => {
        const t = run(() => reopenTask(tkOf(session), idOf(body.id, TASK_ID, 'المهمة')));
        sendJson(res, 200, { ok: true, task: t, messageAr: '↩️ أُعيد فتح المهمة (وإنجازها السابق يبقى في السجل).' });
      },
    },
    {
      method: 'POST',
      path: '/api/tasks/status',
      ...commander,
      handler: ({ res, body, session }) => {
        const t = run(() => setTaskStatus(tkOf(session), idOf(body.id, TASK_ID, 'المهمة'), body.status));
        sendJson(res, 200, { ok: true, task: t });
      },
    },
    {
      method: 'POST',
      path: '/api/tasks/delete',
      ...commander,
      handler: ({ res, body, session }) => {
        tkOf(session);
        const removed = run(() => deleteTask(idOf(body.id, TASK_ID, 'المهمة')));
        if (!removed) throw new HttpError(404, 'المهمة غير موجودة.');
        sendJson(res, 200, { ok: true, messageAr: '🗑️ حُذفت المهمة (وإنجازاتها السابقة تبقى في السجل).' });
      },
    },
    {
      method: 'POST',
      path: '/api/goals/save',
      ...commander,
      handler: ({ res, body, session }) => {
        if (body.projectId && !projectsMap().has(String(body.projectId))) throw new HttpError(400, 'اختر مشروعاً من الرادار.');
        const g = run(() => saveGoal(tkOf(session), { id: body.id, title: body.title, notes: body.notes, level: body.level, period: body.period, parentId: body.parentId, projectId: body.projectId, skillId: body.skillId, status: body.status }));
        sendJson(res, 200, { ok: true, goal: g, messageAr: body.id ? '✅ حُفظ الهدف.' : '🎯 أُضيف الهدف.' });
      },
    },
    {
      method: 'POST',
      path: '/api/goals/delete',
      ...commander,
      handler: ({ res, body, session }) => {
        const removed = run(() => deleteGoal(tkOf(session), idOf(body.id, GOAL_ID, 'الهدف')));
        if (!removed) throw new HttpError(404, 'الهدف غير موجود.');
        sendJson(res, 200, { ok: true, messageAr: '🗑️ حُذف الهدف (ومهامه وأهدافه الفرعية تبقى بلا هدف).' });
      },
    },
    // ===================== 4.4.1: لوحة Kanban =====================
    {
      method: 'GET',
      path: '/api/tasks/board',
      ...commander,
      handler: ({ res, query, session }) => {
        const today = todayOf(query);
        const data = readTasks(tkOf(session));
        const projects = projectsMap();
        const project = query.get('project') || null;
        const cols = boardColumns(data, today, project);
        sendJson(res, 200, {
          today,
          doneDays: BOARD_DONE_DAYS,
          columns: BOARD_COLUMNS.map((c) => ({ id: c, labelAr: TASK_STATUS_LABELS_AR[c], tasks: cols[c].map((t) => taskView(data, t, today, projects)) })),
          projects: [...projects].map(([id, name]) => ({ id, name })),
        });
      },
    },
    {
      method: 'POST',
      path: '/api/tasks/move',
      ...commander,
      handler: ({ res, body, session }) => {
        const r = run(() => moveTask(tkOf(session), idOf(body.id, TASK_ID, 'المهمة'), body.to));
        if (r.completed) emitTaskCompleted(r.task);
        const messageAr = r.completed
          ? r.task.recurrence
            ? `🏆 أُنجزت، وعادت «للتنفيذ» بموعدها التالي ${dayAr(r.task.due)}.`
            : '🏆 أُنجزت، وسُجّلت في سجل الإنجازات.'
          : `↔️ نُقلت إلى «${TASK_STATUS_LABELS_AR[r.task.status]}».`;
        sendJson(res, 200, { ok: true, task: r.task, messageAr });
      },
    },
    // ===================== 4.4.1: التطور الشخصي =====================
    {
      method: 'GET',
      path: '/api/growth/state',
      ...commander,
      handler: ({ res, query, session }) => {
        const today = todayOf(query);
        const data = readTasks(tkOf(session));
        const nodes = [...data.growth.values()].sort((a, b) => a.title.localeCompare(b.title, 'ar'));
        const areas = nodes.filter((n) => n.kind === 'area');
        const skills = nodes.filter((n) => n.kind === 'skill').map((n) => growthView(data, n, today));
        const active = skills.filter((s) => s.status === 'active');
        const practiced = active.reduce((a, s) => a + Number(s.practice30), 0);
        const parts = [countAr(active.length, AR_COUNT.skill) + ' قيد التطوير'];
        if (areas.length) parts.unshift(countAr(areas.length, AR_COUNT.area));
        sendJson(res, 200, {
          areas: areas.map((a) => growthView(data, a, today)),
          skills,
          summaryAr: active.length
            ? `🌱 ${parts.join('، و')}. ${practiced ? `تمرّنت ${countAr(practiced, AR_COUNT.time)} في آخر 30 يوماً.` : 'لم تتمرّن بعد في آخر 30 يوماً: اربط مهمة بمهارة وأنجزها.'}`
            : '🌱 لا مهارات بعد. أضف مجال تعلّم ثم مهاراته، واربط بها المهام والأهداف.',
        });
      },
    },
    {
      method: 'POST',
      path: '/api/growth/save',
      ...commander,
      handler: ({ res, body, session }) => {
        const n = run(() =>
          saveGrowth(tkOf(session), { id: body.id, kind: body.kind, title: body.title, notes: body.notes, areaId: body.areaId, level: body.level, target: body.target, status: body.status })
        );
        sendJson(res, 200, { ok: true, node: n, messageAr: body.id ? '✅ حُفظت.' : n.kind === 'area' ? '🌱 أُضيف المجال.' : '🌱 أُضيفت المهارة.' });
      },
    },
    {
      method: 'POST',
      path: '/api/growth/delete',
      ...commander,
      handler: ({ res, body, session }) => {
        const removed = run(() => deleteGrowth(tkOf(session), idOf(body.id, GROWTH_ID, 'العقدة')));
        if (!removed) throw new HttpError(404, 'عقدة التطور غير موجودة.');
        sendJson(res, 200, { ok: true, messageAr: '🗑️ حُذفت (والمهام والأهداف والإنجازات المرتبطة تبقى بلا مهارة).' });
      },
    },
  ];
}

