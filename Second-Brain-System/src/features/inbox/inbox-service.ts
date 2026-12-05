/**
 * ============================================================================
 * الملف: src/features/inbox/inbox-service.ts
 * القسم: Features -> Inbox (صندوق الوارد الذكي، الإصدار 4.5.0 — docs/12 القسم 3.5)
 * Hint بالعربي: - الإلقاء السريع (captureInbox): نص أو رابط، يُصنَّف محلياً فوراً ويُحفظ «جديداً».
 *               - الاعتماد (fileInbox): القائد يختار النوع ويعدّل العنوان والمشروع والموعد، فيصير:
 *                   ✅ مهمة ← saveTask (والنص الأصلي والرابط في ملاحظاتها)،
 *                   🗳️ قرار، أو 💡 فكرة مشروع، أو 📝 ملاحظة ← عقدة معرفة (decision، أو project، أو fact)
 *                   بمصدر «يدوي» وإشارة إلى العنصر (origin.sourceRef = inbox:IN-…).
 *               - التجاهل والاسترجاع والحذف والتعديل (يُعاد التصنيف).
 *               - 4.5.1: المرفقات والتسجيل الصوتي (captureAttachment): البايتات في ملف مختوم (inbox-blobs.ts)، والعنصر يحمل
 *                 وصفه. حذف العنصر يحذف مرفقه (ما صار مهمة أو معرفة يبقى، ومعه اسم المرفق في نصه).
 *               لا يُنشأ شيء خارج الوارد إلا بالاعتماد.
 * ============================================================================
 */

import * as crypto from 'node:crypto';
import { redactSecrets } from '../../shared/secret-redaction.ts';
import { resolveKnowledgeDir, writeNode } from '../knowledge/knowledge-store.ts';
import type { KnowledgeNode, KnowledgeNodeType } from '../knowledge/knowledge-types.ts';
import { readTasks, removeTaskRecord, resolveTasksDir, writeTaskValue } from '../tasks/task-store.ts';
import { saveTask } from '../tasks/task-service.ts';
import { localDay } from '../tasks/task-types.ts';
import { classifyInbox } from './inbox-classify.ts';
import { removeBlob, writeBlob, MAX_ATTACHMENT_BYTES } from './inbox-blobs.ts';
import { INBOX_ID, INBOX_TYPES, cleanFileName, cleanMime, cleanUrl, validateInbox, validateSuggestion, type InboxItem, type InboxSuggestion, type InboxType } from './inbox-types.ts';

export class InboxError extends Error {}

export interface InboxDirs {
  tasks: string;
  knowledge: string;
}

export function defaultInboxDirs(): InboxDirs {
  return { tasks: resolveTasksDir(), knowledge: resolveKnowledgeDir() };
}

type Projects = Array<{ id: string; name: string }>;

const clean = (s: string) => redactSecrets(s).text;

function wrap<T>(fn: () => T): T {
  try {
    return fn();
  } catch (err) {
    if (err instanceof InboxError) throw err;
    throw new InboxError(err instanceof Error ? err.message : String(err));
  }
}

function getItem(tk: Buffer, id: string, dir: string): InboxItem {
  if (typeof id !== 'string' || !INBOX_ID.test(id)) throw new InboxError('معرّف عنصر الوارد غير صالح.');
  const item = readTasks(tk, dir).inbox.get(id);
  if (!item) throw new InboxError('عنصر الوارد غير موجود.');
  return item;
}

/**
 * Hint بالعربي: إلقاء فكرة أو رابط في الوارد. الرابط إن كان النص كله رابطاً يصير kind = link.
 *               الأسرار تُحذف من النص قبل الحفظ.
 */
export function captureInbox(
  tk: Buffer,
  input: { text?: unknown; url?: unknown },
  projects: Projects,
  dir: string = resolveTasksDir(),
  now: Date = new Date(),
  today: string = localDay(now)
): InboxItem {
  const raw = typeof input.text === 'string' ? input.text : '';
  let text = clean(raw).trim();
  let url = wrap(() => cleanUrl(input.url));
  // النص كله رابط واحد ← عنصر رابط بلا نص
  if (!url && /^https?:\/\/\S+$/.test(text)) {
    url = wrap(() => cleanUrl(text));
    text = '';
  }
  if (!text && !url) throw new InboxError('اكتب فكرة أو الصق رابطاً.');
  const item = wrap(() =>
    validateInbox({
      id: `IN-${crypto.randomBytes(6).toString('hex')}`,
      kind: url && !text ? 'link' : 'text',
      text,
      url,
      attachment: null,
      status: 'new',
      suggestion: classifyInbox({ text, url, today, projects }),
      filedAs: null,
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
      filedAt: null,
    })
  );
  return writeTaskValue(tk, 'inbox', item, dir);
}

