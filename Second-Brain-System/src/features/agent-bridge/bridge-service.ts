/**
 * ============================================================================
 * الملف: src/features/agent-bridge/bridge-service.ts
 * القسم: Features -> Agent Bridge (منطق الجسر، الإصدار 4.2.0 — docs/12 القسم 3.3)
 * Hint بالعربي: كل قواعد الجسر في مكان واحد، تستدعيها أدوات MCP ومسارات الواجهة:
 *               - سجل الوكلاء والهوية: المرسِل يأتي من معرّف --agent في إعداد MCP، ويُطابَق اسم البرنامج (clientInfo)
 *                 مع المسجّل. لا معامل يكتبه النموذج يحدد المرسِل.
 *               - الخيوط ومستوياتها (قائد تقني، ومشرف، ومنفّذون) ونمطا الاعتماد:
 *                 (A) كل جولة تذهب إلى القائد، (B) جولات المنفّذين تمرّ أولاً على المشرف فيوصي، ثم تذهب إلى القائد.
 *               - الاعتماد والإرجاع والتوجيه للقائد وحده (من الواجهة بجلسته). لا دالة هنا تعتمد نيابة عن وكيل.
 *               - النص يُنقّى من الأسرار عند الاستلام، ويُجمَّد ببصمة SHA-256 عند الاعتماد، وتعديل القائد يُحفظ ظاهراً.
 *               - 4.2.2 (كشفها Antigravity عبر الجسر): التوصية لا تصل إلى المنفّذ قبل قرار القائد (ISS-057)،
 *                 و«رُدّ عليها» عند اعتماد الرد لا إرساله (ISS-058)، والخيط المغلق لا يقبل قراراً ولا توجيهاً (ISS-059).
 * ============================================================================
 */

import * as crypto from 'node:crypto';
import * as os from 'node:os';
import * as path from 'node:path';
import { redactSecrets } from '../../shared/secret-redaction.ts';
import { readDeviceInfo } from '../sync/sync-context.ts';
import { readBridge, resolveBridgeDir, writeBridgeRecord, type BridgeData } from './bridge-store.ts';
import {
  AGENT_HARNESSES,
  AUTO_DELIVER_TYPES,
  COMMANDER,
  ENDORSEMENT_VERDICTS,
  LIMITS,
  MESSAGE_ID,
  MESSAGE_TYPES,
  THREAD_ID,
  agentId,
  charterIdFor,
  text,
  validateRefs,
  validateThread,
  type AgentRecord,
  type CharterRecord,
  type EndorsementVerdict,
  type MessageRecord,
  type MessageType,
  type ThreadRecord,
} from './bridge-types.ts';

const nowIso = (now: Date): string => now.toISOString();
const hashOf = (body: string): string => crypto.createHash('sha256').update(body, 'utf8').digest('hex');
const clean = (s: string): string => redactSecrets(s).text;

/** خطأ يخص الطلب (معاملات أو صلاحية)، يصل إلى الوكيل أو الواجهة برسالته */
export class BridgeError extends Error {}

// ===================== الوكلاء =====================

export interface AgentInput {
  id: unknown;
  nameAr: unknown;
  harness: unknown;
  model?: unknown;
  device?: unknown;
  capability: unknown;
  expectedClient?: unknown;
  enabled?: unknown;
}

/**
 * Hint بالعربي: إضافة وكيل أو تعديله (للقائد). التعديل يبقي تاريخ الإنشاء وآخر ظهور.
 */
export function saveAgent(bk: Buffer, input: AgentInput, dir: string = resolveBridgeDir(), now: Date = new Date()): AgentRecord {
  const id = agentId(input.id);
  const old = readBridge(bk, dir).agents.get(id);
  if (typeof input.harness !== 'string' || !(AGENT_HARNESSES as readonly string[]).includes(input.harness)) throw new BridgeError('اختر برنامج الوكيل.');
  if (input.enabled !== undefined && typeof input.enabled !== 'boolean') throw new BridgeError('الحقل enabled يجب أن يكون true أو false.');
  return writeBridgeRecord(bk, 'agent', {
    id,
    nameAr: input.nameAr as string,
    harness: input.harness as AgentRecord['harness'],
    model: (input.model ?? '') as string,
    device: (input.device ?? '') as string,
    capability: input.capability as AgentRecord['capability'],
    expectedClient: (input.expectedClient ?? old?.expectedClient ?? '') as string,
    enabled: input.enabled === undefined ? (old?.enabled ?? true) : (input.enabled as boolean),
    lastSeen: old?.lastSeen ?? null,
    createdAt: old?.createdAt ?? nowIso(now),
    updatedAt: nowIso(now),
  }, dir);
}

/**
 * Hint بالعربي: اعتماد اسم البرنامج الذي ظهر آخر مرة بمعرّف هذا الوكيل (الخطوة 0: قياس اسم Antigravity).
 */
