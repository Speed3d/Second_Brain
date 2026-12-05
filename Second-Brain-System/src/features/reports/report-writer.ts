/**
 * ============================================================================
 * الملف: src/features/reports/report-writer.ts
 * القسم: Features -> Reports («✨ صغ التقرير بالذكاء»، الإصدار 4.7.1 — docs/12 القسم 4.2)
 * Hint بالعربي: الذكاء يصوغ النص فقط، والأرقام من الكود (قرار القائد):
 *               1. يُرسل نص القالب الثابت (منقّى، وداخل وسم البيانات غير الموثوقة) مع تعليمات: بلا أرقام جديدة، وبالأرقام لا بالحروف.
 *               2. حارس الأرقام: كل رقم في الرد موجود في التقرير، وإلا تُعاد الصياغة مرة مع ذكر الأرقام الغريبة.
 *               3. إن فشلت الثانية أيضاً يبقى القالب الثابت، ولا يُحفظ نص الذكاء أبداً.
 *               يعمل بضغطة القائد وحدها (لا ذكاء تلقائياً)، ومزوّده يُختار لكل جهاز (reports.aiProvider).
 * ============================================================================
 */

import * as path from 'node:path';
import { readRawSettings, updateSystemSettings } from '../../core/config-manager.ts';
import { redactSecrets } from '../../shared/secret-redaction.ts';
import { ensureDirectoryExists, writeFileAtomic } from '../../shared/file-helpers.ts';
import { UNTRUSTED_RULE_AR, wrapUntrusted } from '../assistant/untrusted-content.ts';
import type { ExtractionChat, ExtractionProviderChoice } from '../knowledge/extraction-service.ts';
import { readTasks, writeTaskValue } from '../tasks/task-store.ts';
import { allowedNumbers, guardNumbers } from './number-guard.ts';
import { defaultReportDirs, readReportPrefs, type ReportDirs } from './report-service.ts';
import { renderReportText } from './report-template.ts';
import { REPORT_ID, validateReport, type ReportRecord } from './report-types.ts';

export class ReportWriterError extends Error {}

const CHOICES: ExtractionProviderChoice[] = ['auto', 'claude-cli', 'claude', 'gemini', 'ollama'];
const MAX_ATTEMPTS = 2;

export function getReportsAiProvider(): ExtractionProviderChoice {
  try {
    const v = (readRawSettings() as { reports?: { aiProvider?: unknown } }).reports?.aiProvider;
    return CHOICES.includes(v as ExtractionProviderChoice) ? (v as ExtractionProviderChoice) : 'auto';
  } catch {
    return 'auto';
  }
}

export function setReportsAiProvider(choice: unknown): ExtractionProviderChoice {
  if (!CHOICES.includes(choice as ExtractionProviderChoice)) throw new ReportWriterError('المزوّد غير معروف.');
  const raw = readRawSettings() as { reports?: Record<string, unknown> };
  updateSystemSettings({ reports: { ...(raw.reports ?? {}), aiProvider: choice } });
  return choice as ExtractionProviderChoice;
}

export function buildWriteRequest(templateText: string, rejected: string[] = []): { system: string; user: string } {
  const system = `أنت تعيد صياغة تقرير القائد بالعربية الفصحى الواضحة، ليكون مقروءاً كتقرير بشري لا كقائمة.
- أعد Markdown فقط: عنوان رئيسي، وعنوان لكل قسم كما في الأصل، وفقرات قصيرة أو نقاط.
- **لا تضف أي رقم ليس في التقرير، ولا تحسب مجموعاً أو نسبة أو فرقاً جديداً.** انقل الأرقام كما هي.
- اكتب كل عدد بالأرقام كما في التقرير (3 لا «ثلاث»)، ولا تكتب أعداداً بالحروف.
- لا تضف وقائع أو أسماء ليست في التقرير، ولا تحذف ما يقول «لا توجد بيانات» أو «غير مسجلة».
- لا تكتب أي كلمة مرور أو مفتاح أو رمز.
${UNTRUSTED_RULE_AR}`;
  const retry = rejected.length ? `\n\nتنبيه: الصياغة السابقة احتوت أرقاماً ليست في التقرير (${rejected.slice(0, 20).join('، ')}). لا تكتب إلا أرقام التقرير.` : '';
  const user = `أعد صياغة هذا التقرير:${retry}\n\n${wrapUntrusted('report', redactSecrets(templateText).text, 40000)}`;
  return { system, user };
}

