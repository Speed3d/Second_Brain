/**
 * ============================================================================
 * الملف: src/features/tasks/task-store.ts
 * القسم: Features -> Tasks (التخزين المشفّر، الإصدار 4.4.0)
 * Hint بالعربي: كل مهمة وهدف وإنجاز وعقدة تطور (4.4.1) ملف مستقل مختوم بمفتاح المهام (TK):
 *                 data/tasks/{tasks,goals,done,growth,inbox}/<id>.enc.json   (inbox: صندوق الوارد، 4.5.0)
 *               TK = HKDF-SHA256(KK, 'second-brain/tasks/v1'): مشتق من مفتاح المعرفة، فالجهازان يحصلان عليه نفسه
 *               بلا مزامنة له، ومفصول تشفيرياً عن المعرفة. والملف لا يكشف عنواناً ولا حالة بلا المفتاح.
 *               تُزامَن بالمحتوى المنطقي (task:task/<id> و task:goal/<id> و task:done/<id> و task:growth/<id> و task:inbox/<id>)، وتدخل النسخة الكاملة.
 * ============================================================================
 */

import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { SealedData } from '../../shared/types.ts';
import { openWithKey, sealWithKey } from '../../core/crypto-engine.ts';
import { loadSystemConfig } from '../../core/config-manager.ts';
import { ensureDirectoryExists, removePathSync, writeFileAtomic } from '../../shared/file-helpers.ts';
import { validateDone, validateGoal, validateGrowth, validateTask, type DoneRecord, type GoalRecord, type GrowthRecord, type TaskRecord } from './task-types.ts';
import { validateInbox, type InboxItem } from '../inbox/inbox-types.ts';
import { validateAlert, validatePrefs, type AlertRecord, type AutomationPrefs } from '../automation/alert-types.ts';
import { validateReport, validateReportPrefs, type ReportPrefs, type ReportRecord } from '../reports/report-types.ts';
import { validateAnalysis, type AnalysisRecord } from '../agents/agent-types.ts';

const TK_INFO = Buffer.from('second-brain/tasks/v1');
const FILE_FORMAT = 'second-brain-tasks';

// 4.6.0: alert تنبيهات الأتمتة، و pref تفضيلات القواعد (تُزامَن)
// 4.7.0: report التقارير (معرّف حتمي بالنوع والفترة)
// 4.8.0: analysis التحليل الشامل للوكلاء (معرّف عشوائي لكل تشغيل)
export type TaskRecordKind = 'task' | 'goal' | 'done' | 'growth' | 'inbox' | 'alert' | 'pref' | 'report' | 'analysis';
export const TASK_RECORD_KINDS: readonly TaskRecordKind[] = ['task', 'goal', 'done', 'growth', 'inbox', 'alert', 'pref', 'report', 'analysis'];
const SUBDIR: Record<TaskRecordKind, string> = { task: 'tasks', goal: 'goals', done: 'done', growth: 'growth', inbox: 'inbox', alert: 'alerts', pref: 'prefs', report: 'reports', analysis: 'analyses' };
const PREFIX: Record<TaskRecordKind, string> = { task: 'TS-', goal: 'GL-', done: 'AC-', growth: 'GR-', inbox: 'IN-', alert: 'AL-', pref: 'PF-', report: 'RP-', analysis: 'AN-' };
export const TASK_FILE = /^(TS-[a-f0-9]{12}|GL-[a-f0-9]{12}|AC-[a-f0-9]{16}|GR-[a-f0-9]{12}|IN-[a-f0-9]{12}|AL-[a-f0-9]{12}|PF-[a-z]{2,20}|RP-(?:daily|weekly|monthly)-\d{4}-\d{2}-\d{2}|AN-[a-f0-9]{12})\.enc\.json$/;

type TaskValue = TaskRecord | GoalRecord | DoneRecord | GrowthRecord | InboxItem | AlertRecord | AutomationPrefs | ReportPrefs | ReportRecord | AnalysisRecord;

interface TaskFile {
  format: typeof FILE_FORMAT;
  version: 1;
  sealed: SealedData;
}

export interface TaskData {
  tasks: Map<string, TaskRecord>;
  goals: Map<string, GoalRecord>;
  done: Map<string, DoneRecord>;
  growth: Map<string, GrowthRecord>;
  inbox: Map<string, InboxItem>;
  alerts: Map<string, AlertRecord>;
  prefs: Map<string, AutomationPrefs | ReportPrefs>;
  reports: Map<string, ReportRecord>;
  analyses: Map<string, AnalysisRecord>;
  unreadable: number;
}

/**
 * Hint بالعربي: اشتقاق مفتاح المهام من مفتاح المعرفة (32 بايت).
 */
export function deriveTaskKey(kk: Buffer): Buffer {
  if (!Buffer.isBuffer(kk) || kk.length !== 32) throw new Error('المهام تحتاج فتح الخزنة بكلمة المرور الرئيسية أو البصمة.');
  return Buffer.from(crypto.hkdfSync('sha256', kk, Buffer.alloc(0), TK_INFO, 32));
}

