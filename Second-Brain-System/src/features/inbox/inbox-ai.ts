/**
 * ============================================================================
 * الملف: src/features/inbox/inbox-ai.ts
 * القسم: Features -> Inbox («✨ صنّف بالذكاء»، الإصدار 4.5.2 — قرار القائد: محلي فوري، والذكاء زر عند الحاجة)
 * Hint بالعربي: يرسل نص عنصر واحد إلى مزوّد يختاره القائد (كاستخراج المعرفة)، فيعود باقتراح أدق: النوع والعنوان
 *               والمشروع والموعد وسببه. لا يُنشأ شيء: الاقتراح يُحفظ في العنصر، والقائد يعتمد كالعادة.
 *               - النص منقّى من الأسرار، وداخل وسم البيانات غير الموثوقة مع قاعدة عدم التنفيذ.
 *               - الرد JSON يُتحقق من كل حقل: النوع من الأربعة، والمشروع من الرادار وحده، والموعد يوم صالح.
 *               - اختيار المزوّد لكل جهاز (inbox.aiProvider)، والافتراضي «حسب ترتيب المساعد».
 * ============================================================================
 */

import { readRawSettings, updateSystemSettings } from '../../core/config-manager.ts';
import { redactSecrets } from '../../shared/secret-redaction.ts';
import { UNTRUSTED_RULE_AR, wrapUntrusted } from '../assistant/untrusted-content.ts';
import type { ExtractionChat, ExtractionProviderChoice } from '../knowledge/extraction-service.ts';
import { readTasks, resolveTasksDir, writeTaskValue } from '../tasks/task-store.ts';
import { isDay, localDay, weekdayOf } from '../tasks/task-types.ts';
import { INBOX_ID, INBOX_TYPES, validateInbox, type InboxItem, type InboxSuggestion, type InboxType } from './inbox-types.ts';

export class InboxAiError extends Error {}
/** رد المزوّد نفسه غير صالح (خطأ من المصدر، لا من الطلب) */
export class InboxAiReplyError extends InboxAiError {}

const CHOICES: ExtractionProviderChoice[] = ['auto', 'claude-cli', 'claude', 'gemini', 'ollama'];
const WEEKDAYS_AR = ['الأحد', 'الإثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];
const MAX_TEXT = 4000;

/** اختيار مزوّد «صنّف بالذكاء» على هذا الجهاز (الافتراضي auto) */
export function getInboxAiProvider(): ExtractionProviderChoice {
  try {
    const v = (readRawSettings() as { inbox?: { aiProvider?: unknown } }).inbox?.aiProvider;
    return CHOICES.includes(v as ExtractionProviderChoice) ? (v as ExtractionProviderChoice) : 'auto';
  } catch {
    return 'auto';
  }
}

export function setInboxAiProvider(choice: unknown): ExtractionProviderChoice {
  if (!CHOICES.includes(choice as ExtractionProviderChoice)) throw new InboxAiError('المزوّد غير معروف.');
  const raw = readRawSettings() as { inbox?: Record<string, unknown> };
  updateSystemSettings({ inbox: { ...(raw.inbox ?? {}), aiProvider: choice } });
  return choice as ExtractionProviderChoice;
}

/** نص العنصر الذي يُرسل: النص، والرابط، واسم المرفق (لا بايتاته أبداً) */
export function inboxTextFor(item: InboxItem): string {
  return [item.text.trim(), item.url ? `رابط: ${item.url}` : '', item.attachment ? `مرفق: ${item.attachment.name} (${item.attachment.mime})` : ''].filter(Boolean).join('\n');
}

/**
 * Hint بالعربي: طلب التصنيف: تعليمات صارمة بـ JSON، واليوم بيومه (لفهم «الأحد» و«غداً»)، والمشاريع بمعرّفاتها،
 *               ونص العنصر منقّى وداخل وسم البيانات غير الموثوقة.
 */
export function buildClassifyRequest(item: InboxItem, projects: Array<{ id: string; name: string }>, today: string): { system: string; user: string } {
  const system = `أنت تصنّف فكرة ألقاها القائد في صندوق الوارد، لتقترح مكانها. هو من يعتمد، فاقتراحك لا يُنفَّذ وحده.
أعد JSON فقط، بلا أي نص قبله أو بعده، بهذا الشكل:
{"type":"task","title":"…","projectId":null,"due":null,"reason":"…"}
- type: «task» لعمل يجب أن يُنجز، و«decision» لقرار اتُّخذ، و«project» لفكرة مشروع أو منتج جديد، و«note» لمعلومة أو ملاحظة أو رابط للرجوع إليه.
- title: سطر واحد واضح بالعربية لا يزيد عن 120 حرفاً، يصلح عنواناً للمهمة أو القرار. للمهمة ابدأ بفعل أو مصدر («تجديد النطاق»)، وبلا عبارة الموعد.
- projectId: معرّف مشروع من القائمة أدناه إن كان النص عنه صراحة، وإلا null. لا تخترع معرّفاً.
- due: للمهمة وحدها، يوم بصيغة YYYY-MM-DD إن ذُكر موعد أو مدة، محسوباً من اليوم المعطى، وإلا null.
- reason: سبب اختيارك بجملة قصيرة بالعربية.
- لا تكتب أي كلمة مرور أو مفتاح أو رمز.
${UNTRUSTED_RULE_AR}`;
  const list = projects.length ? projects.slice(0, 60).map((p) => `- ${p.id}: ${p.name}`).join('\n') : '(لا مشاريع)';
  const text = redactSecrets(inboxTextFor(item)).text.slice(0, MAX_TEXT);
  const user = `اليوم: ${today} (${WEEKDAYS_AR[weekdayOf(today)]})\n\nالمشاريع:\n${list}\n\n${wrapUntrusted(`inbox:${item.id}`, text, MAX_TEXT + 200)}`;
  return { system, user };
}

/**
 * Hint بالعربي: قراءة رد الذكاء والتحقق منه. ترمي إن لم يكن JSON أو كان النوع أو العنوان غير صالحين،
 *               وتُسقط المشروع غير المعروف والموعد غير الصالح (ولغير المهمة) بدل أن ترفض الرد كله.
 */
export function parseClassifyReply(text: string, projectIds: Set<string>): Omit<InboxSuggestion, 'reasonAr'> & { reason: string } {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) throw new InboxAiReplyError('رد الذكاء ليس JSON.');
  let v: Record<string, unknown>;
  try {
    v = JSON.parse(text.slice(start, end + 1)) as Record<string, unknown>;
  } catch {
    throw new InboxAiReplyError('رد الذكاء ليس JSON صالحاً.');
  }
  if (!(INBOX_TYPES as readonly string[]).includes(String(v.type))) throw new InboxAiReplyError('نوع غير معروف في رد الذكاء.');
  const type = v.type as InboxType;
  const title = typeof v.title === 'string' ? redactSecrets(v.title.replace(/\s+/g, ' ').trim()).text.slice(0, 120) : '';
  if (title.length < 2) throw new InboxAiReplyError('رد الذكاء بلا عنوان.');
  const projectId = typeof v.projectId === 'string' && projectIds.has(v.projectId) ? v.projectId : null;
  const due = type === 'task' && isDay(v.due) ? (v.due as string) : null;
  const reason = typeof v.reason === 'string' ? redactSecrets(v.reason.replace(/\s+/g, ' ').trim()).text.slice(0, 150) : '';
  return { type, title, projectId, due, reason };
}

