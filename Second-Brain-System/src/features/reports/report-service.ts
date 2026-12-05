/**
 * ============================================================================
 * الملف: src/features/reports/report-service.ts
 * القسم: Features -> Reports (توليد التقارير وحفظها وجدولتها، الإصدار 4.7.0 — docs/12 القسم 4.2)
 * Hint بالعربي: - collectReportInputs: البيانات الفعلية من القرص (بجلسة القائد).
 *               - generateReport: يبني التقرير ويكتبه بالقالب الثابت، ويحفظه مشفّراً (يُزامَن)، واختيارياً نسخة نصية
 *                 في Obsidian/05-Reports (قرار القائد: «تُحفظ مشفّرة، واختيارياً في Obsidian»).
 *               - الجدولة (اختيارية لكل نوع، وضبطها واحد على الجهازين): اليومي بعد 8 صباحاً عن أمس، والأسبوعي عن الأسبوع
 *                 الماضي، والشهري عن الشهر الماضي. يُولَّد ما لم يُولَّد بعد، ثم تنبيه «📊 جاهز». لا ذكاء.
 * ============================================================================
 */

import * as path from 'node:path';
import { loadSystemConfig } from '../../core/config-manager.ts';
import { logSystemInfo } from '../../core/logger.ts';
import { ensureDirectoryExists, removePathSync, writeFileAtomic } from '../../shared/file-helpers.ts';
import { automationKey, backupAges, recordAlert } from '../automation/alerts-service.ts';
import { readKnowledgeGraph, resolveKnowledgeDir, deriveKnowledgeKey } from '../knowledge/knowledge-store.ts';
import { getSyncStatus } from '../sync/sync-service.ts';
import { readDeviceInfo } from '../sync/sync-context.ts';
import { readTasks, removeTaskRecord, resolveTasksDir, writeTaskValue } from '../tasks/task-store.ts';
import { localDay } from '../tasks/task-types.ts';
import type { UnlockedVault } from '../vault/vault-manager.ts';
import { buildReport, previousPeriodRef, reportIdFor, reportPeriod, type ReportInputs } from './report-builder.ts';
import { renderReportText } from './report-template.ts';
import { REPORT_ID, REPORT_KINDS, REPORT_KIND_LABELS_AR, validateReport, validateReportPrefs, type ReportKind, type ReportPrefs, type ReportRecord } from './report-types.ts';

/** ساعة التقرير المجدول (قرار القائد: يومي 8 صباحاً) */
export const SCHEDULE_HOUR = 8;
const DEFAULT_PREFS = (): ReportPrefs => ({ id: 'PF-reports', schedule: { daily: false, weekly: false, monthly: false }, obsidian: false, updatedAt: new Date(0).toISOString() });

export interface ReportDirs {
  tasks: string;
  knowledge: string;
  obsidian: string;
}

export function defaultReportDirs(): ReportDirs {
  return { tasks: resolveTasksDir(), knowledge: resolveKnowledgeDir(), obsidian: loadSystemConfig().paths.obsidianVaultDir };
}

function deviceName(): string {
  return readDeviceInfo(path.join(loadSystemConfig().paths.rootDir, 'Second-Brain-System', 'data'))?.deviceName ?? 'هذا الجهاز';
}

export function readReportPrefs(tk: Buffer, dir: string = resolveTasksDir()): ReportPrefs {
  const p = readTasks(tk, dir).prefs.get('PF-reports');
  return p && 'schedule' in p ? p : DEFAULT_PREFS();
}

export function saveReportPrefs(tk: Buffer, input: { schedule?: unknown; obsidian?: unknown }, dir: string = resolveTasksDir(), now: Date = new Date()): ReportPrefs {
  const cur = readReportPrefs(tk, dir);
  const s = input.schedule && typeof input.schedule === 'object' ? (input.schedule as Record<string, unknown>) : {};
  const next = validateReportPrefs({
    id: 'PF-reports',
    schedule: { daily: s.daily === undefined ? cur.schedule.daily : s.daily === true, weekly: s.weekly === undefined ? cur.schedule.weekly : s.weekly === true, monthly: s.monthly === undefined ? cur.schedule.monthly : s.monthly === true },
    obsidian: input.obsidian === undefined ? cur.obsidian : input.obsidian === true,
    updatedAt: now.toISOString(),
  });
  return writeTaskValue(tk, 'pref', next, dir) as ReportPrefs;
}

/** البيانات الفعلية للتقرير من القرص */
export function collectReportInputs(tk: Buffer, kk: Buffer, dirs: ReportDirs = defaultReportDirs(), now: number = Date.now()): ReportInputs {
  const config = loadSystemConfig();
  let devices: ReportInputs['devices'] = null;
  let syncConflicts: number | null = null;
  try {
    const st = getSyncStatus();
    if (st.enabled && st.ready) {
      devices = (st.devices ?? []).map((d) => ({ deviceName: d.deviceName, appVersion: d.appVersion, lastSeenAt: d.lastSeenAt }));
      syncConflicts = st.conflicts ?? 0;
    }
  } catch {
    // المزامنة غير متاحة: «لا توجد بيانات»
  }
  const { backupDays, drillDays } = backupAges(now);
  let decisions: ReportInputs['decisions'] = [];
  try {
    decisions = [...readKnowledgeGraph(kk, dirs.knowledge).nodes.values()].filter((n) => n.type === 'decision');
  } catch {
    decisions = [];
  }
  return {
    tasks: readTasks(tk, dirs.tasks),
    decisions,
    projects: config.watchedProjects.map((p) => ({ id: p.id, name: p.name, status: p.status ?? 'active', monthlyIncome: p.monthlyIncome })),
    devices,
    syncConflicts,
    backupAgeDays: backupDays,
    drillAgeDays: drillDays,
  };
}

