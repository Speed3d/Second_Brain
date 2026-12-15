/**
 * ============================================================================
 * الملف: src/features/agent-bridge/bridge-types.ts
 * القسم: Features -> Agent Bridge (جسر الوكلاء، الإصدار 4.2.0 — docs/12 القسم 3.3)
 * Hint بالعربي: أنواع الجسر والتحقق منها: الوكلاء، والخيوط بمستوياتها ونمط اعتمادها، والضوابط بإصداراتها،
 *               والجولات بدورة حياتها. كل قيمة تُقرأ من القرص أو تصل من MCP أو من الواجهة تمرّ بالتحقق هنا،
 *               فلا يُكتب شيء بشكل غير متوقع.
 * ============================================================================
 */

/** برامج الوكلاء المعروفة (النموذج ليس وكيلاً: يحتاج برنامجاً يشغّله) */
export const AGENT_HARNESSES = ['claude-code', 'antigravity', 'claude-code-ollama', 'other'] as const;
export type AgentHarness = (typeof AGENT_HARNESSES)[number];
export const HARNESS_LABELS_AR: Record<AgentHarness, string> = {
  'claude-code': 'Claude Code',
  antigravity: 'Antigravity',
  'claude-code-ollama': 'Claude Code على Ollama (ollama launch claude)',
  other: 'برنامج آخر',
};

/** صلاحية الوكيل: يكتب كوداً (يصلح منفّذاً) أو يقرأ ويراجع فقط */
export type AgentCapability = 'write' | 'read';

/** نمطا الاعتماد: (A) كل شيء يمرّ على القائد، (B) المشرف يوصي والقائد يعتمد */
export type ApprovalMode = 'A' | 'B';

export const MESSAGE_TYPES = ['plan', 'charter', 'report', 'review', 'question', 'answer', 'directive'] as const;
export type MessageType = (typeof MESSAGE_TYPES)[number];
export const MESSAGE_TYPE_LABELS_AR: Record<MessageType, string> = {
  plan: 'خطة',
  charter: 'ضوابط',
  report: 'تقرير تنفيذ',
  review: 'مراجعة',
  question: 'سؤال',
  answer: 'جواب',
  directive: 'توجيه من القائد',
};

export const MESSAGE_STATUSES = ['awaiting_endorsement', 'pending', 'approved', 'returned'] as const;
export type MessageStatus = (typeof MESSAGE_STATUSES)[number];
export const MESSAGE_STATUS_LABELS_AR: Record<MessageStatus, string> = {
  awaiting_endorsement: 'تنتظر توصية المشرف',
  pending: 'تنتظر موافقة القائد',
  approved: 'معتمدة',
  returned: 'أُرجعت بملاحظة',
};

export const ENDORSEMENT_VERDICTS = ['approve', 'revise', 'reject'] as const;
export type EndorsementVerdict = (typeof ENDORSEMENT_VERDICTS)[number];
export const VERDICT_LABELS_AR: Record<EndorsementVerdict, string> = { approve: 'موافق', revise: 'يحتاج تعديلاً', reject: 'مرفوض' };

/** المرسِل «القائد» في التوجيهات (ليس وكيلاً) */
export const COMMANDER = 'commander';

export const AGENT_ID = /^[a-z0-9][a-z0-9-]{1,39}$/;
export const THREAD_ID = /^T-[a-f0-9]{12}$/;
export const MESSAGE_ID = /^M-[a-f0-9]{16}$/;
/** 5.4.0: رسالة في غرفة المشروع */
export const POST_ID = /^P-[a-f0-9]{16}$/;
/** من يكتب في الغرفة: القائد، أو المساعد، أو وكيل مسجّل */
export const ROOM_AUTHORS = ['commander', 'assistant'] as const;
export const CHARTER_ID = /^C-[a-f0-9]{12}-v[0-9]{1,4}$/;
const COMMIT = /^[a-f0-9]{7,40}$/;
const BRANCH = /^[A-Za-z0-9._/-]{1,200}$/;

export const LIMITS = {
  body: 20000,
  note: 4000,
  title: 200,
  name: 60,
  model: 80,
  device: 60,
  client: 80,
  executors: 8,
  commits: 50,
  files: 100,
  unapprovedPerThread: 20,
} as const;

