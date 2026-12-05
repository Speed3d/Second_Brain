/**
 * ============================================================================
 * الملف: src/features/reports/number-guard.ts
 * القسم: Features -> Reports (حارس الأرقام، الإصدار 4.7.1 — docs/11 الموضوع 4: «لا يُسمح للذكاء باختراع أرقام»)
 * Hint بالعربي: كل رقم في نص الذكاء يجب أن يكون موجوداً في بيانات التقرير نفسه (أرقامه، وبنوده، وتواريخ فترته).
 *               - يقرأ الأرقام اللاتينية والعربية الهندية (٠–٩) والفارسية (۰–۹)، والكسور العشرية، والأصفار البادئة («05» = 5).
 *               - المسموح: كل رقم يظهر في نص القالب الثابت للتقرير (الذي يُبنى من البيانات وحدها).
 *               - حدّ صادق: الأعداد المكتوبة بالحروف («ثلاث مهام») لا تُكشف هنا؛ تعليمات الكاتب تمنعها، وهي قيد معروف.
 * ============================================================================
 */

const DIGIT_MAP: Record<string, string> = {};
'٠١٢٣٤٥٦٧٨٩'.split('').forEach((d, i) => (DIGIT_MAP[d] = String(i)));
'۰۱۲۳۴۵۶۷۸۹'.split('').forEach((d, i) => (DIGIT_MAP[d] = String(i)));

/** الأرقام العربية والفارسية إلى لاتينية، والفاصلة العشرية العربية إلى نقطة، وفاصل الآلاف يُحذف */
export function normalizeDigits(text: string): string {
  return text.replace(/[٠-٩۰-۹]/g, (d) => DIGIT_MAP[d]).replace(/٫/g, '.').replace(/(\d)[٬,](\d{3})(?!\d)/g, '$1$2');
}

/** صيغة موحّدة للرقم: «05» و«5.0» = «5» */
function canonical(n: string): string {
  const v = Number(n);
  return Number.isFinite(v) ? String(v) : n;
}

/** كل الأرقام في نص (موحّدة) */
export function extractNumbers(text: string): string[] {
  const out: string[] = [];
  for (const m of normalizeDigits(text).matchAll(/\d+(?:\.\d+)?/g)) out.push(canonical(m[0]));
  return out;
}

/** الأرقام المسموحة: كل ما في نص القالب الثابت للتقرير */
export function allowedNumbers(templateText: string): Set<string> {
  return new Set(extractNumbers(templateText));
}

/**
 * Hint بالعربي: فحص نص الذكاء: ok إن كان كل رقم فيه مسموحاً، وإلا قائمة الأرقام الغريبة (بلا تكرار).
 */
export function guardNumbers(aiText: string, allowed: Set<string>): { ok: boolean; unknown: string[] } {
  const unknown = [...new Set(extractNumbers(aiText).filter((n) => !allowed.has(n)))];
  return { ok: unknown.length === 0, unknown };
}
