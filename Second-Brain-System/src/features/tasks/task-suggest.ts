/**
 * ============================================================================
 * الملف: src/features/tasks/task-suggest.ts
 * القسم: Features -> Tasks (الاقتراح الذكي بعد رد المساعد، الإصدار 4.4.2 — docs/12 القسم 3.4)
 * Hint بالعربي: استخراج سريع محلي للمهام المقترحة من سؤال القائد ورد المساعد، بقواعد ثابتة بلا مزوّد:
 *               - لا استدعاء ثانٍ للذكاء (لا حصة ولا انتظار)، ولا يخرج النص من الجهاز، والنتيجة نفسها كل مرة.
 *               - من السؤال: جمل بنية صريحة («ذكّرني بـ»، «لازم»، «يجب أن»، «عليّ أن»، «لا تنسَ»، «أضف مهمة»)،
 *                 لا الأسئلة («كيف…؟»).
 *               - من الرد: بنود قائمة تحت عنوان «الخطوات التالية» أو «المهام» وما يشبهها، وبنود «- [ ]» أينما كانت.
 *               - الموعد من العبارة (اليوم، وغداً، وبعد غد، وبعد N أيام، والأسبوع القادم، ويوم الأحد، و 10 ديسمبر،
 *                 و 2026-12-10، و 10/12)، والمشروع من اسمه في النص، و«عاجل» أولوية عالية.
 *               - لا يُقترح ما يطابق مهمة مفتوحة. والاقتراح لا يُنشئ شيئاً: القائد يوافق من البطاقة.
 * ============================================================================
 */

import { addDays, weekdayOf } from './task-types.ts';

export interface TaskSuggestion {
  title: string;
  due: string | null;
  projectId: string | null;
  priority: 'high' | 'normal';
  source: 'question' | 'answer';
}

export interface SuggestInput {
  question: string;
  answer: string;
  today: string;
  projects: Array<{ id: string; name: string }>;
  /** عناوين المهام المفتوحة (لا يُقترح ما يطابقها) */
  openTitles: string[];
}

export const SUGGEST_LIMIT = 5;
const TITLE_MIN = 3;
const TITLE_MAX = 120;