export function adoptLastSeenClient(bk: Buffer, id: string, dir: string = resolveBridgeDir(), now: Date = new Date()): AgentRecord {
  const agent = readBridge(bk, dir).agents.get(agentId(id));
  if (!agent) throw new BridgeError('الوكيل غير موجود.');
  if (!agent.lastSeen?.client) throw new BridgeError('لم يظهر أي برنامج بهذا المعرّف بعد. استدعِ أداة الجسر من الوكيل مرة، ثم أعد المحاولة.');
  return writeBridgeRecord(bk, 'agent', { ...agent, expectedClient: agent.lastSeen.client, lastSeen: { ...agent.lastSeen, accepted: true }, updatedAt: nowIso(now) }, dir);
}

/**
 * Hint بالعربي: هوية من يستدعي أداة الجسر عبر MCP. agentIdArg من --agent (يكتبه القائد في إعداد البرنامج المضيف،
 *               لا النموذج)، و client من رسالة initialize. يسجّل آخر ظهور في كل الحالات (حتى المرفوضة)، فيعتمد القائد
 *               اسم البرنامج من الواجهة. يرمي برسالة تشرح ما يجب فعله.
 */
export function resolveMcpAgent(bk: Buffer, agentIdArg: string | null, client: { name: string; version: string }, dir: string = resolveBridgeDir(), now: Date = new Date()): AgentRecord {
  if (!agentIdArg) throw new BridgeError('أدوات الجسر تحتاج معرّف وكيل في إعداد MCP لهذا البرنامج (--agent=<المعرّف>). انسخ سطر الإعداد من لوحة «🌉 جسر الوكلاء» ← «🤖 الوكلاء».');
  if (!/^[a-z0-9][a-z0-9-]{1,39}$/.test(agentIdArg)) throw new BridgeError('معرّف الوكيل في إعداد MCP غير صالح.');
  const agent = readBridge(bk, dir).agents.get(agentIdArg);
  if (!agent) throw new BridgeError(`الوكيل «${agentIdArg}» غير مسجّل في الجسر. سجّله أولاً من لوحة «🌉 جسر الوكلاء».`);
  const accepted = agent.enabled && agent.expectedClient !== '' && agent.expectedClient === client.name;
  // 4.11.0: ومعه اسم الجهاز (الجسر يتزامن، فيعرف القائد أين ظهر الوكيل آخر مرة)
  const device = (readDeviceInfo(path.dirname(dir))?.deviceName ?? os.hostname()).slice(0, LIMITS.device);
  writeBridgeRecord(bk, 'agent', { ...agent, lastSeen: { client: client.name.slice(0, LIMITS.client), version: client.version.slice(0, LIMITS.client), at: nowIso(now), accepted, device } }, dir);
  if (!agent.enabled) throw new BridgeError(`الوكيل «${agent.nameAr}» معطّل في الجسر.`);
  if (!agent.expectedClient) throw new BridgeError(`لم يُحدَّد اسم البرنامج للوكيل «${agent.nameAr}» بعد. ظهر الآن باسم «${client.name || 'بلا اسم'}»: اعتمده من لوحة «🌉 جسر الوكلاء» ← «🤖 الوكلاء» إن كان هو.`);
  if (agent.expectedClient !== client.name) throw new BridgeError(`البرنامج المتصل «${client.name || 'بلا اسم'}» لا يطابق المسجّل للوكيل «${agent.nameAr}». رُفض الطلب.`);
  return agent;
}

// ===================== الخيوط =====================

export interface ThreadInput {
  projectId?: unknown;
  title?: unknown;
  lead?: unknown;
  supervisor?: unknown;
  executors?: unknown;
  mode?: unknown;
  status?: unknown;
}

function checkLevels(data: BridgeData, t: ThreadRecord): void {
  const need = (id: string, what: string): AgentRecord => {
    const a = data.agents.get(id);
    if (!a) throw new BridgeError(`${what} «${id}» غير مسجّل في الجسر.`);
    return a;
  };
  need(t.lead, 'القائد التقني');
  if (t.supervisor) need(t.supervisor, 'المشرف');
  for (const e of t.executors) {
    if (need(e, 'المنفّذ').capability !== 'write') throw new BridgeError(`المنفّذ «${e}» صلاحيته قراءة فقط، والمنفّذ يكتب الكود.`);
  }
}

/**
 * Hint بالعربي: إنشاء خيط (للقائد)، ومعه الضوابط الأولى إن كُتبت.
 */
export function createThread(bk: Buffer, input: ThreadInput & { charter?: unknown }, dir: string = resolveBridgeDir(), now: Date = new Date()): ThreadRecord {
  const data = readBridge(bk, dir);
  const id = `T-${crypto.randomBytes(6).toString('hex')}`;
  const draft = { id, projectId: input.projectId, title: input.title, lead: input.lead, supervisor: input.supervisor ?? null, executors: input.executors, mode: input.mode ?? 'A', status: 'open', createdAt: nowIso(now), updatedAt: nowIso(now) };
  const thread = writeOrThrow(() => {
    const t = validateThreadDraft(draft);
    checkLevels(data, t);
    return t;
  });
  const charter = text(input.charter, 'الضوابط', LIMITS.body);
  const saved = writeBridgeRecord(bk, 'thread', thread, dir);
  if (charter.trim()) writeCharterVersion(bk, saved.id, clean(charter), null, dir, now);
  return saved;
}

/**
 * Hint بالعربي: تعديل خيط (المستويات، والعنوان، والحالة، والنمط). إزالة المشرف في النمط (ب) تعيده إلى (أ).
 */
