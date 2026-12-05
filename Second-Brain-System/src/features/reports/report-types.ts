/**
 * ============================================================================
 * الملف: src/features/reports/report-types.ts
 * القسم: Features -> Reports (أنواع التقارير، الإصدار 4.7.0 — docs/12 القسم 4.2)
 * Hint بالعربي: التقرير بيانات مهيكلة يحسبها الكود (لكل رقم مصدره) ونص بقالب ثابت. يُخزَّن مع المهام مشفّراً
 *               (data/tasks/reports/RP-<النوع>-<أول يوم>.enc.json) ويُزامَن (task:report/<id>). والمعرّف حتمي بالنوع والفترة،
 *               فالتقرير نفسه على جهازين معرّف واحد، ويُحسم تكراره بصمت كالوثائق المولّدة.
 *               وتفضيلات الجدولة سجل PF-reports (يُزامَن، ضبط واحد على الجهازين).
 * ============================================================================
 */

export const REPORT_KINDS = ['daily', 'weekly', 'monthly'] as const;
export type ReportKind = (typeof REPORT_KINDS)[number];
export const REPORT_KIND_LABELS_AR: Record<ReportKind, string> = { daily: 'اليومي', weekly: 'الأسبوعي', monthly: 'الشهري' };
export const REPORT_ID = /^RP-(daily|weekly|monthly)-\d{4}-\d{2}-\d{2}$/;

/** رقم في التقرير ومصدره (لا رقم بلا مصدر) */
export interface ReportFigure {
  key: string;
  labelAr: string;
  value: number;
  sourceAr: string;
}

export interface ReportSection {
  id: string;
  titleAr: string;
  figures: ReportFigure[];
  /** بنود مستخرجة من البيانات نفسها (عناوين مهام، وقرارات، ومشاريع…) */
  lines: string[];
  /** ما لا بيانات عنه، مكتوباً صراحة («لا توجد بيانات عن…») */
  missingAr: string[];
}

export interface ReportRecord {
  id: string;
  kind: ReportKind;
  /** أول يوم وآخر يوم في الفترة (YYYY-MM-DD) */
  from: string;
  to: string;
  labelAr: string;
  sections: ReportSection[];
  /** النص بالقالب الثابت (4.7.0)، وفي 4.7.1 قد يكون مصاغاً بالذكاء بعد حارس الأرقام */
  textAr: string;
  writtenBy: 'template' | 'ai';
  generatedAt: string;
  deviceName: string;
}

export interface ReportPrefs {
  id: 'PF-reports';
  schedule: Record<ReportKind, boolean>;
  /** حفظ نسخة نصية في Obsidian/05-Reports (نص غير مشفّر) */
  obsidian: boolean;
  updatedAt: string;
}

function obj(v: unknown, what: string): Record<string, unknown> {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error(`${what} غير صالح.`);
  return v as Record<string, unknown>;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const str = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').slice(0, max) : '');

export function validateReport(v: unknown): ReportRecord {
  const o = obj(v, 'التقرير');
  if (typeof o.id !== 'string' || !REPORT_ID.test(o.id)) throw new Error('معرّف التقرير غير صالح.');
  if (!(REPORT_KINDS as readonly unknown[]).includes(o.kind)) throw new Error('نوع التقرير غير صالح.');
  if (typeof o.from !== 'string' || !DAY.test(o.from) || typeof o.to !== 'string' || !DAY.test(o.to) || o.from > o.to) throw new Error('فترة التقرير غير صالحة.');
  if (!o.id.startsWith(`RP-${o.kind}-${o.from}`)) throw new Error('معرّف التقرير لا يطابق نوعه وفترته.');
  if (!Array.isArray(o.sections) || o.sections.length > 20) throw new Error('أقسام التقرير غير صالحة.');
  const sections: ReportSection[] = o.sections.map((raw) => {
    const s = obj(raw, 'قسم التقرير');
    const figures = (Array.isArray(s.figures) ? s.figures : []).slice(0, 40).map((fr) => {
      const f = obj(fr, 'رقم التقرير');
      const value = Number(f.value);
      if (!Number.isFinite(value)) throw new Error('رقم غير صالح في التقرير.');
      if (typeof f.sourceAr !== 'string' || !f.sourceAr.trim()) throw new Error('رقم بلا مصدر في التقرير.');
      return { key: str(f.key, 60), labelAr: str(f.labelAr, 200), value, sourceAr: str(f.sourceAr, 200) };
    });
    return {
      id: str(s.id, 40),
      titleAr: str(s.titleAr, 200),
      figures,
      lines: (Array.isArray(s.lines) ? s.lines : []).slice(0, 60).map((l) => str(l, 400)),
      missingAr: (Array.isArray(s.missingAr) ? s.missingAr : []).slice(0, 20).map((l) => str(l, 300)),
    };
  });
  if (typeof o.generatedAt !== 'string' || Number.isNaN(Date.parse(o.generatedAt))) throw new Error('وقت التقرير غير صالح.');
  return {
    id: o.id,
    kind: o.kind as ReportKind,
    from: o.from,
    to: o.to,
    labelAr: str(o.labelAr, 200),
    sections,
    textAr: str(o.textAr, 60000),
    writtenBy: o.writtenBy === 'ai' ? 'ai' : 'template',
    generatedAt: o.generatedAt,
    deviceName: str(o.deviceName, 120),
  };
}

export function validateReportPrefs(v: unknown): ReportPrefs {
  const o = obj(v, 'تفضيلات التقارير');
  if (o.id !== 'PF-reports') throw new Error('معرّف تفضيلات التقارير غير صالح.');
  const s = o.schedule && typeof o.schedule === 'object' ? (o.schedule as Record<string, unknown>) : {};
  if (typeof o.updatedAt !== 'string' || Number.isNaN(Date.parse(o.updatedAt))) throw new Error('وقت التفضيلات غير صالح.');
  return { id: 'PF-reports', schedule: { daily: s.daily === true, weekly: s.weekly === true, monthly: s.monthly === true }, obsidian: o.obsidian === true, updatedAt: o.updatedAt };
}
