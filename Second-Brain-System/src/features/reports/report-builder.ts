/**
 * ============================================================================
 * الملف: src/features/reports/report-builder.ts
 * القسم: Features -> Reports (بناء التقرير، الإصدار 4.7.0 — docs/11 الموضوع 4، و docs/12 القسم 4.2)
 * Hint بالعربي: حساب بحت من البيانات الفعلية (لا ذكاء): كل رقم له مصدر، وما لا بيانات عنه يُكتب صراحة.
 *               - collectReportInputs: يجمع البيانات من القرص (المهام، والإنجازات، والأهداف، والوارد، والتنبيهات،
 *                 والمعرفة، والمشاريع، والمزامنة، والنسخ).
 *               - buildReport: يبني الأقسام حسب النوع (يومي، وأسبوعي، وشهري) من المدخلات وحدها (قابل للاختبار بأي يوم).
 *               - reportPeriod: الفترة: اليومي يوم واحد، والأسبوعي من الأحد، والشهري الشهر الميلادي.
 * ============================================================================
 */

import type { AlertRecord } from '../automation/alert-types.ts';
import type { InboxItem } from '../inbox/inbox-types.ts';
import type { KnowledgeNode } from '../knowledge/knowledge-types.ts';
import { goalProgress } from '../tasks/task-service.ts';
import type { TaskData } from '../tasks/task-store.ts';
import { addDays, weekdayOf, type DoneRecord, type TaskRecord } from '../tasks/task-types.ts';
import { REPORT_KIND_LABELS_AR, type ReportFigure, type ReportKind, type ReportRecord, type ReportSection } from './report-types.ts';

export interface ReportInputs {
  tasks: TaskData;
  decisions: KnowledgeNode[];
  projects: Array<{ id: string; name: string; status: string; monthlyIncome: string }>;
  devices: Array<{ deviceName: string; appVersion?: string; lastSeenAt?: string }> | null;
  syncConflicts: number | null;
  backupAgeDays: number | null;
  drillAgeDays: number | null;
}