export interface AgentRecord {
  id: string;
  nameAr: string;
  harness: AgentHarness;
  model: string;
  device: string;
  capability: AgentCapability;
  /** اسم البرنامج كما يرسله في clientInfo عند initialize. فارغ = لم يُحدَّد بعد، فتُرفض أدوات الجسر له */
  expectedClient: string;
  enabled: boolean;
  /** آخر برنامج ظهر بهذا المعرّف (لاعتماد اسمه من الواجهة)، و device اسم الجهاز الذي ظهر عليه (4.11.0، فارغ قبلها) */
  lastSeen: { client: string; version: string; at: string; accepted: boolean; device: string } | null;
  createdAt: string;
  updatedAt: string;
}

export interface ThreadRecord {
  id: string;
  projectId: string;
  title: string;
  lead: string;
  supervisor: string | null;
  executors: string[];
  mode: ApprovalMode;
  /** 5.3.0: deleted = حذفه القائد (يبقى أثراً صغيراً حتى لا يعيده جهاز آخر، ولا يظهر في أي مكان) */
  status: 'open' | 'closed' | 'deleted';
  /** 5.3.0: خيط مباشر يُنشأ تلقائياً لكل مشروع حين يرسل وكيل إلى آخر بلا خيط (بلا مستويات ولا ضوابط) */
  direct?: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface CharterRecord {
  id: string;
  threadId: string;
  version: number;
  body: string;
  /** الجولة التي أنتجتها (null إن كتبها القائد في الواجهة) */
  sourceMessageId: string | null;
  createdAt: string;
}

export interface MessageRefs {
  branch?: string;
  commits: string[];
  files: string[];
}

export interface Endorsement {
  by: string;
  verdict: EndorsementVerdict;
  note: string;
  suggestedBody: string | null;
  at: string;
}

export interface MessageRecord {
  id: string;
  threadId: string;
  seq: number;
  type: MessageType;
  from: string;
  to: string[];
  replyTo: string | null;
  body: string;
  /** النص قبل تعديل القائد (null إن لم يُعدَّل) */
  originalBody: string | null;
  /** SHA-256 للنص المعتمد (null قبل الاعتماد) */
  bodyHash: string | null;
  refs: MessageRefs;
  charterVersion: number;
  status: MessageStatus;
  endorsement: Endorsement | null;
  commanderNote: string;
  decidedAt: string | null;
  /** وقت قراءة كل مستلم (وللمرسِل: قراءته لإرجاع جولته) */
  readBy: Record<string, string>;
  /** وقت رد كل مستلم (جولة بـ replyTo) */
  answeredBy: Record<string, string>;
  /** 5.3.0: وصلت مباشرة بلا اعتماد القائد (سؤال أو جواب أو تقرير، بقراره 2026-12-12) */
  autoApproved?: boolean;
  createdAt: string;
}

/**
 * 5.4.0 (docs/21): رسالة في «غرفة المشروع». بلا أنواع ولا اعتماد: مَن، ونص، ووقت، ومهمة اختيارية.
 * من القائد أو المساعد (من محادثة «القيادة» بالمشروع)، أو من وكيل (MCP). والحذف (القائد) يبقى عند الدمج.
 */
export interface PostRecord {
  id: string;
  projectId: string;
  from: string;
  /** اسم الجهاز الذي كُتبت عليه (للعرض) */
  device: string;
  body: string;
  /** 5.5.0+: المهمة التي تخصها الرسالة (null الآن) */
  taskId: string | null;
  deleted?: boolean;
  createdAt: string;
}

/** 5.3.0 (قرار القائد 2026-12-12): أنواع تصل مباشرة. والخطة والضوابط والمراجعة تنتظر الاعتماد */
export const AUTO_DELIVER_TYPES: readonly MessageType[] = ['question', 'answer', 'report'];

// ===================== أدوات التحقق =====================

function obj(v: unknown, what: string): Record<string, unknown> {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error(`${what} غير صالح.`);
  return v as Record<string, unknown>;
}

/** نص بحد أقصى. required: لا يقبل الفارغ */
export function text(v: unknown, what: string, max: number, required = false): string {
  if (v === undefined || v === null) v = '';
  if (typeof v !== 'string') throw new Error(`${what} يجب أن يكون نصاً.`);
  // محارف التحكم تُحذف عدا السطر الجديد والجدولة
  const clean = v.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').replace(/\r\n/g, '\n');
  if (clean.length > max) throw new Error(`${what} أطول من ${max} حرفاً.`);
  if (required && !clean.trim()) throw new Error(`${what} مطلوب.`);
  return clean;
}

function iso(v: unknown, what: string): string {
  if (typeof v !== 'string' || Number.isNaN(Date.parse(v))) throw new Error(`${what}: تاريخ غير صالح.`);
  return v;
}

function oneOf<T extends string>(v: unknown, list: readonly T[], what: string): T {
  if (typeof v !== 'string' || !(list as readonly string[]).includes(v)) throw new Error(`${what} يجب أن يكون أحد: ${list.join('، ')}.`);
  return v as T;
}

export function agentId(v: unknown, what = 'معرّف الوكيل'): string {
  if (typeof v !== 'string' || !AGENT_ID.test(v)) throw new Error(`${what} غير صالح (حروف إنجليزية صغيرة وأرقام وشرطة، من 2 إلى 40).`);
  return v;
}

function stamps(v: unknown, what: string): Record<string, string> {
  const o = v === undefined ? {} : obj(v, what);
  const out: Record<string, string> = {};
  for (const [k, t] of Object.entries(o)) {
    if (k !== COMMANDER) agentId(k);
    out[k] = iso(t, what);
  }
  return out;
}

export function validateAgent(v: unknown): AgentRecord {
  const o = obj(v, 'الوكيل');
  const lastSeen = o.lastSeen === null || o.lastSeen === undefined ? null : obj(o.lastSeen, 'آخر ظهور');
  return {
    id: agentId(o.id),
    nameAr: text(o.nameAr, 'اسم الوكيل', LIMITS.name, true),
    harness: oneOf(o.harness, AGENT_HARNESSES, 'البرنامج'),
    model: text(o.model, 'النموذج', LIMITS.model),
    device: text(o.device, 'الجهاز', LIMITS.device),
    capability: oneOf(o.capability, ['write', 'read'] as const, 'الصلاحية'),
    expectedClient: text(o.expectedClient, 'اسم البرنامج المتوقع', LIMITS.client).trim(),
    enabled: o.enabled !== false,
    lastSeen: lastSeen
      ? {
          client: text(lastSeen.client, 'البرنامج', LIMITS.client),
          version: text(lastSeen.version, 'الإصدار', LIMITS.client),
          at: iso(lastSeen.at, 'آخر ظهور'),
          accepted: lastSeen.accepted === true,
          device: lastSeen.device === undefined ? '' : text(lastSeen.device, 'جهاز آخر ظهور', LIMITS.device),
        }
      : null,
    createdAt: iso(o.createdAt, 'الإنشاء'),
    updatedAt: iso(o.updatedAt, 'التحديث'),
  };
}

export function validateThread(v: unknown): ThreadRecord {
  const o = obj(v, 'الخيط');
  if (typeof o.id !== 'string' || !THREAD_ID.test(o.id)) throw new Error('معرّف الخيط غير صالح.');
  if (!Array.isArray(o.executors) || o.executors.length < 1 || o.executors.length > LIMITS.executors) throw new Error(`المنفّذون: من 1 إلى ${LIMITS.executors}.`);
  const executors = [...new Set(o.executors.map((e) => agentId(e, 'معرّف المنفّذ')))];
  const supervisor = o.supervisor === null || o.supervisor === undefined || o.supervisor === '' ? null : agentId(o.supervisor, 'معرّف المشرف');
  if (supervisor && executors.includes(supervisor)) throw new Error('المنفّذ لا يكون مشرفاً على نفسه.');
  const mode = oneOf(o.mode, ['A', 'B'] as const, 'نمط الاعتماد');
  if (mode === 'B' && !supervisor) throw new Error('النمط (ب) يتطلب مشرفاً في الخيط.');
  return {
    id: o.id,
    projectId: text(o.projectId, 'المشروع', 200, true),
    title: text(o.title, 'عنوان الخيط', LIMITS.title, true),
    lead: agentId(o.lead, 'معرّف القائد التقني'),
    supervisor,
    executors,
    mode,
    status: oneOf(o.status, ['open', 'closed', 'deleted'] as const, 'حالة الخيط'),
    ...(o.direct === true ? { direct: true } : {}),
    createdAt: iso(o.createdAt, 'الإنشاء'),
    updatedAt: iso(o.updatedAt, 'التحديث'),
  };
}

export function validateCharter(v: unknown): CharterRecord {
  const o = obj(v, 'الضوابط');
  if (typeof o.id !== 'string' || !CHARTER_ID.test(o.id)) throw new Error('معرّف الضوابط غير صالح.');
  if (typeof o.threadId !== 'string' || !THREAD_ID.test(o.threadId)) throw new Error('خيط الضوابط غير صالح.');
  if (!Number.isInteger(o.version) || (o.version as number) < 1) throw new Error('إصدار الضوابط غير صالح.');
  if (o.id !== charterIdFor(o.threadId, o.version as number)) throw new Error('معرّف الضوابط لا يطابق خيطها وإصدارها.');
  const src = o.sourceMessageId === null || o.sourceMessageId === undefined ? null : o.sourceMessageId;
  if (src !== null && (typeof src !== 'string' || !MESSAGE_ID.test(src))) throw new Error('جولة الضوابط غير صالحة.');
  return { id: o.id, threadId: o.threadId, version: o.version as number, body: text(o.body, 'نص الضوابط', LIMITS.body, true), sourceMessageId: src as string | null, createdAt: iso(o.createdAt, 'الإنشاء') };
}

export function validateRefs(v: unknown): MessageRefs {
  if (v === undefined || v === null) return { commits: [], files: [] };
  const o = obj(v, 'المراجع');
  const out: MessageRefs = { commits: [], files: [] };
  if (o.branch !== undefined && o.branch !== null && o.branch !== '') {
    if (typeof o.branch !== 'string' || !BRANCH.test(o.branch) || o.branch.includes('..')) throw new Error('اسم الفرع غير صالح.');
    out.branch = o.branch;
  }
  if (o.commits !== undefined) {
    if (!Array.isArray(o.commits) || o.commits.length > LIMITS.commits) throw new Error(`الإيداعات: قائمة حتى ${LIMITS.commits}.`);
    out.commits = o.commits.map((c) => {
      if (typeof c !== 'string' || !COMMIT.test(c)) throw new Error('معرّف إيداع غير صالح (hex من 7 إلى 40).');
      return c;
    });
  }
  if (o.files !== undefined) {
    if (!Array.isArray(o.files) || o.files.length > LIMITS.files) throw new Error(`الملفات: قائمة حتى ${LIMITS.files}.`);
    out.files = o.files.map((f) => {
      if (typeof f !== 'string' || !f || f.length > 300 || f.startsWith('/') || /^[A-Za-z]:/.test(f) || f.split(/[\\/]/).includes('..')) throw new Error('مسار ملف غير صالح (نسبي داخل المشروع).');
      return f.replace(/\\/g, '/');
    });
  }
  return out;
}

export function validateMessage(v: unknown): MessageRecord {
  const o = obj(v, 'الجولة');
  if (typeof o.id !== 'string' || !MESSAGE_ID.test(o.id)) throw new Error('معرّف الجولة غير صالح.');
  if (typeof o.threadId !== 'string' || !THREAD_ID.test(o.threadId)) throw new Error('خيط الجولة غير صالح.');
  if (!Number.isInteger(o.seq) || (o.seq as number) < 1) throw new Error('رقم الجولة غير صالح.');
  const from = o.from === COMMANDER ? COMMANDER : agentId(o.from, 'المرسِل');
  if (!Array.isArray(o.to) || o.to.length < 1 || o.to.length > LIMITS.executors + 2) throw new Error('المستلمون غير صالحين.');
  const replyTo = o.replyTo === null || o.replyTo === undefined ? null : o.replyTo;
  if (replyTo !== null && (typeof replyTo !== 'string' || !MESSAGE_ID.test(replyTo))) throw new Error('الجولة المردود عليها غير صالحة.');
  const e = o.endorsement === null || o.endorsement === undefined ? null : obj(o.endorsement, 'التوصية');
  const bodyHash = o.bodyHash === null || o.bodyHash === undefined ? null : o.bodyHash;
  if (bodyHash !== null && (typeof bodyHash !== 'string' || !/^[a-f0-9]{64}$/.test(bodyHash))) throw new Error('بصمة النص غير صالحة.');
  if (!Number.isInteger(o.charterVersion) || (o.charterVersion as number) < 0) throw new Error('إصدار الضوابط غير صالح.');
  return {
    id: o.id,
    threadId: o.threadId,
    seq: o.seq as number,
    type: oneOf(o.type, MESSAGE_TYPES, 'نوع الجولة'),
    from,
    to: [...new Set(o.to.map((t) => agentId(t, 'المستلم')))],
    replyTo: replyTo as string | null,
    body: text(o.body, 'نص الجولة', LIMITS.body, true),
    originalBody: o.originalBody === null || o.originalBody === undefined ? null : text(o.originalBody, 'النص الأصلي', LIMITS.body),
    bodyHash: bodyHash as string | null,
    refs: validateRefs(o.refs),
    charterVersion: o.charterVersion as number,
    status: oneOf(o.status, MESSAGE_STATUSES, 'حالة الجولة'),
    endorsement: e
      ? {
          by: agentId(e.by, 'المشرف'),
          verdict: oneOf(e.verdict, ENDORSEMENT_VERDICTS, 'حكم المشرف'),
          note: text(e.note, 'ملاحظة المشرف', LIMITS.note),
          suggestedBody: e.suggestedBody === null || e.suggestedBody === undefined ? null : text(e.suggestedBody, 'النص المقترح', LIMITS.body),
          at: iso(e.at, 'وقت التوصية'),
        }
      : null,
    commanderNote: text(o.commanderNote, 'ملاحظة القائد', LIMITS.note),
    decidedAt: o.decidedAt === null || o.decidedAt === undefined ? null : iso(o.decidedAt, 'وقت القرار'),
    readBy: stamps(o.readBy, 'القراءة'),
    answeredBy: stamps(o.answeredBy, 'الرد'),
    ...(o.autoApproved === true ? { autoApproved: true } : {}),
    createdAt: iso(o.createdAt, 'الإنشاء'),
  };
}

/**
 * Hint بالعربي: التحقق من رسالة غرفة.
 */
export function validatePost(v: unknown): PostRecord {
  const o = obj(v, 'رسالة الغرفة');
  if (typeof o.id !== 'string' || !POST_ID.test(o.id)) throw new Error('معرّف رسالة الغرفة غير صالح.');
  if (typeof o.projectId !== 'string' || !/^[A-Za-z0-9_-]{1,120}$/.test(o.projectId)) throw new Error('مشروع الغرفة غير صالح.');
  const from = (ROOM_AUTHORS as readonly unknown[]).includes(o.from) ? (o.from as string) : agentId(o.from, 'كاتب الرسالة');
  const taskId = o.taskId === null || o.taskId === undefined ? null : text(o.taskId, 'المهمة', 40);
  return {
    id: o.id,
    projectId: o.projectId,
    from,
    device: text(o.device, 'الجهاز', LIMITS.device),
    body: text(o.body, 'نص الرسالة', LIMITS.body, true),
    taskId: taskId || null,
    ...(o.deleted === true ? { deleted: true } : {}),
    createdAt: iso(o.createdAt, 'الإنشاء'),
  };
}

// ===================== 5.5.0: المهمة والفريق (docs/21 الأقسام 3 و 4.2 و 8) =====================

export const TASK_ID = /^W-[a-f0-9]{12}$/;
const PROJECT = /^[A-Za-z0-9_-]{1,120}$/;
/** محرّك دور: claude أو antigravity أو local:<مصدر>:<نموذج> (من «🧩 مصادر النماذج») */
export const ENGINE = /^(claude|antigravity|local:[a-z0-9][a-z0-9-]{1,39}:[\w.:/@+-]{1,160})$/;
export const TASK_STATUSES = ['ready', 'running', 'waiting', 'stopped', 'done', 'cancelled'] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];
export const TASK_STATUS_LABELS_AR: Record<TaskStatus, string> = {
  ready: '🟢 جاهزة للتشغيل',
  running: '⚙️ تعمل',
  waiting: '✋ تنتظر اعتمادك',
  stopped: '⏸️ متوقفة',
  done: '✅ مكتملة',
  cancelled: '✖️ ملغاة',
};

