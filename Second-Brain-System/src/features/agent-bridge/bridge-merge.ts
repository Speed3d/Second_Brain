/**
 * ============================================================================
 * الملف: src/features/agent-bridge/bridge-merge.ts
 * القسم: Features -> Agent Bridge (دمج سجلات الجسر بين الأجهزة، الإصدار 4.11.0 — قرار القائد 2026-12-07)
 * Hint بالعربي: الجسر يتزامن، والسجل نفسه يتغيّر على جهازين معاً كثيراً: وكيل يقرأ جولة على الماك وآخر يقرؤها
 *               على Windows، وكل استدعاء MCP يحدّث «آخر ظهور». فلا «تعارض» للقائد في هذا، بل دمج تلقائي:
 *               - الجولة: أوقات القراءة والرد تُجمع (الأقدم لكل وكيل)، والحالة لا تتراجع (معتمدة أو مُرجعة لا تعود
 *                 «تنتظر»)، والنص المجمّد وبصمته وقرار القائد من الجانب الذي حُسم فيه، والتوصية من أيٍّ يحملها.
 *               - الوكيل: حقوله من الأحدث تعديلاً (updatedAt)، و«آخر ظهور» الأحدث وقتاً، أياً كان جانبه.
 *               - الخيط: الأحدث تعديلاً كاملاً.
 *               - الضوابط: إصدار ثابت لا يتغيّر. إصداران مختلفان بالرقم نفسه = تعارض حقيقي للقائد (null).
 *               الدمج حتمي ومتماثل: الجهازان يصلان إلى النتيجة نفسها أياً كان الأحدث، فلا تتكرر الدورة.
 * ============================================================================
 */

import type { BridgeRecordKind } from './bridge-store.ts';
import type { AgentRecord, CharterRecord, MessageRecord, MessageStatus, PostRecord, TaskRecord, TeamRecord, ThreadRecord } from './bridge-types.ts';

type BridgeValue = AgentRecord | ThreadRecord | CharterRecord | MessageRecord | PostRecord | TaskRecord | TeamRecord;

/** ترتيب الحالة: لا تتراجع. المعتمدة والمُرجعة نهائيتان (لا تتحول إحداهما إلى الأخرى). */
const STATUS_RANK: Record<MessageStatus, number> = { awaiting_endorsement: 0, pending: 1, approved: 2, returned: 2 };

function earliestStamps(a: Record<string, string>, b: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = { ...a };
  for (const [who, at] of Object.entries(b)) if (!out[who] || at < out[who]) out[who] = at;
  return Object.fromEntries(Object.entries(out).sort(([x], [y]) => x.localeCompare(y)));
}

/** ترتيب حتمي بين قيمتين متساويتين في المعيار (حتى يتفق الجهازان) */
function tieBreak<T>(a: T, b: T): T {
  return JSON.stringify(a) <= JSON.stringify(b) ? a : b;
}

function newerBy<T extends { updatedAt: string }>(a: T, b: T): T {
  if (a.updatedAt !== b.updatedAt) return a.updatedAt > b.updatedAt ? a : b;
  return tieBreak(a, b);
}

export function mergeMessages(a: MessageRecord, b: MessageRecord): MessageRecord {
  const ra = STATUS_RANK[a.status];
  const rb = STATUS_RANK[b.status];
  // الجانب الحاسم: الأعلى حالة، وعند التساوي الأقدم حسماً (أول قرار للقائد هو القرار)، ثم ترتيب حتمي
  let decided: MessageRecord;
  if (ra !== rb) decided = ra > rb ? a : b;
  else if (a.decidedAt && b.decidedAt && a.decidedAt !== b.decidedAt) decided = a.decidedAt < b.decidedAt ? a : b;
  else if (a.decidedAt && !b.decidedAt) decided = a;
  else if (b.decidedAt && !a.decidedAt) decided = b;
  else decided = tieBreak(a, b);
  const endorsement =
    a.endorsement && b.endorsement
      ? a.endorsement.at !== b.endorsement.at
        ? a.endorsement.at < b.endorsement.at
          ? a.endorsement
          : b.endorsement
        : tieBreak(a.endorsement, b.endorsement)
      : a.endorsement ?? b.endorsement;
  return {
    ...decided,
    endorsement,
    readBy: earliestStamps(a.readBy, b.readBy),
    answeredBy: earliestStamps(a.answeredBy, b.answeredBy),
  };
}

export function mergeAgents(a: AgentRecord, b: AgentRecord): AgentRecord {
  const base = newerBy(a, b);
  const seen = [a.lastSeen, b.lastSeen].filter((x): x is NonNullable<AgentRecord['lastSeen']> => x !== null);
  const lastSeen = seen.length === 0 ? null : seen.length === 1 ? seen[0] : seen[0].at !== seen[1].at ? (seen[0].at > seen[1].at ? seen[0] : seen[1]) : tieBreak(seen[0], seen[1]);
  return { ...base, lastSeen };
}

/**
 * Hint بالعربي: دمج قيمتين للسجل نفسه من جهازين. null = تعارض حقيقي ينتظر القائد (إصداران مختلفان للضوابط).
 */
export function mergeBridgeValues(kind: BridgeRecordKind, a: BridgeValue, b: BridgeValue): BridgeValue | null {
  if (kind === 'message') return mergeMessages(a as MessageRecord, b as MessageRecord);
  if (kind === 'agent') return mergeAgents(a as AgentRecord, b as AgentRecord);
  // 5.5.0: المهمة والفريق: الأحدث تعديلاً (والإلغاء والاكتمال لا يتراجعان)
  if (kind === 'task') {
    const ta = a as TaskRecord;
    const tb = b as TaskRecord;
    const final = (t: TaskRecord) => t.status === 'cancelled' || t.status === 'done';
    if (final(ta) !== final(tb)) return final(ta) ? ta : tb;
    return newerBy(ta, tb);
  }
  if (kind === 'team') return newerBy(a as TeamRecord, b as TeamRecord);
  // 5.4.0: رسالة الغرفة لا تُعدَّل، والحذف يبقى
  if (kind === 'post') {
    const pa = a as PostRecord;
    const pb = b as PostRecord;
    if (pa.deleted !== pb.deleted) return pa.deleted ? pa : pb;
    return tieBreak(pa, pb);
  }
  // 5.3.0: الحذف يبقى (حتى لو عُدّل الخيط على جهاز آخر قبل أن يصله الحذف)
  if (kind === 'thread') {
    const ta = a as ThreadRecord;
    const tb = b as ThreadRecord;
    if (ta.status === 'deleted' && tb.status !== 'deleted') return ta;
    if (tb.status === 'deleted' && ta.status !== 'deleted') return tb;
    return newerBy(ta, tb);
  }
  return JSON.stringify(a) === JSON.stringify(b) ? a : null;
}