/**
 * Hint بالعربي: «✨ صنّف بالذكاء» لعنصر جديد: يستبدل اقتراحه باقتراح الذكاء (ويحفظ أي مزوّد أجاب). لا يعتمد شيئاً.
 */
export async function classifyInboxWithAi(
  tk: Buffer,
  id: string,
  chat: ExtractionChat,
  projects: Array<{ id: string; name: string }>,
  options: { dir?: string; now?: Date; today?: string; signal?: AbortSignal } = {}
): Promise<{ item: InboxItem; providerUsed: string }> {
  const dir = options.dir ?? resolveTasksDir();
  const now = options.now ?? new Date();
  const today = options.today ?? localDay(now);
  if (typeof id !== 'string' || !INBOX_ID.test(id)) throw new InboxAiError('معرّف عنصر الوارد غير صالح.');
  const item = readTasks(tk, dir).inbox.get(id);
  if (!item) throw new InboxAiError('عنصر الوارد غير موجود.');
  if (item.status !== 'new') throw new InboxAiError('يُصنَّف العنصر الجديد وحده.');
  if (!item.text.trim() && !item.url) {
    throw new InboxAiError(item.kind === 'voice' ? 'التسجيل بلا نص بعد: اكتب ما فيه بـ «✏️ تعديل» ثم صنّف (التحويل الآلي في المرحلة 6).' : 'لا نص يُصنَّف: أضف وصفاً بـ «✏️ تعديل».');
  }
  const { system, user } = buildClassifyRequest(item, projects, today);
  const reply = await chat(system, user, options.signal ?? new AbortController().signal);
  const r = parseClassifyReply(reply.text, new Set(projects.map((p) => p.id)));
  // العنصر قد يكون تغيّر أثناء انتظار المزوّد (اعتُمد أو حُذف على جهاز آخر بالمزامنة): لا نكتب فوقه
  const fresh = readTasks(tk, dir).inbox.get(id);
  if (!fresh || fresh.status !== 'new') throw new InboxAiError('تغيّر العنصر أثناء التصنيف (اعتُمد أو حُذف).');
  const who = reply.providerUsed || 'الذكاء';
  const suggestion: InboxSuggestion = { type: r.type, title: r.title, projectId: r.projectId, due: r.due, reasonAr: `✨ ${who}: ${r.reason || 'بلا سبب مذكور.'}`.slice(0, 200) };
  const next = validateInbox({ ...fresh, suggestion, updatedAt: now.toISOString() });
  return { item: writeTaskValue(tk, 'inbox', next, dir), providerUsed: who };
}