export function resolveTasksDir(): string {
  return path.join(loadSystemConfig().paths.rootDir, 'Second-Brain-System', 'data', 'tasks');
}

function fileFor(dir: string, kind: TaskRecordKind, id: string): string {
  const name = `${id}.enc.json`;
  if (!TASK_FILE.test(name) || !id.startsWith(PREFIX[kind])) throw new Error('معرّف سجل المهام غير صالح.');
  return path.join(dir, SUBDIR[kind], name);
}

export function validateTaskValue(kind: TaskRecordKind, value: unknown): TaskValue {
  if (kind === 'task') return validateTask(value);
  if (kind === 'goal') return validateGoal(value);
  if (kind === 'growth') return validateGrowth(value);
  if (kind === 'inbox') return validateInbox(value);
  if (kind === 'alert') return validateAlert(value);
  // تفضيلات التقارير سجل «pref» بمعرّفها الخاص، وما سواه تفضيلات القواعد
  if (kind === 'pref') return (value as { id?: unknown })?.id === 'PF-reports' ? validateReportPrefs(value) : validatePrefs(value);
  if (kind === 'report') return validateReport(value);
  if (kind === 'analysis') return validateAnalysis(value);
  return validateDone(value);
}

export function sealTaskRecord(tk: Buffer, value: TaskValue): string {
  const file: TaskFile = { format: FILE_FORMAT, version: 1, sealed: sealWithKey(JSON.stringify(value), tk) };
  return JSON.stringify(file);
}

export function openTaskRecord(tk: Buffer, kind: TaskRecordKind, raw: string | Buffer): TaskValue {
  const file = JSON.parse(raw.toString()) as Partial<TaskFile>;
  if (file.format !== FILE_FORMAT || file.version !== 1 || !file.sealed) throw new Error('ملف مهام بصيغة غير معروفة.');
  return validateTaskValue(kind, JSON.parse(openWithKey(file.sealed, tk).toString('utf8')));
}

/**
 * Hint بالعربي: كتابة سجل بعد التحقق منه (كتابة ذرّية).
 */
export function writeTaskValue<T extends TaskValue>(tk: Buffer, kind: TaskRecordKind, value: T, dir: string = resolveTasksDir()): T {
  const clean = validateTaskValue(kind, value) as T;
  const file = fileFor(dir, kind, clean.id);
  ensureDirectoryExists(path.dirname(file));
  writeFileAtomic(file, sealTaskRecord(tk, clean));
  return clean;
}

export function removeTaskRecord(kind: TaskRecordKind, id: string, dir: string = resolveTasksDir()): boolean {
  const file = fileFor(dir, kind, id);
  if (!fs.existsSync(file)) return false;
  removePathSync(file, { force: true });
  return true;
}

export function listTaskFiles(dir: string = resolveTasksDir()): Array<{ kind: TaskRecordKind; id: string; file: string }> {
  const out: Array<{ kind: TaskRecordKind; id: string; file: string }> = [];
  for (const kind of TASK_RECORD_KINDS) {
    const sub = path.join(dir, SUBDIR[kind]);
    if (!fs.existsSync(sub)) continue;
    for (const name of fs.readdirSync(sub)) {
      if (!TASK_FILE.test(name)) continue;
      const id = name.slice(0, -'.enc.json'.length);
      if (!id.startsWith(PREFIX[kind])) continue;
      out.push({ kind, id, file: path.join(sub, name) });
    }
  }
  return out;
}

/**
 * Hint بالعربي: قراءة المهام كلها بمفتاحها. ملف لا يُفتح يُعدّ ولا يُسقط القراءة.
 */
export function readTasks(tk: Buffer, dir: string = resolveTasksDir()): TaskData {
  const data: TaskData = { tasks: new Map(), goals: new Map(), done: new Map(), growth: new Map(), inbox: new Map(), alerts: new Map(), prefs: new Map(), reports: new Map(), analyses: new Map(), unreadable: 0 };
  for (const f of listTaskFiles(dir)) {
    try {
      const value = openTaskRecord(tk, f.kind, fs.readFileSync(f.file));
      if (value.id !== f.id) throw new Error('اسم الملف لا يطابق المعرّف');
      if (f.kind === 'task') data.tasks.set(value.id, value as TaskRecord);
      else if (f.kind === 'goal') data.goals.set(value.id, value as GoalRecord);
      else if (f.kind === 'growth') data.growth.set(value.id, value as GrowthRecord);
      else if (f.kind === 'inbox') data.inbox.set(value.id, value as InboxItem);
      else if (f.kind === 'alert') data.alerts.set(value.id, value as AlertRecord);
      else if (f.kind === 'pref') data.prefs.set(value.id, value as AutomationPrefs | ReportPrefs);
      else if (f.kind === 'report') data.reports.set(value.id, value as ReportRecord);
      else if (f.kind === 'analysis') data.analyses.set(value.id, value as AnalysisRecord);
      else data.done.set(value.id, value as DoneRecord);
    } catch {
      data.unreadable += 1;
    }
  }
  return data;
}