/** تعديل نص عنصر جديد، فيُعاد تصنيفه */
export function updateInboxText(tk: Buffer, id: string, text: unknown, projects: Projects, dir: string = resolveTasksDir(), now: Date = new Date(), today: string = localDay(now)): InboxItem {
  const item = getItem(tk, id, dir);
  if (item.status !== 'new') throw new InboxError('يُعدَّل العنصر الجديد وحده.');
  const t = clean(typeof text === 'string' ? text : '').trim();
  if (!t && !item.url && !item.attachment) throw new InboxError('النص فارغ.');
  const kind = item.attachment ? item.kind : item.url && !t ? 'link' : 'text';
  const suggestion = item.attachment && !t ? attachmentSuggestion(item.kind as 'file' | 'voice', item.attachment.name, item.attachment.durationSec) : classifyInbox({ text: t, url: item.url, today, projects });
  const next = wrap(() => validateInbox({ ...item, text: t, kind, suggestion, updatedAt: now.toISOString() }));
  return writeTaskValue(tk, 'inbox', next, dir);
}

const NODE_TYPE: Record<Exclude<InboxType, 'task'>, KnowledgeNodeType> = { decision: 'decision', project: 'project', note: 'fact' };

function bodyOf(item: InboxItem): string {
  const att = item.attachment ? `${item.kind === 'voice' ? '🎙️ تسجيل صوتي' : '📎 مرفق'} في الوارد: ${item.attachment.name}` : '';
  return [item.text.trim(), item.url ? `🔗 ${item.url}` : '', att].filter(Boolean).join('\n\n');
}

function durationAr(sec: number | null): string {
  if (sec === null) return '';
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return m ? `${m}:${String(s).padStart(2, '0')} د` : `${s} ث`;
}

/** اقتراح عنصر المرفق بلا نص: ملاحظة باسم الملف، أو تسجيل ينتظر التحويل إلى نص */
function attachmentSuggestion(kind: 'file' | 'voice', name: string, durationSec: number | null): InboxSuggestion {
  if (kind === 'voice') {
    return { type: 'note', title: `🎙️ تسجيل صوتي${durationSec !== null ? ` (${durationAr(durationSec)})` : ''}`, projectId: null, due: null, reasonAr: 'تسجيل صوتي بانتظار التحويل إلى نص (المرحلة 6). اسمعه واكتب ما فيه إن شئت.' };
  }
  return { type: 'note', title: name.replace(/\.[A-Za-z0-9]{1,8}$/, '') || name, projectId: null, due: null, reasonAr: 'ملف مرفق: يُحفظ ملاحظة باسمه.' };
}

/**
 * Hint بالعربي: 4.5.1: إلقاء ملف أو تسجيل صوتي. البايتات تُختم في ملف منفصل (حتى 25MB)، والعنصر يحمل الاسم والنوع والحجم.
 *               نص مرافق (اختياري) يُصنَّف كالنص، وإلا فالاقتراح ملاحظة باسم الملف أو «تسجيل صوتي».
 */
export function captureAttachment(
  tk: Buffer,
  input: { kind: unknown; name?: unknown; mime?: unknown; data: Buffer; durationSec?: unknown; text?: unknown },
  projects: Projects,
  dir: string = resolveTasksDir(),
  now: Date = new Date(),
  today: string = localDay(now)
): InboxItem {
  const kind = input.kind === 'voice' ? 'voice' : input.kind === 'file' ? 'file' : null;
  if (!kind) throw new InboxError('نوع المرفق: ملف أو تسجيل صوتي.');
  if (!Buffer.isBuffer(input.data) || !input.data.length) throw new InboxError('المرفق فارغ.');
  if (input.data.length > MAX_ATTACHMENT_BYTES) throw new InboxError('المرفق أكبر من 25MB.');
  const mime = cleanMime(input.mime);
  // Chrome يسجّل webm و Safari (الماك) mp4، فالامتداد من النوع
  const ext = mime === 'audio/mp4' ? 'm4a' : mime === 'audio/ogg' ? 'ogg' : mime === 'audio/mpeg' ? 'mp3' : 'webm';
  const hm = `${String(now.getHours()).padStart(2, '0')}-${String(now.getMinutes()).padStart(2, '0')}`;
  const name = kind === 'voice' ? `تسجيل-${today}-${hm}.${ext}` : cleanFileName(input.name);
  if (kind === 'voice' && !mime.startsWith('audio/')) throw new InboxError('التسجيل الصوتي يجب أن يكون صوتاً.');
  const d = input.durationSec === undefined || input.durationSec === null ? null : Math.max(0, Math.round(Number(input.durationSec) || 0));
  const text = clean(typeof input.text === 'string' ? input.text : '').trim();
  const blobId = wrap(() => writeBlob(tk, input.data, dir));
  try {
    const item = wrap(() =>
      validateInbox({
        id: `IN-${crypto.randomBytes(6).toString('hex')}`,
        kind,
        text,
        url: null,
        attachment: { id: blobId, name, mime, size: input.data.length, durationSec: kind === 'voice' ? d : null },
        status: 'new',
        suggestion: text ? classifyInbox({ text, url: null, today, projects }) : attachmentSuggestion(kind, name, kind === 'voice' ? d : null),
        filedAs: null,
        createdAt: now.toISOString(),
        updatedAt: now.toISOString(),
        filedAt: null,
      })
    );
    return writeTaskValue(tk, 'inbox', item, dir);
  } catch (err) {
    removeBlob(blobId, dir);
    throw err;
  }
}

