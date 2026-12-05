/**
 * ============================================================================
 * الملف: src/features/agents/agent-types.ts
 * القسم: Features -> Agents (أنواع الوكلاء والتحليل الشامل، الإصدار 4.8.0 — docs/12 القسم 4.3)
 * Hint بالعربي: «🧠 تحليل شامل» سجل مشفّر مع المهام (data/tasks/analyses/AN-<12 hex>.enc.json) يُزامَن
 *               (task:analysis/<id>). معرّفه عشوائي لكل تشغيل، فلا يتعارض جهازان أبداً.
 *               فيه نتيجة كل دور (طريقته، وحالته، ووقته، وأرقامه بمصادرها، وبنوده)، وعدد استدعاءات الذكاء، والنص النهائي.
 * ============================================================================
 */

import type { ReportFigure } from '../reports/report-types.ts';

/** الأدوار السبعة (docs/12 القسم 4.3) */
export const AGENT_ROLE_IDS = ['main', 'project-manager', 'security-officer', 'knowledge-manager', 'programmer', 'business-analyst', 'researcher', 'family'] as const;
export type AgentRoleId = (typeof AGENT_ROLE_IDS)[number];
/** الأدوار الاختيارية في التحليل (كل واحد استدعاء ذكاء إضافي) */
export const OPTIONAL_ROLE_IDS = ['programmer', 'business-analyst', 'researcher'] as const;
export type OptionalRoleId = (typeof OPTIONAL_ROLE_IDS)[number];

/** طريقة الدور: قواعد ثابتة بلا ذكاء، أو ذكاء (صياغة أو رأي)، أو وضع العائلة (لا يدخل التحليل) */
export type RoleMode = 'rules' | 'ai' | 'family';
export type RoleStatus = 'ok' | 'rejected' | 'failed' | 'skipped' | 'timeout';

export const ANALYSIS_ID = /^AN-[a-f0-9]{12}$/;

export interface RoleResult {
  roleId: AgentRoleId;
  labelAr: string;
  mode: RoleMode;
  status: RoleStatus;
  /** الوقت الذي أخذه الدور (ملّي ثانية) */
  ms: number;
  figures: ReportFigure[];
  lines: string[];
  /** نص الدور (للأدوار بالذكاء، بعد حارس الأرقام) */
  textAr: string;
  /** سبب الرفض أو الفشل أو التخطي */
  noteAr: string;
}

export interface AnalysisRecord {
  id: string;
  labelAr: string;
  createdAt: string;
  deviceName: string;
  roles: RoleResult[];
  /** عدد استدعاءات الذكاء الفعلية (حدّها 4) */
  aiCalls: number;
  providerUsed: string | null;
  /** الوقت الكلي (ملّي ثانية، حدّه 3 دقائق) */
  totalMs: number;
  /** نص الحقائق المحسوبة بالقواعد (القالب الثابت، ومنه الأرقام المسموحة) */
  factsAr: string;
  /** النص النهائي: دمج المساعد الرئيسي بعد حارس الأرقام، أو القالب الثابت */
  textAr: string;
  writtenBy: 'ai' | 'template';
}

function obj(v: unknown, what: string): Record<string, unknown> {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error(`${what} غير صالح.`);
  return v as Record<string, unknown>;
}

const str = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').slice(0, max) : '');
const num = (v: unknown, max: number) => {
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? Math.min(Math.round(n), max) : 0;
};

const MODES: readonly RoleMode[] = ['rules', 'ai', 'family'];
const STATUSES: readonly RoleStatus[] = ['ok', 'rejected', 'failed', 'skipped', 'timeout'];

export function validateAnalysis(v: unknown): AnalysisRecord {
  const o = obj(v, 'التحليل');
  if (typeof o.id !== 'string' || !ANALYSIS_ID.test(o.id)) throw new Error('معرّف التحليل غير صالح.');
  if (typeof o.createdAt !== 'string' || Number.isNaN(Date.parse(o.createdAt))) throw new Error('وقت التحليل غير صالح.');
  if (!Array.isArray(o.roles) || o.roles.length > 10) throw new Error('أدوار التحليل غير صالحة.');
  const roles: RoleResult[] = o.roles.map((raw) => {
    const r = obj(raw, 'دور التحليل');
    if (!(AGENT_ROLE_IDS as readonly unknown[]).includes(r.roleId)) throw new Error('دور غير معروف في التحليل.');
    const figures = (Array.isArray(r.figures) ? r.figures : []).slice(0, 40).map((fr) => {
      const f = obj(fr, 'رقم الدور');
      const value = Number(f.value);
      if (!Number.isFinite(value)) throw new Error('رقم غير صالح في التحليل.');
      if (typeof f.sourceAr !== 'string' || !f.sourceAr.trim()) throw new Error('رقم بلا مصدر في التحليل.');
      return { key: str(f.key, 60), labelAr: str(f.labelAr, 200), value, sourceAr: str(f.sourceAr, 200) };
    });
    return {
      roleId: r.roleId as AgentRoleId,
      labelAr: str(r.labelAr, 80),
      mode: MODES.includes(r.mode as RoleMode) ? (r.mode as RoleMode) : 'rules',
      status: STATUSES.includes(r.status as RoleStatus) ? (r.status as RoleStatus) : 'failed',
      ms: num(r.ms, 3_600_000),
      figures,
      lines: (Array.isArray(r.lines) ? r.lines : []).slice(0, 60).map((l) => str(l, 400)),
      textAr: str(r.textAr, 20000),
      noteAr: str(r.noteAr, 400),
    };
  });
  return {
    id: o.id,
    labelAr: str(o.labelAr, 200),
    createdAt: o.createdAt,
    deviceName: str(o.deviceName, 120),
    roles,
    aiCalls: num(o.aiCalls, 10),
    providerUsed: typeof o.providerUsed === 'string' && o.providerUsed ? str(o.providerUsed, 80) : null,
    totalMs: num(o.totalMs, 3_600_000),
    factsAr: str(o.factsAr, 60000),
    textAr: str(o.textAr, 60000),
    writtenBy: o.writtenBy === 'ai' ? 'ai' : 'template',
  };
}
