/**
 * ============================================================================
 * الملف: src/features/inbox/inbox-classify.ts
 * القسم: Features -> Inbox (التصنيف المحلي الفوري، الإصدار 4.5.0 — قرار القائد: محلي، و«✨ صنّف بالذكاء» عند الحاجة)
 * Hint بالعربي: يقترح نوع العنصر ومكانه بقواعد ثابتة بلا مزوّد (فوري، ولا يخرج النص من الجهاز):
 *               - 🗳️ قرار: يبدأ بـ «قررت/قررنا/اعتمدنا/اخترنا/سنعتمد…» أو فيه «القرار:».
 *               - 💡 فكرة مشروع: «فكرة مشروع/تطبيق/موقع/برنامج» أو «مشروع جديد».
 *               - ✅ مهمة: نيّة صريحة («ذكّرني»، «لازم»، «مهمة:»)، أو موعد («غداً»، «الأحد»…)، أو يبدأ بفعل عمل («اتصل»، «جدّد»…).
 *               - 📝 ملاحظة: الرابط بلا نيّة، وما لا علامة فيه.
 *               والمشروع من اسمه في النص. القائد يغيّر أي شيء قبل الاعتماد.
 * ============================================================================
 */

import { cleanTitle, intentOf, normalizeAr, parseDueAr, projectMentioned } from '../tasks/task-suggest.ts';
import type { InboxSuggestion } from './inbox-types.ts';

const DECISION = /^(?:قررت|قررنا|قرار|القرار|اعتمدنا|اعتمدت|اخترنا|اخترت|سنعتمد|سنستخدم|سنستعمل|حسمنا|حسمت)(?:\s|:|$)|(?:^|\s)القرار\s*:/;
const PROJECT = /(?:^|\s)(?:فكره\s+(?:مشروع|تطبيق|موقع|برنامج|منتج)|مشروع\s+جديد|تطبيق\s+جديد)(?:\s|$|:)/;
/** أفعال عمل شائعة في أول الجملة (موحّدة بـ normalizeAr): «اتصل بـ…»، «جدد…»، «اشتري…» */
const ACTION_VERBS = [
  'اتصل', 'كلم', 'راسل', 'ارسل', 'ابعث', 'اشتري', 'اشتر', 'ادفع', 'سدد', 'جدد', 'احجز', 'راجع', 'اكتب', 'حدث', 'رتب', 'نظف', 'اصلح', 'ثبت',
  'جهز', 'حضر', 'قدم', 'سجل', 'الغ', 'اطلب', 'استلم', 'سلم', 'اتابع', 'تابع', 'افحص', 'اختبر', 'انشر', 'ارفع', 'نزل', 'احذف', 'انقل', 'اعد',
];
const ACTION_RE = new RegExp(`^(?:${ACTION_VERBS.join('|')})(?:\\s|$)`);
const URL_RE = /https?:\/\/[^\s]+/;

function firstLine(text: string): string {
  return (text.split(/\r?\n/).find((l) => l.trim()) ?? '').trim();
}

function shortTitle(s: string, max = 120): string {
  const t = s.replace(/\s+/g, ' ').trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max);
  return (cut.lastIndexOf(' ') > max / 2 ? cut.slice(0, cut.lastIndexOf(' ')) : cut) + '…';
}

/** عنوان الرابط بلا عنوان: النطاق والمسار المختصر */
function urlTitle(url: string): string {
  try {
    const u = new URL(url);
    const p = u.pathname.replace(/\/+$/, '');
    return shortTitle(u.hostname.replace(/^www\./, '') + (p && p !== '/' ? p : ''), 100);
  } catch {
    return shortTitle(url, 100);
  }
}

/**
 * Hint بالعربي: التصنيف المحلي لعنصر الوارد. text بلا الرابط إن كان الرابط منفصلاً (url).
 */
export function classifyInbox(input: { text: string; url: string | null; today: string; projects: Array<{ id: string; name: string }> }): InboxSuggestion {
  const embedded = URL_RE.exec(input.text)?.[0] ?? null;
  const url = input.url ?? embedded;
  const plain = (url ? input.text.replace(url, ' ') : input.text).replace(/\s+\n/g, '\n').trim();
  const line = firstLine(plain);
  const n = normalizeAr(line);
  const projectId = projectMentioned(plain, input.projects);

  if (!line && url) return { type: 'note', title: urlTitle(url), projectId, due: null, reasonAr: 'رابط بلا نص: يُحفظ ملاحظة.' };

  if (DECISION.test(n) || DECISION.test(line)) {
    return { type: 'decision', title: shortTitle(line.replace(/^\s*(?:القرار|قرار)\s*:\s*/, '')), projectId, due: null, reasonAr: 'يبدأ بصيغة قرار («قررت»، «اعتمدنا»…).' };
  }
  if (PROJECT.test(n)) {
    return { type: 'project', title: shortTitle(line.replace(/^\s*فكرة\s+(?:مشروع|تطبيق|موقع|برنامج|منتج)\s*:?\s*/, '')), projectId, due: null, reasonAr: 'فيه «فكرة مشروع» أو ما يشبهها.' };
  }
  const intent = intentOf(line);
  const due = parseDueAr(intent ? intent.raw : line, input.today);
  if (intent) {
    return { type: 'task', title: cleanTitle(intent.text, due !== null), projectId, due, reasonAr: 'فيه نيّة مهمة صريحة («ذكّرني»، «لازم»…).' };
  }
  if (due) return { type: 'task', title: cleanTitle(line, true), projectId, due, reasonAr: 'فيه موعد.' };
  if (ACTION_RE.test(n)) return { type: 'task', title: cleanTitle(line, false), projectId, due: null, reasonAr: 'يبدأ بفعل عمل.' };
  if (url) return { type: 'note', title: shortTitle(line) || urlTitle(url), projectId, due: null, reasonAr: 'رابط مع وصف: يُحفظ ملاحظة.' };
  return { type: 'note', title: shortTitle(line), projectId, due: null, reasonAr: 'لا علامة واضحة: ملاحظة.' };
}