/** أدوار الفريق: المراجعة اختيارية (none)، والتدقيق قد يكون الاثنين معاً (both) */
export interface TeamRoles {
  plan: string;
  execute: string;
  review: string;
  audit: string;
}

/** فريق المشروع الافتراضي (معرّفه معرّف المشروع) */
export interface TeamRecord {
  id: string;
  roles: TeamRoles;
  updatedAt: string;
}

// ===================== 5.6.0: خطوات مدير العمل =====================
export const STEP_ID = /^S-[a-f0-9]{10}$/;
export const STEP_ROLES = ['plan', 'execute', 'review', 'audit'] as const;
export type StepRole = (typeof STEP_ROLES)[number];
export const STEP_STATUSES = ['running', 'done', 'failed', 'stopped'] as const;
export const WAIT_KINDS = ['plan', 'step', 'final', 'review'] as const;

/** خطوة: دور شغّله محرّك، بنتيجتها وقرار القائد عليها */
export interface StepRecord {
  id: string;
  role: StepRole;
  engine: string;
  status: (typeof STEP_STATUSES)[number];
  device: string;
  startedAt: string;
  endedAt: string | null;
  /** ما كتبه المحرّك (مقصوص) */
  text: string;
  /** ما حاوله ومُنع */
  denials: string[];
  verdict: { accepted: boolean; summaryAr: string; reasons: string[] } | null;
  /** الملفات المتغيّرة والإيداع المحلي (للمنفّذ) */
  files: string[];
  commit: string;
  errorAr: string;
  /** ملاحظة القائد التي شُغّلت بها هذه الخطوة */
  noteAr: string;
  /** قرار القائد عليها: اعتماد، أو «أعد مع ملاحظة» */
  decision: { kind: 'approve' | 'redo'; noteAr: string; at: string } | null;
}