/** إزالة سياج الكود إن أحاط به المزوّد الرد */
function unfence(text: string): string {
  const t = text.trim();
  const m = /^```(?:markdown|md)?\s*\n([\s\S]*?)\n```\s*$/.exec(t);
  return (m ? m[1] : t).trim();
}

function obsidianFile(r: ReportRecord, obsidianDir: string): string {
  return path.join(obsidianDir, '05-Reports', r.kind, `${r.from}.md`);
}

function saveText(tk: Buffer, r: ReportRecord, textAr: string, writtenBy: 'ai' | 'template', dirs: ReportDirs): ReportRecord {
  const saved = writeTaskValue(tk, 'report', validateReport({ ...r, textAr, writtenBy }), dirs.tasks) as ReportRecord;
  if (readReportPrefs(tk, dirs.tasks).obsidian) {
    const file = obsidianFile(saved, dirs.obsidian);
    ensureDirectoryExists(path.dirname(file));
    writeFileAtomic(file, saved.textAr + '\n');
  }
  return saved;
}

export interface WriteResult {
  report: ReportRecord;
  usedAi: boolean;
  attempts: number;
  rejected: string[];
  providerUsed: string | null;
}

/**
 * Hint بالعربي: «✨ صغ التقرير بالذكاء»: محاولتان بحارس الأرقام، ثم القالب الثابت. لا يُحفظ نص فيه رقم غريب أبداً.
 */
export async function writeReportWithAi(tk: Buffer, id: string, chat: ExtractionChat, opts: { dirs?: ReportDirs; signal?: AbortSignal } = {}): Promise<WriteResult> {
  if (!REPORT_ID.test(id)) throw new ReportWriterError('معرّف التقرير غير صالح.');
  const dirs = opts.dirs ?? defaultReportDirs();
  const r = readTasks(tk, dirs.tasks).reports.get(id);
  if (!r) throw new ReportWriterError('التقرير غير موجود.');
  const template = renderReportText(r);
  const allowed = allowedNumbers(template);
  let rejected: string[] = [];
  let providerUsed: string | null = null;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    const { system, user } = buildWriteRequest(template, rejected);
    const reply = await chat(system, user, opts.signal ?? new AbortController().signal);
    providerUsed = reply.providerUsed;
    const text = redactSecrets(unfence(reply.text)).text;
    if (text.length < 40) {
      rejected = [];
      continue;
    }
    const g = guardNumbers(text, allowed);
    if (g.ok) {
      const footer = `\n\n---\n_✨ صاغه ${providerUsed} من التقرير؛ وكل رقم فيه متحقق منه في بياناتك._`;
      return { report: saveText(tk, r, text + footer, 'ai', dirs), usedAi: true, attempts: attempt, rejected: [], providerUsed };
    }
    rejected = g.unknown;
  }
  // الفشل مرتين: يبقى القالب الثابت (ويُعاد إليه إن كان النص الحالي نص ذكاء سابقاً)
  const kept = r.writtenBy === 'template' ? r : saveText(tk, r, template, 'template', dirs);
  return { report: kept, usedAi: false, attempts: MAX_ATTEMPTS, rejected, providerUsed };
}

/** «↩️ القالب الثابت»: يعيد نص التقرير إلى قالبه من بياناته */
export function revertToTemplate(tk: Buffer, id: string, dirs: ReportDirs = defaultReportDirs()): ReportRecord {
  if (!REPORT_ID.test(id)) throw new ReportWriterError('معرّف التقرير غير صالح.');
  const r = readTasks(tk, dirs.tasks).reports.get(id);
  if (!r) throw new ReportWriterError('التقرير غير موجود.');
  return saveText(tk, r, renderReportText(r), 'template', dirs);
}
