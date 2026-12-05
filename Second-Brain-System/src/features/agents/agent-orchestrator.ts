/**
 * ============================================================================
 * الملف: src/features/agents/agent-orchestrator.ts
 * القسم: Features -> Agents (منسّق التحليل الشامل، الإصدار 4.8.0 — docs/12 القسم 4.3)
 * Hint بالعربي: يشغّل الأدوار **واحداً بعد آخر** على لقطة بيانات مجمّدة:
 *               1. الأدوار الثلاثة بالقواعد (بلا ذكاء) ← نص الحقائق (القالب الثابت).
 *               2. الأدوار الاختيارية التي اختارها القائد (استدعاء لكل واحد)، وكل رد يمرّ على حارس الأرقام.
 *               3. المساعد الرئيسي يدمج الكل باستدعاء واحد (وإعادة واحدة إن رفضه الحارس وبقي في الحد استدعاء).
 *               **الحدود:** 4 استدعاءات ذكاء و 3 دقائق للطلب (AbortController). وإن فشل الذكاء أو لم يُهيّأ مزوّد
 *               يبقى التحليل بالقواعد وحدها (القالب الثابت)، ولا يُحفظ نص فيه رقم غريب أبداً.
 *               لا يكتب هذا الملف شيئاً (الحفظ في analysis-service.ts).
 * ============================================================================
 */

import { redactSecrets } from '../../shared/secret-redaction.ts';
import { wrapUntrusted } from '../assistant/untrusted-content.ts';
import type { ExtractionChat } from '../knowledge/extraction-service.ts';
import { allowedNumbers, guardNumbers } from '../reports/number-guard.ts';
import { RULE_RUNNERS, contextLines, mergeRequest, renderFacts, roleDef, roleRequest, type AgentInputs, type RuleOutput } from './agent-roles.ts';
import { OPTIONAL_ROLE_IDS, type AnalysisRecord, type OptionalRoleId, type RoleResult } from './agent-types.ts';

/** حد استدعاءات الذكاء في الطلب الواحد (الأدوار الاختيارية + الدمج) */
export const MAX_AI_CALLS = 4;
/** حد الوقت للطلب الواحد */
export const ANALYSIS_TIMEOUT_MS = 180_000;
/** محاولات الدمج: مرة، وإعادة واحدة إن رفضها الحارس (ضمن حد الاستدعاءات) */
export const MAX_MERGE_ATTEMPTS = 2;
/** الأدوار الاختيارية القصوى (3 + الدمج = 4) */
export const MAX_OPTIONAL_ROLES = MAX_AI_CALLS - 1;

export class AgentLimitError extends Error {}

const readOnly = () => {
  throw new TypeError('لقطة بيانات الوكلاء للقراءة فقط.');
};

/** تجميد عميق للقطة البيانات (الأدوار تقرأ فقط). والخرائط تُقفل دوال تغييرها أيضاً (Object.freeze لا يمنعها) */
export function deepFreeze<T>(v: T): T {
  if (v && typeof v === 'object' && !Object.isFrozen(v)) {
    if (v instanceof Map || v instanceof Set) for (const k of ['set', 'add', 'delete', 'clear']) Object.defineProperty(v, k, { value: readOnly });
    Object.freeze(v);
    if (v instanceof Map || v instanceof Set) for (const x of v.values()) deepFreeze(x);
    else for (const x of Object.values(v as Record<string, unknown>)) deepFreeze(x);
  }
  return v;
}

export function validateOptionalRoles(input: unknown): OptionalRoleId[] {
  const arr = Array.isArray(input) ? input : [];
  if (arr.some((r) => !(OPTIONAL_ROLE_IDS as readonly unknown[]).includes(r))) throw new AgentLimitError('دور اختياري غير معروف.');
  const out = [...new Set(arr as OptionalRoleId[])];
  if (out.length > MAX_OPTIONAL_ROLES) throw new AgentLimitError(`الحد ${MAX_OPTIONAL_ROLES} أدوار اختيارية (${MAX_AI_CALLS} استدعاءات ذكاء مع الدمج).`);
  return out;
}

