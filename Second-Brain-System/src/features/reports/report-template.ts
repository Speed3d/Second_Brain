/**
 * ============================================================================
 * الملف: src/features/reports/report-template.ts
 * القسم: Features -> Reports (النص بالقالب الثابت، الإصدار 4.7.0 — قرار القائد: لا ذكاء تلقائياً)
 * Hint بالعربي: يحوّل بيانات التقرير إلى نص Markdown عربي حتمي: لكل قسم أرقامه وبنوده وما لا بيانات عنه،
 *               ومصادره في آخره. النص نفسه من البيانات نفسها دائماً (فالتقرير على جهازين يتطابق إلا وقت إنشائه).
 *               وهو أيضاً «القالب البديل» الذي يُرجع إليه إن رفض حارس الأرقام نص الذكاء (4.7.1).
 * ============================================================================
 */

import type { ReportRecord } from './report-types.ts';

export function renderReportText(r: Omit<ReportRecord, 'textAr' | 'writtenBy'>): string {
  const out: string[] = [`# 📊 ${r.labelAr}`, '', `> من ${r.from} إلى ${r.to} · أُنشئ ${r.generatedAt.slice(0, 16).replace('T', ' ')}${r.deviceName ? ` على «${r.deviceName}»` : ''}`, ''];
  for (const s of r.sections) {
    out.push(`## ${s.titleAr}`, '');
    for (const f of s.figures) out.push(`- **${f.labelAr}:** ${f.value}`);
    if (s.figures.length && (s.lines.length || s.missingAr.length)) out.push('');
    for (const l of s.lines) out.push(`- ${l}`);
    for (const m of s.missingAr) out.push(`- ℹ️ ${m}`);
    const sources = [...new Set(s.figures.map((f) => f.sourceAr))];
    if (sources.length) out.push('', `_المصادر: ${sources.join('، ')}._`);
    out.push('');
  }
  out.push('---', '_كل رقم هنا محسوب من بياناتك الفعلية بقالب ثابت، بلا ذكاء._');
  return out.join('\n');
}