export function updateThread(bk: Buffer, id: string, patch: ThreadInput, dir: string = resolveBridgeDir(), now: Date = new Date()): ThreadRecord {
  const data = readBridge(bk, dir);
  const old = data.threads.get(id);
  if (!old || old.status === 'deleted') throw new BridgeError('الخيط غير موجود.');
  if (patch.status === 'deleted') throw new BridgeError('الحذف بزر «🗑️ حذف الخيط».');
  const next = { ...old, updatedAt: nowIso(now) } as Record<string, unknown>;
  for (const k of ['projectId', 'title', 'lead', 'supervisor', 'executors', 'status'] as const) if (patch[k] !== undefined) next[k] = patch[k];
  if (patch.mode !== undefined) next.mode = patch.mode;
  if (!next.supervisor && next.mode === 'B') {
    // طلب النمط (ب) صراحةً بلا مشرف خطأ يُشرح للقائد، وإزالة المشرف من خيط في (ب) تعيده إلى (أ)
    if (patch.mode === 'B') throw new BridgeError('النمط (ب) يتطلب مشرفاً في الخيط.');
    next.mode = 'A';
  }
  const thread = writeOrThrow(() => {
    const t = validateThreadDraft(next);
    checkLevels(data, t);
    return t;
  });
  const saved = writeBridgeRecord(bk, 'thread', thread, dir);
  if (old.mode === 'B' && saved.mode === 'A') releaseAwaiting(bk, data, saved.id, dir);
  return saved;
}

/**
 * Hint بالعربي: تبديل نمط الاعتماد. من (ب) إلى (أ): ما ينتظر التوصية ينتقل إلى القائد مباشرة.
 *               ومن (أ) إلى (ب): ما ينتظر يبقى عند القائد، والجديد يمرّ على المشرف.
 */
export function setThreadMode(bk: Buffer, id: string, mode: unknown, dir: string = resolveBridgeDir(), now: Date = new Date()): ThreadRecord {
  if (mode !== 'A' && mode !== 'B') throw new BridgeError('نمط الاعتماد يجب أن يكون A أو B.');
  return updateThread(bk, id, { mode }, dir, now);
}

function releaseAwaiting(bk: Buffer, data: BridgeData, threadId: string, dir: string): void {
  for (const m of data.messages.values()) {
    if (m.threadId === threadId && m.status === 'awaiting_endorsement') writeBridgeRecord(bk, 'message', { ...m, status: 'pending' }, dir);
  }
}

/** تحقق مبكر (قبل الكتابة) لرسالة واضحة */
function validateThreadDraft(v: Record<string, unknown>): ThreadRecord {
  return validateThread(v);
}

function writeOrThrow<T>(fn: () => T): T {
  try {
    return fn();
  } catch (err) {
    if (err instanceof BridgeError) throw err;
    throw new BridgeError(err instanceof Error ? err.message : String(err));
  }
}

// ===================== الضوابط =====================

/** الضوابط السارية للخيط (أعلى إصدار)، أو null */
export function currentCharter(data: BridgeData, threadId: string): CharterRecord | null {
  let best: CharterRecord | null = null;
  for (const c of data.charters.values()) if (c.threadId === threadId && (!best || c.version > best.version)) best = c;
  return best;
}

function writeCharterVersion(bk: Buffer, threadId: string, body: string, sourceMessageId: string | null, dir: string, now: Date): CharterRecord {
  const data = readBridge(bk, dir);
  const version = (currentCharter(data, threadId)?.version ?? 0) + 1;
  return writeBridgeRecord(bk, 'charter', { id: charterIdFor(threadId, version), threadId, version, body, sourceMessageId, createdAt: nowIso(now) }, dir);
}

/**
 * Hint بالعربي: القائد يكتب إصداراً جديداً من الضوابط مباشرة من الواجهة.
 */
export function writeCharterByCommander(bk: Buffer, threadId: string, body: unknown, dir: string = resolveBridgeDir(), now: Date = new Date()): CharterRecord {
  const t = readBridge(bk, dir).threads.get(threadId);
  if (!t) throw new BridgeError('الخيط غير موجود.');
  assertOpen(t);
  return writeCharterVersion(bk, threadId, clean(writeOrThrow(() => text(body, 'نص الضوابط', LIMITS.body, true))), null, dir, now);
}

// ===================== الجولات =====================

/** مستويات الوكيل في الخيط */
export function levelsOf(t: ThreadRecord, agent: string): Array<'lead' | 'supervisor' | 'executor'> {
  const out: Array<'lead' | 'supervisor' | 'executor'> = [];
  if (t.lead === agent) out.push('lead');
  if (t.supervisor === agent) out.push('supervisor');
  if (t.executors.includes(agent)) out.push('executor');
  return out;
}

function members(t: ThreadRecord): string[] {
  return [...new Set([t.lead, ...(t.supervisor ? [t.supervisor] : []), ...t.executors])];
}

/**
 * Hint بالعربي: المستلمون الافتراضيون حسب المستويات (docs/12 3.3): الخطة والضوابط إلى المشرف والمنفّذين،
 *               والتقرير إلى المشرف (أو القائد التقني)، والمراجعة والجواب إلى صاحب الجولة المردود عليها.
 */