function obsidianFile(r: ReportRecord, obsidianDir: string): string {
  return path.join(obsidianDir, '05-Reports', r.kind, `${r.from}.md`);
}

/**
 * Hint بالعربي: توليد تقرير وحفظه (يحلّ محل تقرير الفترة نفسها إن وُجد). المدخلات قابلة للحقن للاختبار.
 */
export function generateReport(
  tk: Buffer,
  kind: ReportKind,
  ref: string,
  opts: { inputs?: ReportInputs; kk?: Buffer; dirs?: ReportDirs; now?: Date; today?: string; device?: string } = {}
): ReportRecord {
  if (!(REPORT_KINDS as readonly string[]).includes(kind)) throw new Error('نوع التقرير: يومي، أو أسبوعي، أو شهري.');
  const dirs = opts.dirs ?? defaultReportDirs();
  const now = opts.now ?? new Date();
  const today = opts.today ?? localDay(now);
  const inputs = opts.inputs ?? collectReportInputs(tk, opts.kk ?? (() => { throw new Error('مفتاح المعرفة مطلوب.'); })(), dirs, now.getTime());
  const base = buildReport(kind, ref, inputs, today, now, opts.device ?? deviceName());
  const record = validateReport({ ...base, textAr: renderReportText(base), writtenBy: 'template' });
  const saved = writeTaskValue(tk, 'report', record, dirs.tasks) as ReportRecord;
  if (readReportPrefs(tk, dirs.tasks).obsidian) {
    const file = obsidianFile(saved, dirs.obsidian);
    ensureDirectoryExists(path.dirname(file));
    writeFileAtomic(file, saved.textAr + '\n');
  }
  return saved;
}

export function listReports(tk: Buffer, dir: string = resolveTasksDir()): ReportRecord[] {
  return [...readTasks(tk, dir).reports.values()].sort((a, b) => b.from.localeCompare(a.from) || a.kind.localeCompare(b.kind));
}

export function deleteReport(tk: Buffer, id: string, dirs: ReportDirs = defaultReportDirs()): boolean {
  if (!REPORT_ID.test(id)) throw new Error('معرّف التقرير غير صالح.');
  const r = readTasks(tk, dirs.tasks).reports.get(id);
  if (!r) return false;
  const file = obsidianFile(r, dirs.obsidian);
  removePathSync(file, { force: true });
  return removeTaskRecord('report', id, dirs.tasks);
}

/**
 * Hint بالعربي: التقارير المجدولة المستحقة الآن ولم تُولَّد بعد (بعد الساعة 8 بتوقيت الجهاز): أمس، والأسبوع الماضي،
 *               والشهر الماضي، لكل نوع مفعّل.
 */
export function dueScheduledReports(prefs: ReportPrefs, existing: Set<string>, now: Date): Array<{ kind: ReportKind; ref: string }> {
  if (now.getHours() < SCHEDULE_HOUR) return [];
  const today = localDay(now);
  const out: Array<{ kind: ReportKind; ref: string }> = [];
  for (const kind of REPORT_KINDS) {
    if (!prefs.schedule[kind]) continue;
    const ref = previousPeriodRef(kind, today);
    if (!existing.has(reportIdFor(kind, reportPeriod(kind, ref).from))) out.push({ kind, ref });
  }
  return out;
}

/** دورة الجدولة الواحدة: يولّد المستحق وينبّه به. يُرجع ما وُلّد */
export function runReportSchedule(tk: Buffer, kk: Buffer, dirs: ReportDirs = defaultReportDirs(), now: Date = new Date()): ReportRecord[] {
  const prefs = readReportPrefs(tk, dirs.tasks);
  const existing = new Set(listReports(tk, dirs.tasks).map((r) => r.id));
  const made: ReportRecord[] = [];
  for (const d of dueScheduledReports(prefs, existing, now)) {
    const r = generateReport(tk, d.kind, d.ref, { kk, dirs, now });
    made.push(r);
    recordAlert(
      tk,
      { ruleId: 'report-ready', event: 'report.ready', level: 'suggest', severity: 'info', titleAr: d.kind === 'daily' ? '📊 تقرير أمس جاهز' : `📊 التقرير ${REPORT_KIND_LABELS_AR[d.kind]} جاهز`, bodyAr: r.labelAr, link: { view: 'reports', id: r.id }, action: null, dedupeKey: `report:${r.id}` },
      dirs.tasks,
      now
    );
  }
  return made;
}

/** تشغيل الجدولة مع الخادم: كل 10 دقائق، بجلسة القائد وحدها */
export function startReportScheduler(getVault: () => UnlockedVault | null): { stop: () => void } {
  const tick = () => {
    const vault = getVault();
    const tk = automationKey(vault);
    if (!tk || !vault?.dataKey) return;
    try {
      const made = runReportSchedule(tk, deriveKnowledgeKey(vault.dataKey));
      if (made.length) logSystemInfo('Reports', `تقارير مجدولة: ${made.map((r) => r.id).join('، ')}`);
    } catch (err) {
      logSystemInfo('Reports', `تعذر توليد تقرير مجدول: ${err instanceof Error ? err.message : String(err)}`);
    }
  };
  const first = setTimeout(tick, 4 * 60 * 1000);
  const timer = setInterval(tick, 10 * 60 * 1000);
  first.unref();
  timer.unref();
  return {
    stop: () => {
      clearTimeout(first);
      clearInterval(timer);
    },
  };
}