export function validateStep(v: unknown): StepRecord {
  const o = obj(v, 'الخطوة');
  if (typeof o.id !== 'string' || !STEP_ID.test(o.id)) throw new Error('معرّف الخطوة غير صالح.');
  if (typeof o.engine !== 'string' || !ENGINE.test(o.engine)) throw new Error('محرّك الخطوة غير صالح.');
  const strs = (x: unknown, n: number, max: number) => (Array.isArray(x) ? x.slice(0, n).map((s) => String(s).slice(0, max)) : []);
  const vd = o.verdict && typeof o.verdict === 'object' ? (o.verdict as Record<string, unknown>) : null;
  const dc = o.decision && typeof o.decision === 'object' ? (o.decision as Record<string, unknown>) : null;
  return {
    id: o.id,
    role: oneOf(o.role, STEP_ROLES, 'دور الخطوة'),
    engine: o.engine,
    status: oneOf(o.status, STEP_STATUSES, 'حالة الخطوة'),
    device: text(o.device, 'جهاز الخطوة', LIMITS.device),
    startedAt: iso(o.startedAt, 'بدء الخطوة'),
    endedAt: o.endedAt ? iso(o.endedAt, 'نهاية الخطوة') : null,
    text: typeof o.text === 'string' ? o.text.slice(0, 40000) : '',
    denials: strs(o.denials, 50, 300),
    verdict: vd ? { accepted: vd.accepted === true, summaryAr: String(vd.summaryAr ?? '').slice(0, 2000), reasons: strs(vd.reasons, 20, 500) } : null,
    files: strs(o.files, 500, 400),
    commit: typeof o.commit === 'string' && /^[a-f0-9]{7,64}$/.test(o.commit) ? o.commit : '',
    errorAr: typeof o.errorAr === 'string' ? o.errorAr.slice(0, 2000) : '',
    noteAr: typeof o.noteAr === 'string' ? o.noteAr.slice(0, 4000) : '',
    decision: dc && (dc.kind === 'approve' || dc.kind === 'redo') ? { kind: dc.kind, noteAr: String(dc.noteAr ?? '').slice(0, 4000), at: iso(dc.at, 'وقت القرار') } : null,
  };
}