/**
 * Hint بالعربي: الاعتماد. type والعنوان والمشروع والموعد من القائد (الافتراضي اقتراح التصنيف).
 *               المهمة تُنشأ بـ saveTask، والباقي عقدة معرفة يكتبها kk. يُرفض ما اعتُمد أو تُجوهل.
 */
export function fileInbox(
  tk: Buffer,
  kk: Buffer,
  id: string,
  choice: { type?: unknown; title?: unknown; projectId?: unknown; due?: unknown },
  dirs: InboxDirs = defaultInboxDirs(),
  now: Date = new Date(),
  today: string = localDay(now)
): { item: InboxItem; ref: string; type: InboxType } {
  const item = getItem(tk, id, dirs.tasks);
  if (item.status !== 'new') throw new InboxError(item.status === 'filed' ? 'اعتُمد هذا العنصر من قبل.' : 'العنصر متجاهَل: استرجعه أولاً.');
  const type = (choice.type ?? item.suggestion.type) as InboxType;
  if (!(INBOX_TYPES as readonly string[]).includes(type)) throw new InboxError('النوع: مهمة، أو قرار، أو فكرة مشروع، أو ملاحظة.');
  const title = clean(String(choice.title ?? item.suggestion.title ?? '')).trim() || item.suggestion.title;
  if (!title) throw new InboxError('العنوان مطلوب.');
  const projectId = choice.projectId === undefined ? item.suggestion.projectId : choice.projectId ? String(choice.projectId) : null;
  const due = choice.due === undefined ? item.suggestion.due : choice.due ? String(choice.due) : null;
  let ref: string;
  if (type === 'task') {
    const notes = bodyOf(item);
    const task = wrap(() => saveTask(tk, { title, due, projectId, notes: notes === title ? '' : notes }, dirs.tasks, now, today));
    ref = task.id;
  } else {
    const node: KnowledgeNode = {
      id: `K-IN-${item.id.slice(3)}`,
      type: NODE_TYPE[type],
      title: title.slice(0, 300),
      body: bodyOf(item).slice(0, 20000),
      projectId,
      source: 'manual',
      status: 'active',
      confidence: 'confirmed',
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
      origin: { sourceRef: `inbox:${item.id}` },
    };
    ref = wrap(() => writeNode(kk, node, dirs.knowledge)).id;
  }
  const filed = wrap(() =>
    validateInbox({
      ...item,
      status: 'filed',
      suggestion: validateSuggestion({ ...item.suggestion, type, title, projectId, due }),
      filedAs: { type, ref },
      filedAt: now.toISOString(),
      updatedAt: now.toISOString(),
    })
  );
  return { item: writeTaskValue(tk, 'inbox', filed, dirs.tasks), ref, type };
}

/** تجاهل عنصر (يبقى في «المتجاهَلة» ليُسترجع) */
export function dismissInbox(tk: Buffer, id: string, dir: string = resolveTasksDir(), now: Date = new Date()): InboxItem {
  const item = getItem(tk, id, dir);
  if (item.status !== 'new') throw new InboxError('يُتجاهل العنصر الجديد وحده.');
  return writeTaskValue(tk, 'inbox', { ...item, status: 'dismissed', updatedAt: now.toISOString() }, dir);
}

/** استرجاع متجاهَل إلى «جديد» */
export function restoreInbox(tk: Buffer, id: string, dir: string = resolveTasksDir(), now: Date = new Date()): InboxItem {
  const item = getItem(tk, id, dir);
  if (item.status !== 'dismissed') throw new InboxError('يُسترجع المتجاهَل وحده.');
  return writeTaskValue(tk, 'inbox', { ...item, status: 'new', updatedAt: now.toISOString() }, dir);
}

/** حذف عنصر من الوارد ومرفقه. ما صار مهمة أو عقدة يبقى */
export function deleteInbox(tk: Buffer, id: string, dir: string = resolveTasksDir()): boolean {
  const item = getItem(tk, id, dir);
  if (item.attachment) removeBlob(item.attachment.id, dir);
  return removeTaskRecord('inbox', id, dir);
}

/** عدد الجديد (لشارة الزر و«بانتظار قرارك») */
export function inboxNewCount(tk: Buffer, dir: string = resolveTasksDir()): number {
  let n = 0;
  for (const it of readTasks(tk, dir).inbox.values()) if (it.status === 'new') n++;
  return n;
}