/** توحيد النص العربي للمقارنة: بلا تشكيل ولا تطويل، والألفات والياء والتاء المربوطة موحّدة */
export function normalizeAr(s: string): string {
  return s
    .toLowerCase()
    .replace(/[ً-ْٰـ]/g, '')
    .replace(/[إأآٱ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// ===================== الموعد =====================

const WEEKDAYS = ['احد', 'اثنين', 'ثلاثاء', 'اربعاء', 'خميس', 'جمعه', 'سبت'];
const MONTHS = ['يناير', 'فبراير', 'مارس', 'ابريل', 'مايو', 'يونيو', 'يوليو', 'اغسطس', 'سبتمبر', 'اكتوبر', 'نوفمبر', 'ديسمبر'];
const NUM_WORDS: Record<string, number> = { يومين: 2, ثلاثه: 3, ثلاث: 3, اربعه: 4, اربع: 4, خمسه: 5, خمس: 5, سته: 6, ست: 6, سبعه: 7, سبع: 7, عشره: 10, عشر: 10 };

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

function validDay(y: number, m: number, d: number): string | null {
  if (m < 1 || m > 12 || d < 1) return null;
  if (d > new Date(Date.UTC(y, m, 0)).getUTCDate()) return null;
  return `${y}-${pad(m)}-${pad(d)}`;
}

/** يوم وشهر بلا سنة: هذه السنة، أو القادمة إن مضى */
function dayMonth(d: number, m: number, today: string): string | null {
  const y = Number(today.slice(0, 4));
  const day = validDay(y, m, d);
  if (!day) return null;
  return day < today ? validDay(y + 1, m, d) : day;
}

const B = '(?:^|\\s)';
const E = '(?=\\s|$)';

/**
 * Hint بالعربي: الموعد من عبارة في الجملة (تُوحَّد أولاً بـ normalizeAr)، أو null.
 *               أيام الأسبوع بـ «ال» أو «يوم» فقط («أحد الملفات» ليست الأحد).
 */
export function parseDueAr(sentence: string, today: string): string | null {
  const s = normalizeAr(sentence.replace(/(\d)[-/](\d)/g, '$1 $2'));
  const raw = sentence;
  const iso = /(?:^|\s)(\d{4})-(\d{1,2})-(\d{1,2})(?=\s|$|[.,،])/.exec(raw);
  if (iso) {
    const day = validDay(Number(iso[1]), Number(iso[2]), Number(iso[3]));
    if (day) return day;
  }
  const slash = /(?:^|\s)(\d{1,2})\/(\d{1,2})(?=\s|$|[.,،])/.exec(raw);
  if (slash) {
    const day = dayMonth(Number(slash[1]), Number(slash[2]), today);
    if (day) return day;
  }
  const named = new RegExp(`${B}(\\d{1,2}) (${MONTHS.join('|')})${E}`).exec(s);
  if (named) {
    const day = dayMonth(Number(named[1]), MONTHS.indexOf(named[2]) + 1, today);
    if (day) return day;
  }
  if (new RegExp(`${B}بعد (?:غد|الغد|بكره|بكرا)${E}`).test(s)) return addDays(today, 2);
  if (new RegExp(`${B}(?:غدا|غد|الغد|بكره|بكرا)${E}`).test(s)) return addDays(today, 1);
  const after = new RegExp(`${B}بعد (\\d{1,3}|${Object.keys(NUM_WORDS).join('|')})(?: (?:ايام|يوم|يوما))?${E}`).exec(s);
  if (after) {
    const n = /^\d+$/.test(after[1]) ? Number(after[1]) : NUM_WORDS[after[1]];
    if (n >= 1 && n <= 365) return addDays(today, n);
  }
  if (new RegExp(`${B}الاسبوع (?:القادم|الجاي|المقبل)${E}`).test(s)) return addDays(today, 7);
  if (new RegExp(`${B}(?:اليوم|الليله)${E}`).test(s)) return today;
  for (let wd = 0; wd < 7; wd++) {
    if (new RegExp(`${B}(?:يوم (?:ال)?${WEEKDAYS[wd]}|ال${WEEKDAYS[wd]})${E}`).test(s)) {
      let diff = (wd - weekdayOf(today) + 7) % 7;
      if (diff === 0) diff = 7;
      return addDays(today, diff);
    }
  }
  return null;
}

/** عبارات الموعد في النص الأصلي (بتشكيله وهمزاته)، لتُحذف من العنوان */
const AR = (w: string) => w.replace(/ا/g, '[اأإآ]').replace(/ه$/, '[هة]').replace(/ي$/, '[يى]');
const DATE_PHRASE = new RegExp(
  '(?:^|\\s)(?:(?:قبل|في|بتاريخ|حتى|موعدها|يوم)\\s+)?(?:' +
    [
      '\\d{4}-\\d{1,2}-\\d{1,2}',
      '\\d{1,2}\\/\\d{1,2}',
      `\\d{1,2}\\s+(?:${MONTHS.map(AR).join('|')})`,
      'بعد\\s+(?:غد|الغد|بكر[ةه]|بكرا)',
      `بعد\\s+(?:\\d{1,3}|${Object.keys(NUM_WORDS).map(AR).join('|')})(?:\\s+(?:[أا]يام|يوم|يوم[اً]+))?`,
      '(?:غد[اًٍ]*|الغد|بكر[ةه]|بكرا)',
      'ال[أا]سبوع\\s+(?:القادم|الجاي|المقبل)',
      '(?:اليوم|الليل[ةه])',
      `ال(?:${WEEKDAYS.map(AR).join('|')})(?:\\s+(?:القادم|الجاي|المقبل))?`,
    ].join('|') +
    ')(?=\\s|$|[.,،!؟?])',
  'g'
);

// ===================== العنوان =====================

/** تنظيف العنوان: بلا تنسيق Markdown ولا ترقيم ولا عبارة موعد، وبطول معقول */
export function cleanTitle(raw: string, stripDate: boolean): string {
  let t = raw
    .replace(/\[[ xX]\]\s*/g, '')
    .replace(/[*_`#>]+/g, '')
    .replace(/^\s*(?:[-•–]|\d+[.)-])\s+/, '');
  if (stripDate) t = t.replace(DATE_PHRASE, ' ');
  t = t
    .replace(/(?:^|\s)(?:عاجل(?:اً|ا)?|ضروري|فور(?:اً|ا)|حال(?:اً|ا))(?=\s|$|[.,،])/g, ' ')
    .replace(/^\s*(?:أن|ان|إن)\s+/, '')
    .replace(/\s+/g, ' ')
    .replace(/^[\s:،,.\-–]+|[\s:،,.!؟?\-–]+$/g, '')
    .trim();
  if (t.length > TITLE_MAX) {
    const cut = t.slice(0, TITLE_MAX);
    t = (cut.lastIndexOf(' ') > 60 ? cut.slice(0, cut.lastIndexOf(' ')) : cut) + '…';
  }
  return t;
}

// ===================== المصادر =====================

/** نيّة صريحة في جملة من القائد. «ذكّرني» وما يشبهها تأخذ ما بعدها عنواناً */
const INTENT = [
  /(?:^|\s)(?:ذك[ّ]?رني|نب[ّ]?هني)\s+(?:ب|ان|أن)?\s*(.+)/,
  /(?:^|\s)(?:لا\s+تنس[َىا]?)\s+(?:ان|أن)?\s*(.+)/,
  /(?:^|\s)(?:اضف|أضف|سج[ّ]?ل)\s+مهم[ةه]\s*[:：]?\s*(.+)/,
  /(?:^|\s)مهم[ةه]\s*[:：]\s*(.+)/,
  /(?:^|\s)(?:todo|TODO)\s*[:：]?\s*(.+)/,
  /(?:^|\s)(?:لازم|يجب|عل[يّ]+|عليّ)\s+(?:ان|أن)\s+(.+)/,
  /(?:^|\s)لازم\s+(.+)/,
];
const QUESTION_WORD = /(?:^|\s)(?:كيف|ماذا|لماذا|ليش|متى|اين|أين|هل|ما\s+هو|ما\s+هي|ما\s+الفرق|اشرح|وضح|وضّح|ممكن\s+تشرح)(?:\s|$)/;

function sentences(text: string): string[] {
  return text
    .split(/(?<=[.!؟?])\s+|\n+/)
    .map((x) => x.trim())
    .filter(Boolean);
}

/** المهمة في جملة القائد تنتهي عند أول فاصلة أو «ثم» («ذكّرني بكذا غداً، وساعدني بخطة»)، والموعد من الجملة كلها */
const CLAUSE_END = /\s*(?:[،,؛;]|\s(?:ثم|وبعدها|وبعد ذلك)\s)/;

/**
 * Hint بالعربي: نيّة مهمة صريحة في جملة واحدة («ذكّرني بـ…»، «لازم…»، «مهمة: …»)، أو null للسؤال وما لا نيّة فيه.
 *               يُرجع ما بعد علامة النيّة (raw للموعد والمشروع) والعنوان حتى أول فاصلة (text). يستعمله الوارد (4.5.0).
 */
export function intentOf(sentence: string): { raw: string; text: string } | null {
  const s = sentence.trim();
  if (!s || /[؟?]\s*$/.test(s) || QUESTION_WORD.test(s)) return null;
  for (const re of INTENT) {
    const m = re.exec(s);
    if (m && m[1]) return { raw: m[1], text: m[1].split(CLAUSE_END)[0] };
  }
  return null;
}

function fromQuestion(question: string): Array<{ raw: string; text: string }> {
  const out: Array<{ raw: string; text: string }> = [];
  for (const s of sentences(question)) {
    if (/[؟?]\s*$/.test(s) || QUESTION_WORD.test(s)) continue;
    for (const re of INTENT) {
      const m = re.exec(s);
      if (m && m[1]) {
        out.push({ raw: m[1], text: m[1].split(CLAUSE_END)[0] });
        break;
      }
    }
  }
  return out;
}

/** عنوان يفتح قسم أفعال في الرد */
const ACTION_HEADER = /(?:الخطوات?\s+(?:التالية|القادمة)|الخطوة\s+(?:التالية|القادمة)|المهام(?:\s+المقترحة)?|مهامك|ما\s+عليك\s+(?:فعله|عمله)|افعل\s+الآن|خطة\s+العمل|للتنفيذ|next\s+steps|action\s+items|to-?do)/i;
const LIST_ITEM = /^\s*(?:[-*•–]|\d+[.)])\s+(.+)$/;
const CHECKBOX = /^\s*(?:[-*]\s+)?\[\s\]\s+(.+)$/;

function fromAnswer(answer: string): string[] {
  const out: string[] = [];
  let inSection = false;
  let blank = 0;
  for (const line of answer.split(/\r?\n/)) {
    const box = CHECKBOX.exec(line);
    if (box) {
      out.push(box[1]);
      continue;
    }
    if (!line.trim()) {
      blank++;
      continue;
    }
    const item = LIST_ITEM.exec(line);
    const isHeader = !item && (/^\s*#{1,6}\s/.test(line) || /^\s*\*\*.+\*\*\s*:?\s*$/.test(line) || /[:：]\s*$/.test(line) || line.trim().length < 60);
    if (isHeader) {
      inSection = ACTION_HEADER.test(line);
      blank = 0;
      continue;
    }
    if (item && inSection) {
      out.push(item[1]);
      blank = 0;
      continue;
    }
    // فقرة عادية بعد سطر فارغ تُنهي القسم
    if (!item && blank) inSection = false;
    blank = 0;
  }
  return out;
}

/**
 * Hint بالعربي: المشروع المذكور في النص باسمه (مرة واحدة بلا لبس)، ويقبل الحروف المتصلة قبله:
 *               «لمتجر الورد»، و«بمتجر الورد»، و«ولمتجر الورد» (4.5.0).
 */
export function projectMentioned(text: string, projects: Array<{ id: string; name: string }>): string | null {
  const n = ` ${normalizeAr(text)} `;
  // normalizeAr يُبقي الحروف والأرقام والمسافات وحدها، فلا رموز تحتاج تهريباً في الاسم
  const hits = projects
    .map((p) => ({ id: p.id, key: normalizeAr(p.name) }))
    .filter((p) => p.key.length >= 3 && new RegExp(`\\s(?:و|ف)?(?:ب|ل|ك)?${p.key}(?=\\s)`).test(n));
  return hits.length === 1 ? hits[0].id : null;
}

const URGENT = /(?:^|\s)(?:عاجل|ضروري|فورا|حالا|مهم\s+جدا|اليوم\s+ضروري)(?:\s|$)/;

/**
 * Hint بالعربي: المهام المقترحة من سؤال القائد ورد المساعد (حتى SUGGEST_LIMIT)، بلا تكرار ولا ما يطابق مهمة مفتوحة.
 */
export function suggestTasks(input: SuggestInput): TaskSuggestion[] {
  const seen = new Set(input.openTitles.map(normalizeAr).filter(Boolean));
  const projectIn = (text: string): string | null => projectMentioned(text, input.projects);
  // مشروع السؤال يصير مشروع بنود الرد إن لم تذكر غيره
  const questionProject = projectIn(input.question);
  const out: TaskSuggestion[] = [];
  const candidates: Array<{ raw: string; text: string; source: 'question' | 'answer' }> = [
    ...fromQuestion(input.question).map((q) => ({ ...q, source: 'question' as const })),
    ...fromAnswer(input.answer).map((raw) => ({ raw, text: raw, source: 'answer' as const })),
  ];
  for (const c of candidates) {
    if (out.length >= SUGGEST_LIMIT) break;
    const due = parseDueAr(c.raw, input.today);
    const title = cleanTitle(c.text, due !== null);
    const key = normalizeAr(title);
    if (title.length < TITLE_MIN || key.length < TITLE_MIN || seen.has(key)) continue;
    seen.add(key);
    out.push({
      title,
      due,
      projectId: projectIn(c.raw) ?? questionProject,
      priority: URGENT.test(normalizeAr(c.raw)) ? 'high' : 'normal',
      source: c.source,
    });
  }
  return out;
}