function unfence(text: string): string {
  const t = text.trim();
  const m = /^```(?:markdown|md)?\s*\n([\s\S]*?)\n```\s*$/.exec(t);
  return (m ? m[1] : t).trim();
}

export interface RunOptions {
  id: string;
  optional?: OptionalRoleId[];
  /** null = لا مزوّد مهيّأ: القواعد وحدها */
  chat: ExtractionChat | null;
  signal?: AbortSignal;
  timeoutMs?: number;
  /** ساعة قابلة للحقن (للاختبار) */
  clock?: () => number;
  now?: Date;
  device?: string;
}

/**
 * Hint بالعربي: تشغيل التحليل الشامل وإرجاع سجله (بلا حفظ).
 */
export async function runAnalysis(inputs: AgentInputs, opts: RunOptions): Promise<AnalysisRecord> {
  const optional = validateOptionalRoles(opts.optional ?? []);
  const clock = opts.clock ?? (() => Date.now());
  const started = clock();
  const inp = deepFreeze(inputs);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? ANALYSIS_TIMEOUT_MS);
  const onOuter = () => controller.abort();
  opts.signal?.addEventListener('abort', onOuter);
  if (opts.signal?.aborted) controller.abort();
  const signal = controller.signal;
  const roles: RoleResult[] = [];
  let aiCalls = 0;
  let providerUsed: string | null = null;

  const base = (id: RoleResult['roleId']): Omit<RoleResult, 'status' | 'ms'> => {
    const d = roleDef(id);
    return { roleId: id, labelAr: d.labelAr, mode: d.mode, figures: [], lines: [], textAr: '', noteAr: '' };
  };

  try {
    // 1. الأدوار بالقواعد
    const sections: Array<{ labelAr: string; out: RuleOutput }> = [];
    for (const id of ['project-manager', 'security-officer', 'knowledge-manager'] as const) {
      const t0 = clock();
      try {
        const out = RULE_RUNNERS[id](inp);
        sections.push({ labelAr: roleDef(id).labelAr, out });
        roles.push({ ...base(id), status: 'ok', ms: clock() - t0, figures: out.figures, lines: out.lines });
      } catch (err) {
        roles.push({ ...base(id), status: 'failed', ms: clock() - t0, noteAr: `تعذر: ${err instanceof Error ? err.message : String(err)}` });
      }
    }
    const factsAr = renderFacts(inp.today, sections, contextLines(inp));
    const allowed = allowedNumbers(factsAr);
    const wrapped = wrapUntrusted('facts', redactSecrets(factsAr).text, 40000);

    const ask = async (system: string, user: string): Promise<string> => {
      if (aiCalls >= MAX_AI_CALLS) throw new AgentLimitError('بلغ التحليل حد استدعاءات الذكاء.');
      aiCalls += 1;
      const r = await opts.chat!(system, user, signal);
      providerUsed = r.providerUsed;
      return redactSecrets(unfence(r.text)).text;
    };
    const failNote = (err: unknown) => (signal.aborted ? 'انتهت مهلة التحليل (3 دقائق).' : `تعذر: ${err instanceof Error ? err.message : String(err)}`);

    // 2. الأدوار الاختيارية (رأي بالذكاء)
    const opinions: Array<{ labelAr: string; text: string }> = [];
    for (const id of optional) {
      const t0 = clock();
      if (!opts.chat) {
        roles.push({ ...base(id), status: 'skipped', ms: 0, noteAr: 'لا مزوّد ذكاء مهيّأ على هذا الجهاز.' });
        continue;
      }
      if (signal.aborted) {
        roles.push({ ...base(id), status: 'timeout', ms: 0, noteAr: 'انتهت مهلة التحليل قبل دوره.' });
        continue;
      }
      try {
        const { system, user } = roleRequest(id, wrapped);
        const text = await ask(system, user);
        const g = guardNumbers(text, allowed);
        if (text.length < 40) roles.push({ ...base(id), status: 'failed', ms: clock() - t0, noteAr: 'رد فارغ أو قصير جداً.' });
        else if (!g.ok) roles.push({ ...base(id), status: 'rejected', ms: clock() - t0, noteAr: `🛡️ رفضه حارس الأرقام (أرقام ليست في بياناتك: ${g.unknown.slice(0, 8).join('، ')}).` });
        else {
          roles.push({ ...base(id), status: 'ok', ms: clock() - t0, textAr: text });
          opinions.push({ labelAr: roleDef(id).labelAr, text });
        }
      } catch (err) {
        roles.push({ ...base(id), status: signal.aborted ? 'timeout' : 'failed', ms: clock() - t0, noteAr: failNote(err) });
      }
    }

    // 3. المساعد الرئيسي يدمج (استدعاء واحد، وإعادة واحدة إن بقي في الحد)
    const t0 = clock();
    let finalText: string | null = null;
    let mainNote = '';
    let mainStatus: RoleResult['status'] = 'skipped';
    if (!opts.chat) mainNote = 'لا مزوّد ذكاء مهيّأ على هذا الجهاز: التحليل بالقواعد وحدها.';
    else if (signal.aborted) {
      mainStatus = 'timeout';
      mainNote = 'انتهت مهلة التحليل قبل الدمج: بقيت القواعد وحدها.';
    } else {
      let rejected: string[] = [];
      let attempts = 0;
      try {
        while (aiCalls < MAX_AI_CALLS && attempts < MAX_MERGE_ATTEMPTS) {
          attempts += 1;
          const { system, user } = mergeRequest(wrapped, opinions, rejected);
          const text = await ask(system, user);
          const g = guardNumbers(text, allowed);
          if (text.length >= 40 && g.ok) {
            finalText = text;
            mainStatus = 'ok';
            break;
          }
          mainStatus = text.length < 40 ? 'failed' : 'rejected';
          mainNote = text.length < 40 ? 'رد فارغ أو قصير جداً: بقيت القواعد.' : `🛡️ رفض حارس الأرقام الدمج (أرقام ليست في بياناتك: ${g.unknown.slice(0, 8).join('، ')}): بقيت القواعد.`;
          rejected = g.unknown;
          if (rejected.length === 0) break;
        }
        if (mainStatus === 'skipped') mainNote = 'لم يبقَ استدعاء ذكاء في الحد للدمج.';
      } catch (err) {
        mainStatus = signal.aborted ? 'timeout' : 'failed';
        mainNote = `${failNote(err)} بقيت القواعد.`;
      }
    }
    roles.push({ ...base('main'), status: mainStatus, ms: mainStatus === 'skipped' ? 0 : clock() - t0, noteAr: mainNote, textAr: finalText ?? '' });

    const textAr = finalText
      ? `${finalText}\n\n---\n_🧠 جمعه المساعد الرئيسي (${providerUsed}) من نتائج الأدوار؛ وكل رقم فيه متحقق منه في بياناتك._`
      : [factsAr, ...opinions.map((o) => `\n## ${o.labelAr} (رأي بالذكاء)\n${o.text}`)].join('\n');
    const now = opts.now ?? new Date();
    return {
      id: opts.id,
      labelAr: `تحليل شامل — ${inp.today}`,
      createdAt: now.toISOString(),
      deviceName: opts.device ?? '',
      roles,
      aiCalls,
      providerUsed: aiCalls ? providerUsed : null,
      totalMs: clock() - started,
      factsAr,
      textAr,
      writtenBy: finalText ? 'ai' : 'template',
    };
  } finally {
    clearTimeout(timer);
    opts.signal?.removeEventListener('abort', onOuter);
  }
}