/** المهمة. الخطوات و«أين وصلنا» يكتبها مدير العمل (5.6.0 – 5.7.0) */
/** «🧭 أين وصلنا» (5.7.0) */
export interface TaskHandoff {
  /** الخلاصة كاملة بالعربية (يقرؤها القائد في الغرفة، وكل دور قبل أن يبدأ) */
  summaryAr: string;
  at: string;
  percent: number;
  /** هل الفرع مرفوع حتى آخر إيداع (فيكمل منه جهاز آخر) */
  pushed: boolean;
  pushedAt: string;
  /** 5.8.0: الجهاز الذي رفع آخر إيداع (لا الجهاز الذي كتب الخلاصة) */
  pushedBy: string;
  commit: string;
  device: string;
  lastWorkAr: string;
  nextAr: string;
  files: string[];
  remoteNoteAr: string;
}

export interface TaskRecord {
  id: string;
  projectId: string;
  title: string;
  goal: string;
  roles: TeamRoles;
  /** هل الفريق فريق المشروع (true) أم خاص بهذه المهمة */
  projectTeam: boolean;
  approvalMode: 'plan_and_final' | 'every_step';
  /** مرات إعادة التنفيذ إن رفض المراجع (1 أو 2) */
  retries: 1 | 2;
  runDevice: { id: string; name: string };
  /** فرع المهمة في مستودع المشروع (فارغ إن لم يُنشأ بعد، مثل التشغيل على جهاز آخر) */
  branch: string;
  baseBranch: string;
  status: TaskStatus;
  statusNoteAr: string;
  steps: StepRecord[];
  /** 5.6.0: ما تنتظره المهمة من القائد (الخطة، أو خطوة، أو الاعتماد النهائي، أو قرار بعد رفض المراجع) */
  waiting: { kind: (typeof WAIT_KINDS)[number]; stepId: string } | null;
  /** 5.7.0: «🧭 أين وصلنا»: تُكتب بعد كل خطوة وكل قرار، فيكمل أي جهاز وأي وكيل من حيث توقف العمل */
  handoff: TaskHandoff | null;
  /** 5.7.0: الدمج في الفرع الرئيسي (بضغطة القائد بعد الاعتماد النهائي) */
  merged: { at: string; commit: string; pushed: boolean; device: string; noteAr: string } | null;
  /** 5.8.2: وقت آخر أمر تشغيل أُرسل إلى جهاز التنفيذ. إن بقي مساوياً لـ updatedAt فلم يلمس المهمة أحد بعده (لم يصل الأمر بعد) */
  sentRunAt?: string;
  createdOn: string;
  createdAt: string;
  updatedAt: string;
}