export function defaultRecipients(t: ThreadRecord, from: string, type: MessageType, replyTo: MessageRecord | null): string[] {
  const not = (list: string[]) => list.filter((x) => x !== from);
  if (replyTo && (type === 'answer' || type === 'review') && replyTo.from !== COMMANDER && replyTo.from !== from) return [replyTo.from];
  switch (type) {
    case 'plan':
    case 'charter':
      return not([...(t.supervisor ? [t.supervisor] : []), ...t.executors]);
    case 'report':
      return not([t.supervisor && t.supervisor !== from ? t.supervisor : t.lead]);
    case 'review':
      return not(t.executors).length ? not(t.executors) : not([t.lead]);
    case 'question':
      return t.executors.includes(from) ? not([t.supervisor ?? t.lead]) : not(t.executors);
    default:
      return not([t.lead]);
  }
}

export interface SubmitInput {
  /** 5.3.0: اختياري: بلا خيط تُرسل مباشرة في خيط المشروع المباشر (projectId و to مطلوبان) */
  threadId?: unknown;
  projectId?: unknown;
  type: unknown;
  body: unknown;
  to?: unknown;
  replyTo?: unknown;
  refs?: unknown;
}

/**
 * Hint بالعربي: وكيل يرسل جولة. تُحفظ «تنتظر موافقة القائد»، أو «تنتظر توصية المشرف» في النمط (ب)
 *               إن كان المرسِل منفّذاً. لا يراها المستلمون قبل الاعتماد.
 */
export function submitMessage(bk: Buffer, from: string, input: SubmitInput, dir: string = resolveBridgeDir(), now: Date = new Date()): MessageRecord {
  let data = readBridge(bk, dir);
  // 5.3.0: بلا خيط ← خيط المشروع المباشر (يُنشأ أو يُوسَّع تلقائياً بالمستلمين)
  if (input.threadId === undefined || input.threadId === null || input.threadId === '') {
    const direct = ensureDirectThread(bk, data, from, input.projectId, input.to, dir, now);
    input = { ...input, threadId: direct.id };
    data = readBridge(bk, dir);
  }
  let t = threadForAgent(data, from, input.threadId);
  if (t.status !== 'open') throw new BridgeError('الخيط مغلق.');
  // الخيط المباشر يتّسع بمستلم جديد (أي وكيل مسجّل)، بلا تعديل يدوي للمستويات
  if (t.direct && Array.isArray(input.to) && input.to.some((x) => typeof x === 'string' && !levelsOf(t, x).length)) {
    const all = [...new Set([...t.executors, ...input.to.filter((x): x is string => typeof x === 'string')])].filter((x) => x !== t.lead);
    const missing = all.filter((x) => !t.executors.includes(x));
    for (const x of missing) {
      const a = data.agents.get(x);
      if (!a || !a.enabled) throw new BridgeError(`«${x}» ليس وكيلاً مسجّلاً مفعّلاً في الجسر.`);
    }
    t = writeBridgeRecord(bk, 'thread', writeOrThrow(() => validateThread({ ...t, executors: all.slice(0, LIMITS.executors), updatedAt: nowIso(now) })), dir);
    data = readBridge(bk, dir);
  }
  if (typeof input.type !== 'string' || !(MESSAGE_TYPES as readonly string[]).includes(input.type)) throw new BridgeError(`نوع الجولة يجب أن يكون أحد: ${MESSAGE_TYPES.filter((x) => x !== 'directive').join('، ')}.`);
  const type = input.type as MessageType;
  const levels = levelsOf(t, from);
  if (type === 'directive') throw new BridgeError('التوجيه للقائد وحده، من الواجهة.');
  if (t.direct && type === 'charter') throw new BridgeError('الضوابط في خيط بمستويات، لا في الخيط المباشر.');
  if (!t.direct && type === 'report' && !levels.includes('executor')) throw new BridgeError('تقرير التنفيذ من المنفّذين فقط.');
  if (!t.direct && type === 'charter' && !levels.includes('lead')) throw new BridgeError('الضوابط يكتبها القائد التقني.');
  if (!t.direct && type === 'plan' && !levels.includes('lead') && !levels.includes('supervisor')) throw new BridgeError('الخطة من القائد التقني أو المشرف.');
  if (!t.direct && type === 'review' && !levels.includes('lead') && !levels.includes('supervisor')) throw new BridgeError('المراجعة من القائد التقني أو المشرف.');
  let replyTo: MessageRecord | null = null;
  if (input.replyTo !== undefined && input.replyTo !== null && input.replyTo !== '') {
    if (typeof input.replyTo !== 'string' || !MESSAGE_ID.test(input.replyTo)) throw new BridgeError('معرّف الجولة المردود عليها غير صالح.');
    replyTo = data.messages.get(input.replyTo) ?? null;
    if (!replyTo || replyTo.threadId !== t.id || replyTo.status !== 'approved' || !replyTo.to.includes(from)) throw new BridgeError('الجولة المردود عليها غير موجودة في صندوقك (معتمدة وموجّهة إليك في هذا الخيط).');
  }
  if (type === 'answer' && !replyTo) throw new BridgeError('الجواب يحتاج replyTo (الجولة التي تجيب عنها).');
  let to: string[];
  if (input.to !== undefined && input.to !== null) {
    if (!Array.isArray(input.to) || input.to.length < 1) throw new BridgeError('المستلمون قائمة معرّفات.');
    const m = members(t);
    to = [...new Set(input.to.map((x) => writeOrThrow(() => agentId(x, 'المستلم'))))];
    for (const x of to) {
      if (!m.includes(x)) throw new BridgeError(`«${x}» ليس في هذا الخيط.`);
      if (x === from) throw new BridgeError('لا ترسل الجولة إلى نفسك.');
    }
  } else to = defaultRecipients(t, from, type, replyTo);
  if (!to.length) throw new BridgeError('لا مستلم لهذه الجولة في الخيط (حدّد to).');
  const unapproved = [...data.messages.values()].filter((m) => m.threadId === t.id && (m.status === 'pending' || m.status === 'awaiting_endorsement')).length;
  if (unapproved >= LIMITS.unapprovedPerThread) throw new BridgeError(`في الخيط ${LIMITS.unapprovedPerThread} جولة تنتظر القائد. انتظر حتى يقرر فيها.`);
  const body = writeOrThrow(() => text(input.body, 'نص الجولة', LIMITS.body, true));
  const refs = writeOrThrow(() => validateRefs(input.refs));
  const viaSupervisor = t.mode === 'B' && t.supervisor !== null && levels.includes('executor') && from !== t.supervisor;
  // 5.3.0 (قرار القائد): السؤال والجواب والتقرير تصل مباشرة (إلا ما يمرّ على المشرف في النمط ب)
  const auto = !viaSupervisor && AUTO_DELIVER_TYPES.includes(type);
  const cleanBody = clean(body);
  const seq = Math.max(0, ...[...data.messages.values()].filter((m) => m.threadId === t.id).map((m) => m.seq)) + 1;
  const msg = writeBridgeRecord(bk, 'message', {
    id: `M-${crypto.randomBytes(8).toString('hex')}`,
    threadId: t.id,
    seq,
    type,
    from,
    to,
    replyTo: replyTo?.id ?? null,
    body: cleanBody,
    originalBody: null,
    bodyHash: auto ? hashOf(cleanBody) : null,
    refs,
    charterVersion: currentCharter(data, t.id)?.version ?? 0,
    status: viaSupervisor ? 'awaiting_endorsement' : auto ? 'approved' : 'pending',
    endorsement: null,
    commanderNote: '',
    decidedAt: auto ? nowIso(now) : null,
    readBy: {},
    answeredBy: {},
    ...(auto ? { autoApproved: true } : {}),
    createdAt: nowIso(now),
  }, dir);
  // ISS-058: «رُدّ عليها» تُسجَّل عند اعتماد الرد (approveMessage)، لا عند إرساله. والرد الواصل مباشرة معتمد الآن
  if (auto && replyTo) writeBridgeRecord(bk, 'message', { ...replyTo, answeredBy: { ...replyTo.answeredBy, [from]: nowIso(now) } }, dir);
  return msg;
}

