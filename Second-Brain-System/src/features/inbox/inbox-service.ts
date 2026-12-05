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
import { INBOX_ID, INBOX_TYPES, cleanUrl, validateInbox, validateSuggestion, type InboxItem, type InboxType } from './inbox-types.ts';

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
  if (!t && !item.url) throw new InboxError('النص فارغ.');
  const next = wrap(() => validateInbox({ ...item, text: t, kind: item.url && !t ? 'link' : 'text', suggestion: classifyInbox({ text: t, url: item.url, today, projects }), updatedAt: now.toISOString() }));
  return writeTaskValue(tk, 'inbox', next, dir);
}

const NODE_TYPE: Record<Exclude<InboxType, 'task'>, KnowledgeNodeType> = { decision: 'decision', project: 'project', note: 'fact' };

function bodyOf(item: InboxItem): string {
  return [item.text.trim(), item.url ? `🔗 ${item.url}` : ''].filter(Boolean).join('\n\n');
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

/** حذف عنصر من الوارد. ما صار مهمة أو عقدة يبقى */
export function deleteInbox(tk: Buffer, id: string, dir: string = resolveTasksDir()): boolean {
  getItem(tk, id, dir);
  return removeTaskRecord('inbox', id, dir);
}

/** عدد الجديد (لشارة الزر و«بانتظار قرارك») */
export function inboxNewCount(tk: Buffer, dir: string = resolveTasksDir()): number {
  let n = 0;
  for (const it of readTasks(tk, dir).inbox.values()) if (it.status === 'new') n++;
  return n;
}
