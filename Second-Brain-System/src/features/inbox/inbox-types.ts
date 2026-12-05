/**
 * ============================================================================
 * الملف: src/features/inbox/inbox-types.ts
 * القسم: Features -> Inbox (صندوق الوارد الذكي، الإصدار 4.5.0 — docs/12 القسم 3.5)
 * Hint بالعربي: عنصر الوارد: فكرة أو رابط يُلقى بسرعة، ثم يقرر القائد مكانه (مهمة، أو قرار، أو مشروع، أو ملاحظة).
 *               - يُخزَّن مع المهام (data/tasks/inbox/IN-*.enc.json) مختوماً بمفتاحها TK، ويُزامَن بـ task:inbox/<id>،
 *                 ويدخل النسخة الكاملة لا العائلية. العائلة لا تراه.
 *               - «الاقتراح» (suggestion) من التصنيف المحلي يُحفظ مع العنصر، ولا يُنفَّذ إلا باعتماد القائد.
 * ============================================================================
 */

export const INBOX_ID = /^IN-[a-f0-9]{12}$/;
export const INBOX_KINDS = ['text', 'link'] as const;
export type InboxKind = (typeof INBOX_KINDS)[number];
export const INBOX_STATUSES = ['new', 'filed', 'dismissed'] as const;
export type InboxStatus = (typeof INBOX_STATUSES)[number];
export const INBOX_TYPES = ['task', 'decision', 'project', 'note'] as const;
export type InboxType = (typeof INBOX_TYPES)[number];
export const INBOX_TYPE_LABELS_AR: Record<InboxType, string> = { task: '✅ مهمة', decision: '🗳️ قرار', project: '💡 فكرة مشروع', note: '📝 ملاحظة' };

export const INBOX_LIMITS = { text: 5000, url: 2000, title: 300, reason: 200, project: 200 } as const;

export interface InboxSuggestion {
  type: InboxType;
  title: string;
  projectId: string | null;
  due: string | null;
  /** لماذا اقترح التصنيف هذا النوع («فيه موعد»، «يبدأ بـ قررت»…) */
  reasonAr: string;
}

export interface InboxItem {
  id: string;
  kind: InboxKind;
  text: string;
  url: string | null;
  status: InboxStatus;
  suggestion: InboxSuggestion;
  /** ما صار إليه بعد الاعتماد: مهمة (TS-…) أو عقدة معرفة (K-…) */
  filedAs: { type: InboxType; ref: string } | null;
  createdAt: string;
  updatedAt: string;
  filedAt: string | null;
}

function obj(v: unknown, what: string): Record<string, unknown> {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error(`${what} غير صالح.`);
  return v as Record<string, unknown>;
}

function str(v: unknown, what: string, max: number): string {
  if (v === undefined || v === null) v = '';
  if (typeof v !== 'string') throw new Error(`${what} يجب أن يكون نصاً.`);
  const clean = v.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').replace(/\r\n/g, '\n');
  if (clean.length > max) throw new Error(`${what} أطول من ${max} حرفاً.`);
  return clean;
}

function oneOf<T extends string>(v: unknown, list: readonly T[], what: string): T {
  if (typeof v !== 'string' || !(list as readonly string[]).includes(v)) throw new Error(`${what} يجب أن يكون أحد: ${list.join('، ')}.`);
  return v as T;
}

function iso(v: unknown, what: string): string {
  if (typeof v !== 'string' || Number.isNaN(Date.parse(v))) throw new Error(`${what}: وقت غير صالح.`);
  return v;
}

/** رابط http أو https فقط (لا javascript: ولا file:) */
export function cleanUrl(v: unknown): string | null {
  if (v === undefined || v === null || v === '') return null;
  const s = str(v, 'الرابط', INBOX_LIMITS.url).trim();
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    throw new Error('الرابط غير صالح.');
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('الرابط يجب أن يبدأ بـ http أو https.');
  return u.toString();
}

export function validateSuggestion(v: unknown): InboxSuggestion {
  const o = obj(v, 'الاقتراح');
  const due = o.due === undefined || o.due === null || o.due === '' ? null : String(o.due);
  if (due !== null && !/^\d{4}-\d{2}-\d{2}$/.test(due)) throw new Error('موعد الاقتراح غير صالح.');
  const projectId = o.projectId === undefined || o.projectId === null || o.projectId === '' ? null : str(o.projectId, 'المشروع', INBOX_LIMITS.project).trim() || null;
  return {
    type: oneOf(o.type, INBOX_TYPES, 'نوع الاقتراح'),
    title: str(o.title, 'عنوان الاقتراح', INBOX_LIMITS.title).trim(),
    projectId,
    due,
    reasonAr: str(o.reasonAr, 'سبب الاقتراح', INBOX_LIMITS.reason),
  };
}

export function validateInbox(v: unknown): InboxItem {
  const o = obj(v, 'عنصر الوارد');
  if (typeof o.id !== 'string' || !INBOX_ID.test(o.id)) throw new Error('معرّف عنصر الوارد غير صالح.');
  const kind = oneOf(o.kind, INBOX_KINDS, 'نوع العنصر');
  const text = str(o.text, 'النص', INBOX_LIMITS.text);
  const url = cleanUrl(o.url);
  if (!text.trim() && !url) throw new Error('عنصر الوارد فارغ.');
  const status = oneOf(o.status, INBOX_STATUSES, 'حالة العنصر');
  let filedAs: InboxItem['filedAs'] = null;
  if (o.filedAs !== undefined && o.filedAs !== null) {
    const f = obj(o.filedAs, 'ما صار إليه');
    const ref = typeof f.ref === 'string' ? f.ref : '';
    if (!/^(TS-[a-f0-9]{12}|K-[A-Za-z0-9-]{1,160})$/.test(ref)) throw new Error('مرجع ما صار إليه غير صالح.');
    filedAs = { type: oneOf(f.type, INBOX_TYPES, 'نوع ما صار إليه'), ref };
  }
  if (status === 'filed' && !filedAs) throw new Error('العنصر المعتمد يحتاج مرجعه.');
  return {
    id: o.id,
    kind,
    text,
    url,
    status,
    suggestion: validateSuggestion(o.suggestion),
    filedAs: status === 'filed' ? filedAs : null,
    createdAt: iso(o.createdAt, 'الإنشاء'),
    updatedAt: iso(o.updatedAt, 'التحديث'),
    filedAt: status === 'filed' ? iso(o.filedAt, 'وقت الاعتماد') : null,
  };
}