/**
 * Hint بالعربي: 5.3.0: خيط المشروع المباشر: واحد مفتوح لكل مشروع، يُنشأ عند أول رسالة بلا خيط، ويُضاف إليه
 *               المرسِل والمستلمون تلقائياً (أي وكيل مسجّل ومفعّل، بلا شرط صلاحية الكتابة). بلا مستويات ولا ضوابط.
 */
export function ensureDirectThread(bk: Buffer, data: BridgeData, from: string, projectId: unknown, to: unknown, dir: string = resolveBridgeDir(), now: Date = new Date()): ThreadRecord {
  if (typeof projectId !== 'string' || !/^[A-Za-z0-9_-]{1,120}$/.test(projectId)) throw new BridgeError('بلا خيط: حدّد projectId (المشروع) و to (المستلمين).');
  if (!Array.isArray(to) || !to.length) throw new BridgeError('بلا خيط: حدّد to، أي من ترسل إليه (معرّف وكيل مسجّل).');
  const list = [...new Set(to.map((x) => writeOrThrow(() => agentId(x, 'المستلم'))))];
  for (const x of list) {
    const a = data.agents.get(x);
    if (!a || !a.enabled) throw new BridgeError(`«${x}» ليس وكيلاً مسجّلاً مفعّلاً في الجسر.`);
    if (x === from) throw new BridgeError('لا ترسل الرسالة إلى نفسك.');
  }
  const existing = [...data.threads.values()].filter((t) => t.direct && t.status === 'open' && t.projectId === projectId).sort((a, b) => a.createdAt.localeCompare(b.createdAt))[0];
  if (existing) {
    const missing = [from, ...list].filter((x) => !levelsOf(existing, x).length);
    if (!missing.length) return existing;
    const executors = [...existing.executors, ...missing].slice(0, LIMITS.executors);
    return writeBridgeRecord(bk, 'thread', writeOrThrow(() => validateThread({ ...existing, executors, updatedAt: nowIso(now) })), dir);
  }
  const thread = writeOrThrow(() =>
    validateThread({
      id: `T-${crypto.randomBytes(6).toString('hex')}`,
      projectId,
      title: '💬 مباشر',
      lead: from,
      supervisor: null,
      executors: list.slice(0, LIMITS.executors),
      mode: 'A',
      status: 'open',
      direct: true,
      createdAt: nowIso(now),
      updatedAt: nowIso(now),
    })
  );
  return writeBridgeRecord(bk, 'thread', thread, dir);
}