export function validateRoles(v: unknown): TeamRoles {
  const o = obj(v, 'أدوار الفريق');
  const engine = (x: unknown, what: string, extra: string[] = []): string => {
    if (typeof x === 'string' && (extra.includes(x) || ENGINE.test(x))) return x;
    throw new Error(`${what}: اختيار غير صالح.`);
  };
  return {
    plan: engine(o.plan, 'التخطيط'),
    execute: engine(o.execute, 'التنفيذ'),
    review: engine(o.review, 'المراجعة', ['none']),
    audit: engine(o.audit, 'التدقيق', ['both']),
  };
}

export function validateTeam(v: unknown): TeamRecord {
  const o = obj(v, 'فريق المشروع');
  if (typeof o.id !== 'string' || !PROJECT.test(o.id)) throw new Error('مشروع الفريق غير صالح.');
  return { id: o.id, roles: validateRoles(o.roles), updatedAt: iso(o.updatedAt, 'التحديث') };
}

export function validateTask(v: unknown): TaskRecord {
  const o = obj(v, 'المهمة');
  if (typeof o.id !== 'string' || !TASK_ID.test(o.id)) throw new Error('معرّف المهمة غير صالح.');
  if (typeof o.projectId !== 'string' || !PROJECT.test(o.projectId)) throw new Error('مشروع المهمة غير صالح.');
  const dev = obj(o.runDevice, 'جهاز التنفيذ');
  const branch = typeof o.branch === 'string' ? o.branch : '';
  if (branch && !/^sb\/[a-z0-9][a-z0-9-]{0,60}$/.test(branch)) throw new Error('فرع المهمة غير صالح.');
  const base = typeof o.baseBranch === 'string' ? o.baseBranch.slice(0, 200) : '';
  const h = o.handoff === null || o.handoff === undefined ? null : obj(o.handoff, 'أين وصلنا');
  return {
    id: o.id,
    projectId: o.projectId,
    title: text(o.title, 'عنوان المهمة', LIMITS.title, true),
    goal: text(o.goal, 'هدف المهمة', LIMITS.body),
    roles: validateRoles(o.roles),
    projectTeam: o.projectTeam === true,
    approvalMode: oneOf(o.approvalMode, ['plan_and_final', 'every_step'] as const, 'نمط الاعتماد'),
    retries: o.retries === 2 ? 2 : 1,
    runDevice: { id: text(dev.id, 'معرّف الجهاز', 80, true), name: text(dev.name, 'اسم الجهاز', LIMITS.device) },
    branch,
    baseBranch: base,
    status: oneOf(o.status, TASK_STATUSES, 'حالة المهمة'),
    statusNoteAr: text(o.statusNoteAr, 'ملاحظة الحالة', LIMITS.note),
    steps: Array.isArray(o.steps)
      ? o.steps.slice(0, 200).flatMap((s) => {
          try {
            return [validateStep(s)];
          } catch {
            return [];
          }
        })
      : [],
    waiting: o.waiting && typeof o.waiting === 'object' ? { kind: oneOf((o.waiting as Record<string, unknown>).kind, WAIT_KINDS, 'الانتظار'), stepId: text((o.waiting as Record<string, unknown>).stepId, 'خطوة الانتظار', 20, true) } : null,
    handoff: h
      ? {
          summaryAr: text(h.summaryAr, 'أين وصلنا', LIMITS.body),
          at: iso(h.at, 'وقت الخلاصة'),
          percent: Number.isFinite(h.percent) ? Math.max(0, Math.min(100, Math.round(Number(h.percent)))) : 0,
          pushed: h.pushed === true,
          pushedAt: typeof h.pushedAt === 'string' && h.pushedAt ? iso(h.pushedAt, 'وقت الرفع') : '',
          pushedBy: text(h.pushedBy ?? '', 'الجهاز الرافع', LIMITS.device),
          commit: typeof h.commit === 'string' && /^[a-f0-9]{0,64}$/.test(h.commit) ? h.commit : '',
          device: text(h.device ?? '', 'جهاز الخلاصة', LIMITS.device),
          lastWorkAr: text(h.lastWorkAr ?? '', 'آخر عمل', LIMITS.note),
          nextAr: text(h.nextAr ?? '', 'التالي', LIMITS.note),
          files: Array.isArray(h.files) ? h.files.filter((f): f is string => typeof f === 'string').map((f) => f.slice(0, 300)).slice(0, 100) : [],
          remoteNoteAr: text(h.remoteNoteAr ?? '', 'ملاحظة الرفع', LIMITS.note),
        }
      : null,
    merged: (() => {
      if (!o.merged || typeof o.merged !== 'object') return null;
      const m = o.merged as Record<string, unknown>;
      return {
        at: iso(m.at, 'وقت الدمج'),
        commit: typeof m.commit === 'string' && /^[a-f0-9]{0,64}$/.test(m.commit) ? m.commit : '',
        pushed: m.pushed === true,
        device: text(m.device ?? '', 'جهاز الدمج', LIMITS.device),
        noteAr: text(m.noteAr ?? '', 'ملاحظة الدمج', LIMITS.note),
      };
    })(),
    ...(typeof o.sentRunAt === 'string' && o.sentRunAt ? { sentRunAt: iso(o.sentRunAt, 'وقت إرسال الأمر') } : {}),
    createdOn: text(o.createdOn, 'الجهاز المنشئ', LIMITS.device),
    createdAt: iso(o.createdAt, 'الإنشاء'),
    updatedAt: iso(o.updatedAt, 'التحديث'),
  };
}

export function charterIdFor(threadId: string, version: number): string {
  return `C-${threadId.slice(2)}-v${version}`;
}