const MONTHS_AR = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];
const WEEKDAYS_AR = ['الأحد', 'الإثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];

export function dayLabelAr(day: string): string {
  const [y, m, d] = day.split('-').map(Number);
  return `${WEEKDAYS_AR[weekdayOf(day)]} ${d} ${MONTHS_AR[m - 1]} ${y}`;
}

/** الفترة التي تحوي اليوم ref: يومه، أو أسبوعه (الأحد – السبت)، أو شهره */
export function reportPeriod(kind: ReportKind, ref: string): { from: string; to: string; labelAr: string } {
  if (kind === 'daily') return { from: ref, to: ref, labelAr: dayLabelAr(ref) };
  if (kind === 'weekly') {
    const from = addDays(ref, -weekdayOf(ref));
    const to = addDays(from, 6);
    return { from, to, labelAr: `أسبوع ${dayLabelAr(from)} – ${dayLabelAr(to)}` };
  }
  const [y, m] = ref.split('-').map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const p = (n: number) => String(n).padStart(2, '0');
  return { from: `${y}-${p(m)}-01`, to: `${y}-${p(m)}-${p(last)}`, labelAr: `${MONTHS_AR[m - 1]} ${y}` };
}

/** الفترة المكتملة السابقة (للجدولة): أمس، أو الأسبوع الماضي، أو الشهر الماضي */
export function previousPeriodRef(kind: ReportKind, today: string): string {
  if (kind === 'daily') return addDays(today, -1);
  if (kind === 'weekly') return addDays(today, -weekdayOf(today) - 1);
  return addDays(`${today.slice(0, 7)}-01`, -1);
}

export function reportIdFor(kind: ReportKind, from: string): string {
  return `RP-${kind}-${from}`;
}

/** هل الوقت (ISO) داخل الفترة بأيامها، بتوقيت الجهاز */
function inPeriod(iso: string | null | undefined, from: string, to: string): boolean {
  if (!iso) return false;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return false;
  const p = (n: number) => String(n).padStart(2, '0');
  const day = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  return day >= from && day <= to;
}

const fig = (key: string, labelAr: string, value: number, sourceAr: string): ReportFigure => ({ key, labelAr, value, sourceAr });
const SRC = {
  done: 'سجل الإنجازات',
  tasks: 'المهام',
  goals: 'الأهداف',
  inbox: 'صندوق الوارد',
  alerts: 'مركز التنبيهات',
  knowledge: 'المعرفة (القرارات)',
  projects: 'رادار المشاريع',
  sync: 'المزامنة',
  backup: 'النسخ الاحتياطية',
};

function doneIn(t: TaskData, from: string, to: string): DoneRecord[] {
  return [...t.done.values()].filter((d) => inPeriod(d.completedAt, from, to)).sort((a, b) => a.completedAt.localeCompare(b.completedAt));
}

function openTasks(t: TaskData): TaskRecord[] {
  return [...t.tasks.values()].filter((x) => x.status !== 'done');
}

function projectName(inputs: ReportInputs, id: string | null): string {
  if (!id) return '';
  return inputs.projects.find((p) => p.id === id)?.name ?? id;
}

function alertsIn(t: TaskData, from: string, to: string, ruleId?: string): AlertRecord[] {
  return [...t.alerts.values()].filter((a) => inPeriod(a.updatedAt, from, to) && (!ruleId || a.ruleId === ruleId));
}

function doneSection(inputs: ReportInputs, from: string, to: string, titleAr: string, limit: number): ReportSection {
  const done = doneIn(inputs.tasks, from, to);
  const lines = done.slice(-limit).map((d) => `✅ ${d.title}${d.projectId ? ` — ${projectName(inputs, d.projectId)}` : ''}${d.recurring ? ' (متكررة)' : ''}`);
  return {
    id: 'done',
    titleAr,
    figures: [fig('done', 'مهام أُنجزت', done.length, SRC.done), fig('recurring', 'منها متكررة', done.filter((d) => d.recurring).length, SRC.done)],
    lines,
    missingAr: done.length ? [] : ['لا إنجازات مسجّلة في هذه الفترة.'],
  };
}

function changesSection(inputs: ReportInputs, from: string, to: string): ReportSection {
  const changed = alertsIn(inputs.tasks, from, to, 'project-changed');
  const byProject = new Map<string, number>();
  for (const a of changed) {
    const id = a.link?.id ?? '';
    byProject.set(id, (byProject.get(id) ?? 0) + a.count);
  }
  return {
    id: 'changes',
    titleAr: '🔄 ما تغيّر في المشاريع',
    figures: [fig('projectsChanged', 'مشاريع تغيّرت', byProject.size, SRC.alerts)],
    lines: [...byProject].map(([id, n]) => `🔄 ${projectName(inputs, id) || id} — التغييرات المرصودة: ${n}`),
    missingAr: byProject.size ? [] : ['لم يرصد المراقب تغييراً في المشاريع في هذه الفترة.'],
  };
}

function attentionSection(inputs: ReportInputs, today: string): ReportSection {
  const open = openTasks(inputs.tasks);
  const overdue = open.filter((t) => t.due && t.due < today);
  const dueToday = open.filter((t) => t.due === today);
  const inboxNew = [...inputs.tasks.inbox.values()].filter((i: InboxItem) => i.status === 'new').length;
  const important = [...inputs.tasks.alerts.values()].filter((a) => a.status === 'unread' && a.severity !== 'info');
  const figures = [
    fig('overdue', 'مهام متأخرة', overdue.length, SRC.tasks),
    fig('dueToday', 'مهام موعدها اليوم', dueToday.length, SRC.tasks),
    fig('inboxNew', 'في الوارد بلا مكان', inboxNew, SRC.inbox),
    fig('importantAlerts', 'تنبيهات مهمة غير مقروءة', important.length, SRC.alerts),
  ];
  const missing: string[] = [];
  if (inputs.syncConflicts === null) missing.push('لا توجد بيانات عن المزامنة (غير مفعّلة على هذا الجهاز).');
  else figures.push(fig('syncConflicts', 'تعارضات مزامنة تنتظر قرارك', inputs.syncConflicts, SRC.sync));
  if (inputs.backupAgeDays === null) missing.push('لا توجد نسخة احتياطية مشفّرة بعد.');
  else figures.push(fig('backupAge', 'عمر آخر نسخة احتياطية بالأيام', inputs.backupAgeDays, SRC.backup));
  const lines = [
    ...overdue.slice(0, 10).map((t) => `⏰ ${t.title} (كان موعدها ${t.due})${t.projectId ? ` — ${projectName(inputs, t.projectId)}` : ''}`),
    ...important.slice(0, 5).map((a) => `🔔 ${a.titleAr}`),
  ];
  return { id: 'attention', titleAr: '⚠️ ما يحتاج اهتمامك', figures, lines, missingAr: missing };
}

function decisionsSection(inputs: ReportInputs, from: string, to: string): ReportSection {
  const list = inputs.decisions.filter((n) => n.type === 'decision' && inPeriod(n.createdAt, from, to));
  return {
    id: 'decisions',
    titleAr: '🗳️ القرارات الجديدة',
    figures: [fig('decisions', 'قرارات جديدة', list.length, SRC.knowledge)],
    lines: list.slice(0, 15).map((n) => `🗳️ ${n.title}${n.projectId ? ` — ${projectName(inputs, n.projectId)}` : ''}`),
    missingAr: list.length ? [] : ['لا قرارات جديدة مسجّلة في المعرفة في هذه الفترة.'],
  };
}

function projectsProgressSection(inputs: ReportInputs, from: string, to: string): ReportSection {
  const done = doneIn(inputs.tasks, from, to);
  const open = openTasks(inputs.tasks);
  const statusAr: Record<string, string> = { active: '🟢', paused: '⏸️', completed: '✅' };
  const lines = inputs.projects.map((p) => {
    const d = done.filter((x) => x.projectId === p.id).length;
    const o = open.filter((x) => x.projectId === p.id).length;
    return `${statusAr[p.status] ?? '🟢'} ${p.name}: أُنجز ${d}، ومفتوح ${o}`;
  });
  return {
    id: 'progress',
    titleAr: '📈 تقدّم المشاريع',
    figures: [
      fig('projects', 'مشاريع في الرادار', inputs.projects.length, SRC.projects),
      fig('projectsActive', 'منها نشطة', inputs.projects.filter((p) => p.status === 'active').length, SRC.projects),
    ],
    lines,
    missingAr: inputs.projects.length ? [] : ['لا مشاريع في الرادار.'],
  };
}

function tasksWeekSection(inputs: ReportInputs, from: string, to: string, today: string): ReportSection {
  const done = doneIn(inputs.tasks, from, to);
  const added = [...inputs.tasks.tasks.values()].filter((t) => inPeriod(t.createdAt, from, to));
  const overdue = openTasks(inputs.tasks).filter((t) => t.due && t.due < today);
  return {
    id: 'tasks',
    titleAr: '✅ المهام',
    figures: [fig('done', 'أُنجزت', done.length, SRC.done), fig('added', 'أُضيفت', added.length, SRC.tasks), fig('overdue', 'متأخرة الآن', overdue.length, SRC.tasks)],
    lines: overdue.slice(0, 10).map((t) => `⏰ ${t.title} (كان موعدها ${t.due})`),
    missingAr: [],
  };
}

function problemsSection(inputs: ReportInputs, from: string, to: string): ReportSection {
  const open = [...inputs.tasks.alerts.values()].filter((a) => a.status === 'unread' && a.severity !== 'info');
  const syncFails = alertsIn(inputs.tasks, from, to, 'sync-failed').reduce((n, a) => n + a.count, 0);
  const secrets = alertsIn(inputs.tasks, from, to, 'secret-found').length;
  return {
    id: 'problems',
    titleAr: '🚧 المشكلات المفتوحة',
    figures: [fig('openProblems', 'تنبيهات مهمة لم تُقرأ', open.length, SRC.alerts), fig('syncFails', 'مرات فشل المزامنة أو تعارضها', syncFails, SRC.alerts), fig('secrets', 'تنبيهات ملفات حساسة', secrets, SRC.alerts)],
    lines: open.slice(0, 10).map((a) => `🔔 ${a.titleAr}${a.deviceName ? ` (${a.deviceName})` : ''}`),
    missingAr: open.length ? [] : ['لا مشكلات مفتوحة.'],
  };
}

function devicesSection(inputs: ReportInputs): ReportSection {
  const figures: ReportFigure[] = [];
  const missing: string[] = [];
  const lines: string[] = [];
  if (inputs.devices === null) missing.push('لا توجد بيانات عن الأجهزة (المزامنة غير مفعّلة على هذا الجهاز).');
  else {
    figures.push(fig('devices', 'أجهزة متزامنة', inputs.devices.length, SRC.sync));
    for (const d of inputs.devices) lines.push(`🖥️ ${d.deviceName}: الإصدار ${d.appVersion ?? 'غير معروف'}، وآخر ظهور ${d.lastSeenAt ? d.lastSeenAt.slice(0, 16).replace('T', ' ') : 'غير معروف'}`);
  }
  if (inputs.backupAgeDays === null) missing.push('لا توجد نسخة احتياطية مشفّرة بعد.');
  else figures.push(fig('backupAge', 'عمر آخر نسخة احتياطية بالأيام', inputs.backupAgeDays, SRC.backup));
  if (inputs.drillAgeDays === null) missing.push('لم يُجرَ تمرين استعادة بعد.');
  else figures.push(fig('drillAge', 'أيام منذ آخر تمرين استعادة', inputs.drillAgeDays, SRC.backup));
  return { id: 'devices', titleAr: '🖥️ الأجهزة والنسخ الاحتياطية', figures, lines, missingAr: missing };
}

function growthSection(inputs: ReportInputs, from: string, to: string): ReportSection {
  const done = doneIn(inputs.tasks, from, to);
  const month = from.slice(0, 7);
  const goals = [...inputs.tasks.goals.values()].filter((g) => g.level === 'month' && g.period === month);
  const lines = goals.map((g) => `🎯 ${g.title}: ${goalProgress(inputs.tasks, g.id)}%`);
  return {
    id: 'growth',
    titleAr: '🌱 نمو المشاريع والأهداف',
    figures: [
      fig('done', 'مهام أُنجزت هذا الشهر', done.length, SRC.done),
      fig('projectsCompleted', 'مشاريع مكتملة', inputs.projects.filter((p) => p.status === 'completed').length, SRC.projects),
      fig('monthGoals', 'أهداف هذا الشهر', goals.length, SRC.goals),
    ],
    lines,
    missingAr: goals.length ? [] : ['لا أهداف شهرية مسجّلة لهذا الشهر.'],
  };
}

function incomeSection(inputs: ReportInputs): ReportSection {
  return {
    id: 'income',
    titleAr: '💰 الدخل المسجّل',
    figures: [],
    lines: inputs.projects.map((p) => `💰 ${p.name}: ${p.monthlyIncome || 'غير محدد بعد'}`),
    // قرار القائد (docs/11): إلى أن تُبنى الإدارة المالية يُكتب هذا صراحة
    missingAr: ['المصروفات غير مسجلة بعد.', 'الدخل نص مسجّل لكل مشروع كما كتبته، لا رقماً يُجمع.'],
  };
}

function stalledSection(inputs: ReportInputs, from: string, to: string): ReportSection {
  const done = doneIn(inputs.tasks, from, to);
  const changed = new Set(alertsIn(inputs.tasks, from, to, 'project-changed').map((a) => a.link?.id ?? ''));
  const paused = inputs.projects.filter((p) => p.status === 'paused');
  const quiet = inputs.projects.filter((p) => p.status === 'active' && !changed.has(p.id) && !done.some((d) => d.projectId === p.id));
  return {
    id: 'stalled',
    titleAr: '⏸️ المشاريع المتوقفة والهادئة',
    figures: [fig('paused', 'متوقفة', paused.length, SRC.projects), fig('quiet', 'نشطة بلا نشاط مسجّل هذا الشهر', quiet.length, SRC.alerts)],
    lines: [...paused.map((p) => `⏸️ ${p.name} (متوقف)`), ...quiet.map((p) => `💤 ${p.name} (بلا تغيير مرصود ولا مهمة منجزة)`)],
    missingAr: [],
  };
}

/** توصيات بقواعد ثابتة من الأرقام نفسها (لا ذكاء) */
function recommendationsSection(inputs: ReportInputs, today: string, from: string, to: string): ReportSection {
  const lines: string[] = [];
  const overdue = openTasks(inputs.tasks).filter((t) => t.due && t.due < today).length;
  if (overdue) lines.push(`أنهِ أو أعد جدولة المهام المتأخرة (${overdue}).`);
  if (inputs.backupAgeDays === null || inputs.backupAgeDays > 7) lines.push('أنشئ نسخة احتياطية مشفّرة جديدة.');
  if (inputs.drillAgeDays === null || inputs.drillAgeDays > 30) lines.push('أجرِ تمرين استعادة على أحدث نسخة.');
  const paused = inputs.projects.filter((p) => p.status === 'paused').length;
  if (paused) lines.push(`قرّر مصير المشاريع المتوقفة (${paused}): استئناف، أو إغلاق.`);
  const inboxNew = [...inputs.tasks.inbox.values()].filter((i) => i.status === 'new').length;
  if (inboxNew) lines.push(`أفرغ صندوق الوارد (${inboxNew}).`);
  const month = from.slice(0, 7);
  const weak = [...inputs.tasks.goals.values()].filter((g) => g.level === 'month' && g.period === month && g.status === 'active' && goalProgress(inputs.tasks, g.id) < 50);
  if (weak.length) lines.push(`أهداف الشهر تحت 50% (${weak.length}): راجع مهامها أو انقلها للشهر القادم.`);
  void to;
  return { id: 'recommendations', titleAr: '💡 توصيات الشهر القادم', figures: [], lines, missingAr: lines.length ? [] : ['لا توصيات: كل شيء على ما يرام.'] };
}

/**
 * Hint بالعربي: بناء تقرير من المدخلات (بلا قرص). today يحدد «المتأخر الآن».
 */
export function buildReport(kind: ReportKind, ref: string, inputs: ReportInputs, today: string, now: Date, deviceName: string): Omit<ReportRecord, 'textAr' | 'writtenBy'> {
  const { from, to, labelAr } = reportPeriod(kind, ref);
  let sections: ReportSection[];
  if (kind === 'daily') sections = [doneSection(inputs, from, to, '✅ ما أُنجز', 30), changesSection(inputs, from, to), attentionSection(inputs, today)];
  else if (kind === 'weekly') sections = [projectsProgressSection(inputs, from, to), tasksWeekSection(inputs, from, to, today), decisionsSection(inputs, from, to), problemsSection(inputs, from, to), devicesSection(inputs)];
  else sections = [growthSection(inputs, from, to), incomeSection(inputs), doneSection(inputs, from, to, '🏆 الإنجازات', 20), stalledSection(inputs, from, to), recommendationsSection(inputs, today, from, to)];
  return { id: reportIdFor(kind, from), kind, from, to, labelAr: `التقرير ${REPORT_KIND_LABELS_AR[kind]} — ${labelAr}`, sections, generatedAt: now.toISOString(), deviceName };
}