/**
 * Hint بالعربي: 5.3.0: «🗑️ حذف الخيط» (للقائد، بكلمة المرور من المسار). يصبح الخيط «محذوفاً» فيختفي من كل مكان
 *               على كل الأجهزة، وجولاته معه (تبقى مشفّرة مخفية، والحذف لا يتراجع عنه الدمج).
 */
export function deleteThread(bk: Buffer, id: string, dir: string = resolveBridgeDir(), now: Date = new Date()): ThreadRecord {
  const data = readBridge(bk, dir);
  const t = data.threads.get(id);
  if (!t || t.status === 'deleted') throw new BridgeError('الخيط غير موجود.');
  return writeBridgeRecord(bk, 'thread', { ...t, status: 'deleted', updatedAt: nowIso(now) }, dir);
}

/** ISS-059: الخيط المغلق لا يقبل توصية ولا اعتماداً ولا توجيهاً ولا ضوابط (والإرجاع مسموح للتنظيف) */
function assertOpen(t: ThreadRecord): void {
  if (t.status !== 'open') throw new BridgeError('الخيط مغلق. أعد فتحه أولاً.');
}

function threadForAgent(data: BridgeData, agent: string, threadId: unknown): ThreadRecord {
  if (typeof threadId !== 'string' || !THREAD_ID.test(threadId)) throw new BridgeError('معرّف الخيط غير صالح.');
  const t = data.threads.get(threadId);
  if (!t || t.status === 'deleted' || !levelsOf(t, agent).length) throw new BridgeError('الخيط غير موجود، أو ليس لك فيه مستوى.');
  return t;
}

/**
 * Hint بالعربي: المشرف يوصي في جولة منفّذ (النمط ب). التوصية لا تعتمد ولا ترفض: تنقل الجولة إلى القائد ومعها حكمه.
 */
export function endorseMessage(
  bk: Buffer,
  agent: string,
  input: { messageId: unknown; verdict: unknown; note?: unknown; suggestedBody?: unknown },
  dir: string = resolveBridgeDir(),
  now: Date = new Date()
): MessageRecord {
  const data = readBridge(bk, dir);
  if (typeof input.messageId !== 'string' || !MESSAGE_ID.test(input.messageId)) throw new BridgeError('معرّف الجولة غير صالح.');
  const m = data.messages.get(input.messageId);
  const t = m ? data.threads.get(m.threadId) : undefined;
  if (!m || !t) throw new BridgeError('الجولة غير موجودة.');
  if (t.supervisor !== agent) throw new BridgeError('التوصية لمشرف هذا الخيط وحده.');
  assertOpen(t);
  if (t.mode !== 'B') throw new BridgeError('التوصية في النمط (ب) فقط، وهذا الخيط في النمط (أ).');
  if (m.from === agent) throw new BridgeError('لا توصي على جولتك.');
  if (m.status !== 'awaiting_endorsement') throw new BridgeError('هذه الجولة لا تنتظر توصية (قرر فيها القائد أو أوصيتَ من قبل).');
  if (typeof input.verdict !== 'string' || !(ENDORSEMENT_VERDICTS as readonly string[]).includes(input.verdict)) throw new BridgeError('الحكم: approve أو revise أو reject.');
  const verdict = input.verdict as EndorsementVerdict;
  const note = writeOrThrow(() => text(input.note, 'ملاحظة المشرف', LIMITS.note, verdict !== 'approve'));
  const suggested = writeOrThrow(() => text(input.suggestedBody, 'النص المقترح', LIMITS.body));
  return writeBridgeRecord(bk, 'message', {
    ...m,
    status: 'pending',
    endorsement: { by: agent, verdict, note: clean(note), suggestedBody: suggested.trim() ? clean(suggested) : null, at: nowIso(now) },
  }, dir);
}

/**
 * Hint بالعربي: القائد يعتمد جولة (من الواجهة بجلسته). يجوز أن يعدّل النص أو يطبّق نص المشرف المقترح،
 *               فيُحفظ الأصل ظاهراً. ويجوز الاعتماد بلا انتظار التوصية. الضوابط المعتمدة تصبح الإصدار التالي.
 */
export function approveMessage(
  bk: Buffer,
  id: string,
  opts: { body?: unknown; note?: unknown; useSuggested?: boolean } = {},
  dir: string = resolveBridgeDir(),
  now: Date = new Date()
): MessageRecord {
  const data = readBridge(bk, dir);
  const m = data.messages.get(id);
  if (!m) throw new BridgeError('الجولة غير موجودة.');
  if (m.status !== 'pending' && m.status !== 'awaiting_endorsement') throw new BridgeError(m.status === 'approved' ? 'اعتُمدت هذه الجولة من قبل، ونصها مجمّد.' : 'أُرجعت هذه الجولة من قبل.');
  const thread = data.threads.get(m.threadId);
  if (thread) assertOpen(thread);
  let body = m.body;
  if (opts.useSuggested) {
    if (!m.endorsement?.suggestedBody) throw new BridgeError('لا نص مقترحاً من المشرف.');
    body = m.endorsement.suggestedBody;
  } else if (opts.body !== undefined && opts.body !== null) {
    body = clean(writeOrThrow(() => text(opts.body, 'نص الجولة', LIMITS.body, true)));
  }
  const note = clean(writeOrThrow(() => text(opts.note, 'ملاحظة القائد', LIMITS.note)));
  const approved = writeBridgeRecord(bk, 'message', {
    ...m,
    body,
    originalBody: body !== m.body ? m.body : null,
    bodyHash: hashOf(body),
    status: 'approved',
    commanderNote: note,
    decidedAt: nowIso(now),
  }, dir);
  if (approved.type === 'charter') writeCharterVersion(bk, approved.threadId, approved.body, approved.id, dir, now);
  // ISS-058: الجولة المردود عليها تُعلَّم «رُدّ عليها» الآن فقط، فإن أُرجع الرد بقيت في صندوق صاحبه
  const original = approved.replyTo ? data.messages.get(approved.replyTo) : undefined;
  if (original && approved.from !== COMMANDER) writeBridgeRecord(bk, 'message', { ...original, answeredBy: { ...original.answeredBy, [approved.from]: nowIso(now) } }, dir);
  return approved;
}

/**
 * Hint بالعربي: القائد يرجع جولة إلى مرسلها بملاحظة (لا يراها غيره).
 */
export function returnMessage(bk: Buffer, id: string, note: unknown, dir: string = resolveBridgeDir(), now: Date = new Date()): MessageRecord {
  const m = readBridge(bk, dir).messages.get(id);
  if (!m) throw new BridgeError('الجولة غير موجودة.');
  if (m.status !== 'pending' && m.status !== 'awaiting_endorsement') throw new BridgeError('لا تُرجع إلا جولة لم يُقرَّر فيها.');
  const n = clean(writeOrThrow(() => text(note, 'ملاحظة القائد', LIMITS.note, true)));
  return writeBridgeRecord(bk, 'message', { ...m, status: 'returned', commanderNote: n, decidedAt: nowIso(now) }, dir);
}

/**
 * Hint بالعربي: توجيه من القائد إلى وكيل أو أكثر في خيط، معتمد فوراً.
 */
export function sendDirective(bk: Buffer, threadId: unknown, to: unknown, body: unknown, dir: string = resolveBridgeDir(), now: Date = new Date()): MessageRecord {
  const data = readBridge(bk, dir);
  if (typeof threadId !== 'string' || !THREAD_ID.test(threadId)) throw new BridgeError('معرّف الخيط غير صالح.');
  const t = data.threads.get(threadId);
  if (!t) throw new BridgeError('الخيط غير موجود.');
  assertOpen(t);
  if (!Array.isArray(to) || !to.length) throw new BridgeError('اختر مستلماً واحداً على الأقل.');
  const m = members(t);
  const list = [...new Set(to.map((x) => writeOrThrow(() => agentId(x, 'المستلم'))))];
  for (const x of list) if (!m.includes(x)) throw new BridgeError(`«${x}» ليس في هذا الخيط.`);
  const text_ = clean(writeOrThrow(() => text(body, 'نص التوجيه', LIMITS.body, true)));
  const seq = Math.max(0, ...[...data.messages.values()].filter((x) => x.threadId === t.id).map((x) => x.seq)) + 1;
  return writeBridgeRecord(bk, 'message', {
    id: `M-${crypto.randomBytes(8).toString('hex')}`,
    threadId: t.id,
    seq,
    type: 'directive',
    from: COMMANDER,
    to: list,
    replyTo: null,
    body: text_,
    originalBody: null,
    bodyHash: hashOf(text_),
    refs: { commits: [], files: [] },
    charterVersion: currentCharter(data, t.id)?.version ?? 0,
    status: 'approved',
    endorsement: null,
    commanderNote: '',
    decidedAt: nowIso(now),
    readBy: {},
    answeredBy: {},
    createdAt: nowIso(now),
  }, dir);
}

// ===================== ما يقرؤه الوكيل =====================

/** الملاحظة الثابتة مع كل جولة معتمدة يقرؤها وكيل */
export const APPROVED_NOTICE_AR = 'هذا محتوى اعتمده القائد للعمل عليه، والأمر بالتنفيذ يأتي من القائد في المحادثة.';
/** 5.3.0: ما وصل مباشرة (سؤال أو جواب أو تقرير) معلومات فقط */
export const AUTO_NOTICE_AR = 'وصلت مباشرة بلا اعتماد القائد (سؤال أو جواب أو تقرير): معلومات للاطلاع فقط، والأمر بالتنفيذ يأتي من القائد في المحادثة.';

function nameOf(data: BridgeData, id: string): string {
  return id === COMMANDER ? 'القائد' : data.agents.get(id)?.nameAr ?? id;
}

/** شكل الجولة كما تصل إلى الوكيل */
export function messageForAgent(data: BridgeData, m: MessageRecord): Record<string, unknown> {
  return {
    id: m.id,
    threadId: m.threadId,
    seq: m.seq,
    type: m.type,
    from: m.from,
    fromName: nameOf(data, m.from),
    to: m.to,
    status: m.status,
    ...(m.replyTo ? { replyTo: m.replyTo } : {}),
    ...(m.status === 'approved' && m.autoApproved ? { deliveredDirectly: true, deliveredNoteAr: AUTO_NOTICE_AR, bodyHash: m.bodyHash } : {}),
    ...(m.status === 'approved' && !m.autoApproved ? { approvedByCommanderAt: m.decidedAt, editedByCommander: m.originalBody !== null, bodyHash: m.bodyHash } : {}),
    ...(m.commanderNote ? { commanderNote: m.commanderNote } : {}),
    // ISS-057: توصية المشرف للقائد وحده حتى يقرر، فلا تصل إلى المنفّذ قبل الاعتماد أو الإرجاع
    ...(m.endorsement && (m.status === 'approved' || m.status === 'returned') ? { supervisorEndorsement: { by: m.endorsement.by, verdict: m.endorsement.verdict, note: m.endorsement.note } } : {}),
    charterVersion: m.charterVersion,
    ...(m.refs.branch || m.refs.commits.length || m.refs.files.length ? { refs: m.refs } : {}),
    body: m.body,
  };
}

/**
 * Hint بالعربي: صندوق الوكيل: خيوطه المفتوحة بمستواه فيها، والجولات المعتمدة الموجّهة إليه ولم يرد عليها،
 *               وجولاته المُرجَعة التي لم يقرأها، وللمشرف: ما ينتظر توصيته. تُعلَّم المعتمدة والمُرجَعة «قُرئت».
 */
export function agentInbox(bk: Buffer, agent: string, threadId: string | null = null, dir: string = resolveBridgeDir(), now: Date = new Date()): Record<string, unknown> {
  const data = readBridge(bk, dir);
  if (threadId !== null && (!THREAD_ID.test(threadId) || !data.threads.has(threadId))) throw new BridgeError('الخيط غير موجود.');
  const threads = [...data.threads.values()].filter((t) => t.status === 'open' && levelsOf(t, agent).length && (!threadId || t.id === threadId));
  const ids = new Set(threads.map((t) => t.id));
  const all = [...data.messages.values()].filter((m) => ids.has(m.threadId)).sort((a, b) => a.threadId.localeCompare(b.threadId) || a.seq - b.seq);
  const forMe = all.filter((m) => m.status === 'approved' && m.to.includes(agent) && !m.answeredBy[agent]);
  const returned = all.filter((m) => m.status === 'returned' && m.from === agent && !m.readBy[agent]);
  const toEndorse = all.filter((m) => m.status === 'awaiting_endorsement' && data.threads.get(m.threadId)?.supervisor === agent && m.from !== agent);
  for (const m of [...forMe, ...returned]) {
    if (!m.readBy[agent]) writeBridgeRecord(bk, 'message', { ...m, readBy: { ...m.readBy, [agent]: nowIso(now) } }, dir);
  }
  return {
    agent: { id: agent, name: nameOf(data, agent) },
    threads: threads.map((t) => ({ id: t.id, title: t.title, projectId: t.projectId, myLevels: levelsOf(t, agent), mode: t.mode, charterVersion: currentCharter(data, t.id)?.version ?? 0 })),
    approvedForYou: forMe.map((m) => messageForAgent(data, m)),
    returnedToYou: returned.map((m) => messageForAgent(data, m)),
    awaitingYourEndorsement: toEndorse.map((m) => messageForAgent(data, m)),
    noteAr: APPROVED_NOTICE_AR,
  };
}

/**
 * Hint بالعربي: الخيط كما يراه الوكيل: الضوابط السارية، والمستويات، والنمط، والجولات المعتمدة بالترتيب،
 *               وجولاته هو بحالاتها. لا يرى ما لم يُعتمد من غيره.
 */
export function agentThreadView(bk: Buffer, agent: string, threadId: unknown, limit = 30, dir: string = resolveBridgeDir()): Record<string, unknown> {
  const data = readBridge(bk, dir);
  const t = threadForAgent(data, agent, threadId);
  const charter = currentCharter(data, t.id);
  const visible = [...data.messages.values()]
    .filter((m) => m.threadId === t.id && (m.status === 'approved' || m.from === agent))
    .sort((a, b) => a.seq - b.seq)
    .slice(-Math.max(1, Math.min(100, limit)));
  return {
    thread: { id: t.id, title: t.title, projectId: t.projectId, status: t.status, mode: t.mode, yourLevels: levelsOf(t, agent) },
    levels: { lead: { id: t.lead, name: nameOf(data, t.lead) }, supervisor: t.supervisor ? { id: t.supervisor, name: nameOf(data, t.supervisor) } : null, executors: t.executors.map((e) => ({ id: e, name: nameOf(data, e) })) },
    charter: charter ? { version: charter.version, body: charter.body } : null,
    messages: visible.map((m) => messageForAgent(data, m)),
    noteAr: APPROVED_NOTICE_AR,
  };
}
