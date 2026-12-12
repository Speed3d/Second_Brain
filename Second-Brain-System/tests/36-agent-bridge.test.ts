/**
 * ============================================================================
 * الملف: tests/36-agent-bridge.test.ts
 * القسم: Tests (الاختبارات الدائمة الموثقة — القانون الثامن)
 * Hint بالعربي: اختبارات «🌉 جسر الوكلاء» (المرحلة 3.3، الإصدار 4.2.0، docs/12 القسم 3.3):
 *               - السجل والخيوط: التحقق من المستويات والصلاحيات.
 *               - النمط (أ): لا يرى المستلم شيئاً قبل الاعتماد، والتعديل ظاهر ومجمّد ببصمة، والقراءة والرد تلقائيان،
 *                 والإرجاع للمرسِل وحده، والضوابط بإصدارات.
 *               - النمط (ب): جولة المنفّذ تمرّ على المشرف وحده فيوصي ولا يعتمد، والاعتماد بلا توصية، والتبديل بين النمطين.
 *               - القواعد: من يرسل ماذا، والمستلمون، والمراجع، والأسرار، والحدود.
 *               - الهوية و MCP: الأدوات تظهر بمعرّف وكيل فقط، والمطابقة مع clientInfo، واعتماد الاسم، ولا أداة تعتمد.
 *               - التشفير والنسخ، والمسارات للقائد وحده.
 * ============================================================================
 */

import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { AddressInfo } from 'node:net';
import { loadSystemConfig, registerWatchedProject } from '../src/core/config-manager.ts';
import { startSecondBrainDesktopServer } from '../src/features/dashboard-app/desktop-server.ts';
import { resetSessionStateForTests } from '../src/features/dashboard-app/session-manager.ts';
import { createEncryptedSystemBackup, isExpectedBackupEntry, openEncryptedBackup } from '../src/features/family-emergency/backup-service.ts';
import { readMcpAudit } from '../src/features/ai-memory/mcp-controls.ts';
import { setKnowledgeDeviceKeyEnabled } from '../src/features/knowledge/knowledge-access.ts';
import { deriveKnowledgeKey } from '../src/features/knowledge/knowledge-store.ts';
import { deriveBridgeKey, listBridgeFiles, readBridge, resolveBridgeDir } from '../src/features/agent-bridge/bridge-store.ts';
import {
  adoptLastSeenClient,
  agentInbox,
  agentThreadView,
  approveMessage,
  createThread,
  endorseMessage,
  returnMessage,
  saveAgent,
  sendDirective,
  setThreadMode,
  submitMessage,
  updateThread,
  writeCharterByCommander,
} from '../src/features/agent-bridge/bridge-service.ts';
import { unlockVault } from '../src/features/vault/vault-manager.ts';
import { BRIDGE_TOOL_NAMES, handleMcpJsonRpcRequest, readAgentIdFromProcess, resetMcpClientForTests, setMcpAgentIdForTests } from '../src/tools/mcp-memory-server.ts';
import { postJson, rawRequest } from './06-security.test.ts';
import { ensureTestVault } from './test-environment.ts';

const T0 = new Date('2026-12-03T09:00:00.000Z');
const tick = (n: number) => new Date(T0.getTime() + n * 1000);

type Inbox = { approvedForYou: Array<{ id: string; body: string; editedByCommander?: boolean; bodyHash?: string; commanderNote?: string }>; returnedToYou: Array<{ id: string; commanderNote?: string }>; awaitingYourEndorsement: Array<{ id: string }>; threads: Array<{ id: string; myLevels: string[] }> };

function agents(bk: Buffer, dir: string): void {
  const base = { harness: 'claude-code', model: '', device: 'Asus' };
  saveAgent(bk, { ...base, id: 'claude', nameAr: 'Claude', capability: 'write', expectedClient: 'claude-code' }, dir, T0);
  saveAgent(bk, { ...base, id: 'anti', nameAr: 'Antigravity', harness: 'antigravity', capability: 'write', expectedClient: 'antigravity' }, dir, T0);
  saveAgent(bk, { ...base, id: 'qwen', nameAr: 'Qwen المكتبي', harness: 'claude-code-ollama', capability: 'write', expectedClient: 'claude-code' }, dir, T0);
  saveAgent(bk, { ...base, id: 'reader', nameAr: 'مراجع فقط', capability: 'read', expectedClient: 'claude-code' }, dir, T0);
}

function tool(id: number, name: string, args: Record<string, unknown>): { isError?: boolean; text: string } {
  const r = handleMcpJsonRpcRequest({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } }) as { result?: { isError?: boolean; content: Array<{ text: string }> }; error?: { message: string } };
  if (r.error) return { isError: true, text: r.error.message };
  return { isError: r.result!.isError, text: r.result!.content[0].text };
}

function init(name: string, version = '1.0'): void {
  handleMcpJsonRpcRequest({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', clientInfo: { name, version } } });
}

/**
 * Hint بالعربي: دالة تشغيل اختبارات جسر الوكلاء وإرجاع نتائج الفحص.
 */
export async function runAgentBridgeTests(): Promise<string[]> {
  const passedChecks: string[] = [];
  const base = path.join(loadSystemConfig().paths.rootDir, 'agent-bridge-sim');
  fs.mkdirSync(base, { recursive: true });
  resetSessionStateForTests();
  try {
    const real = ensureTestVault();
    const kk = deriveKnowledgeKey(unlockVault(real.masterPassword).dataKey);
    const bk = deriveBridgeKey(kk);

    // ===================== 1. الوكلاء والخيوط =====================
    const dir = path.join(base, 'b1');
    agents(bk, dir);
    assert.ok(!bk.equals(kk), 'مفتاح الجسر غير مفتاح المعرفة');
    assert.throws(() => saveAgent(bk, { id: 'Bad Id', nameAr: 'x', harness: 'claude-code', capability: 'write' }, dir), /غير صالح/);
    assert.throws(() => saveAgent(bk, { id: 'x1', nameAr: 'x', harness: 'gpt', capability: 'write' }, dir), /برنامج الوكيل/);
    const mk = (over: Record<string, unknown>) => createThread(bk, { projectId: 'proj-b', title: 'خيط', lead: 'claude', supervisor: null, executors: ['anti'], mode: 'A', ...over }, dir, T0);
    assert.throws(() => mk({ executors: ['reader'] }), /قراءة فقط/, 'المنفّذ يكتب الكود');
    assert.throws(() => mk({ supervisor: 'anti' }), /لا يكون مشرفاً على نفسه/);
    assert.throws(() => mk({ mode: 'B' }), /يتطلب مشرفاً/);
    assert.throws(() => mk({ executors: ['ghost'] }), /غير مسجّل/);
    assert.throws(() => mk({ executors: [] }), /المنفّذون/);
    const tA = mk({ title: 'خيط النمط أ', charter: 'القاعدة 1: اختبارات لكل تغيير.' });
    assert.equal(readBridge(bk, dir).charters.size, 1, 'الضوابط الأولى v1');
    passedChecks.push('اختبار سجل الوكلاء والخيوط (المعرّف والبرنامج يُتحقق منهما، والمنفّذ بصلاحية كتابة ومسجّل، ولا يشرف على نفسه، والنمط ب يتطلب مشرفاً، والضوابط الأولى v1، ومفتاح الجسر غير مفتاح المعرفة) بنجاح.');

    // ===================== 2. النمط (أ) =====================
    const plan = submitMessage(bk, 'claude', { threadId: tA.id, type: 'plan', body: 'الخطة: أضف المخزن.' }, dir, tick(1));
    assert.equal(plan.status, 'pending');
    assert.deepEqual(plan.to, ['anti'], 'الخطة إلى المنفّذين افتراضياً');
    assert.equal(plan.charterVersion, 1, 'الجولة تحمل إصدار الضوابط');
    let inbox = agentInbox(bk, 'anti', null, dir, tick(2)) as Inbox;
    assert.equal(inbox.approvedForYou.length, 0, 'لا يرى المستلم شيئاً قبل الاعتماد');
    assert.equal((agentThreadView(bk, 'anti', tA.id, 30, dir) as { messages: unknown[] }).messages.length, 0, 'ولا في الخيط');
    assert.equal((agentThreadView(bk, 'claude', tA.id, 30, dir) as { messages: unknown[] }).messages.length, 1, 'والمرسِل يرى جولته بحالتها');
    const approved = approveMessage(bk, plan.id, { body: 'الخطة: أضف المخزن والاختبارات.', note: 'أضفت الاختبارات' }, dir, tick(3));
    assert.equal(approved.originalBody, 'الخطة: أضف المخزن.', 'الأصل محفوظ ظاهراً');
    assert.match(approved.bodyHash ?? '', /^[a-f0-9]{64}$/);
    assert.throws(() => approveMessage(bk, plan.id, { body: 'تغيير بعد الاعتماد' }, dir), /مجمّد/, 'النص المعتمد لا يُعدَّل');
    inbox = agentInbox(bk, 'anti', null, dir, tick(4)) as Inbox;
    assert.equal(inbox.approvedForYou[0].body, 'الخطة: أضف المخزن والاختبارات.');
    assert.equal(inbox.approvedForYou[0].editedByCommander, true);
    assert.equal(inbox.approvedForYou[0].commanderNote, 'أضفت الاختبارات');
    assert.equal(inbox.threads[0].myLevels[0], 'executor');
    assert.ok(readBridge(bk, dir).messages.get(plan.id)!.readBy.anti, 'القراءة تُسجَّل تلقائياً');
    // 5.3.0 (قرار القائد): التقرير يصل مباشرة، فيعلّم الخطة «رُدّ عليها» فوراً
    const report = submitMessage(bk, 'anti', { threadId: tA.id, type: 'report', body: 'نُفّذ.', replyTo: plan.id, refs: { branch: 'feature/store', commits: ['abc1234'], files: ['src/a.ts'] } }, dir, tick(5));
    assert.deepEqual(report.to, ['claude'], 'التقرير إلى القائد التقني بلا مشرف');
    assert.deepEqual([report.status, report.autoApproved], ['approved', true], 'التقرير يصل مباشرة');
    assert.ok(readBridge(bk, dir).messages.get(plan.id)!.answeredBy.anti, 'ويعلّم الخطة «رُدّ عليها»');
    assert.equal((agentInbox(bk, 'anti', null, dir) as Inbox).approvedForYou.length, 0, 'فتخرج من صندوق المنفّذ');
    const got = (agentInbox(bk, 'claude', null, dir) as Inbox).approvedForYou.find((m) => m.id === report.id) as unknown as { deliveredDirectly?: boolean; approvedByCommanderAt?: string } | undefined;
    assert.ok(got && got.deliveredDirectly && !got.approvedByCommanderAt, 'ويصل إلى القائد التقني موسوماً «وصلت مباشرة» لا «اعتمدها القائد»');
    // ISS-058 (كشفه Antigravity عبر الجسر): «رُدّ عليها» عند اعتماد الرد لا عند إرساله. المراجعة ما زالت تنتظر الاعتماد
    const review = submitMessage(bk, 'claude', { threadId: tA.id, type: 'review', body: 'أضف اختبار الانحدار.', replyTo: report.id }, dir, tick(6));
    assert.equal(review.status, 'pending', 'المراجعة تنتظر القائد');
    assert.equal(readBridge(bk, dir).messages.get(report.id)!.answeredBy.claude, undefined, 'الرد المنتظر لا يعلّم الجولة «رُدّ عليها»');
    assert.equal((agentInbox(bk, 'claude', null, dir) as Inbox).approvedForYou.length, 1, 'فيبقى التقرير في الصندوق حتى يُعتمد الرد');
    returnMessage(bk, review.id, 'لا داعي، الاختبار موجود.', dir, tick(6));
    assert.equal(readBridge(bk, dir).messages.get(report.id)!.answeredBy.claude, undefined, 'والرد المُرجَع لا يعلّمها');
    assert.equal((agentInbox(bk, 'anti', null, dir) as Inbox).approvedForYou.length, 0, 'المُرجَعة لا تصل إلى المستلم');
    inbox = agentInbox(bk, 'claude', null, dir) as Inbox;
    assert.equal(inbox.returnedToYou[0].commanderNote, 'لا داعي، الاختبار موجود.', 'وتعود إلى مرسلها بالملاحظة');
    assert.equal(inbox.approvedForYou.length, 1, 'ولا يضيع التقرير بعد الإرجاع');
    assert.equal((agentInbox(bk, 'claude', null, dir) as Inbox).returnedToYou.length, 0, 'مرة واحدة');
    assert.equal((agentThreadView(bk, 'claude', tA.id, 30, dir) as { messages: Array<{ id: string; commanderNote?: string }> }).messages.find((m) => m.id === review.id)?.commanderNote, 'لا داعي، الاختبار موجود.', 'وتبقى في عرض الخيط لمرسلها بملاحظتها');
    assert.throws(() => returnMessage(bk, review.id, 'ثانية', dir), /لم يُقرَّر فيها/);
    const review2 = submitMessage(bk, 'claude', { threadId: tA.id, type: 'review', body: 'ممتاز.', replyTo: report.id }, dir, tick(6));
    approveMessage(bk, review2.id, {}, dir, tick(6));
    assert.ok(readBridge(bk, dir).messages.get(report.id)!.answeredBy.claude, 'اعتماد الرد يعلّمها «رُدّ عليها»');
    assert.equal((agentInbox(bk, 'claude', null, dir) as Inbox).approvedForYou.length, 0, 'فتخرج من الصندوق');
    const ch = submitMessage(bk, 'claude', { threadId: tA.id, type: 'charter', body: 'القاعدة 2: لا حزم خارجية.' }, dir, tick(7));
    approveMessage(bk, ch.id, {}, dir, tick(8));
    assert.equal((agentThreadView(bk, 'anti', tA.id, 30, dir) as { charter: { version: number; body: string } }).charter.version, 2, 'الضوابط المعتمدة تصبح v2');
    writeCharterByCommander(bk, tA.id, 'القاعدة 3 من القائد.', dir, tick(9));
    assert.equal(submitMessage(bk, 'claude', { threadId: tA.id, type: 'plan', body: 'خطة 2' }, dir, tick(10)).charterVersion, 3);
    passedChecks.push('اختبار النمط (أ) (الخطة تنتظر القائد ولا يراها المستلم، والاعتماد بتعديل يحفظ الأصل والبصمة ويجمّد النص، والقراءة تلقائية، والتقرير يصل مباشرة موسوماً ويعلّم الخطة (5.3.0)، و«رُدّ عليها» عند اعتماد المراجعة لا إرسالها فلا يضيع التقرير بعد الإرجاع ISS-058، والمُرجَعة لمرسلها وحده مرة واحدة بالملاحظة، والضوابط بإصدارات من الجولة ومن القائد) بنجاح.');

    // ===================== 3. النمط (ب) =====================
    const tB = createThread(bk, { projectId: 'proj-b', title: 'خيط النمط ب', lead: 'claude', supervisor: 'claude', executors: ['anti', 'qwen'], mode: 'B' }, dir, T0);
    const r1 = submitMessage(bk, 'anti', { threadId: tB.id, type: 'report', body: 'تقرير المنفّذ' }, dir, tick(11));
    assert.equal(r1.status, 'awaiting_endorsement', 'جولة المنفّذ تمرّ على المشرف أولاً');
    assert.deepEqual(r1.to, ['claude'], 'التقرير إلى المشرف');
    assert.deepEqual((agentInbox(bk, 'claude', tB.id, dir) as Inbox).awaitingYourEndorsement.map((m) => m.id), [r1.id], 'يراها المشرف');
    assert.equal((agentInbox(bk, 'qwen', tB.id, dir) as Inbox).awaitingYourEndorsement.length, 0, 'ولا يراها منفّذ آخر');
    assert.equal((agentThreadView(bk, 'qwen', tB.id, 30, dir) as { messages: unknown[] }).messages.length, 0);
    assert.throws(() => endorseMessage(bk, 'qwen', { messageId: r1.id, verdict: 'approve' }, dir), /لمشرف هذا الخيط وحده/);
    assert.throws(() => endorseMessage(bk, 'claude', { messageId: r1.id, verdict: 'revise' }, dir), /ملاحظة المشرف مطلوب/, 'يحتاج تعديلاً بلا ملاحظة');
    assert.throws(() => endorseMessage(bk, 'claude', { messageId: r1.id, verdict: 'maybe', note: 'x' }, dir), /approve أو revise/);
    const sPlan = submitMessage(bk, 'claude', { threadId: tB.id, type: 'plan', body: 'خطة المشرف' }, dir, tick(12));
    assert.equal(sPlan.status, 'pending', 'جولة المشرف والقائد التقني إلى القائد مباشرة');
    assert.throws(() => endorseMessage(bk, 'claude', { messageId: sPlan.id, verdict: 'approve' }, dir), /لا توصي على جولتك|لا تنتظر توصية/);
    const e1 = endorseMessage(bk, 'claude', { messageId: r1.id, verdict: 'revise', note: 'أضف التحقق', suggestedBody: 'تقرير المنفّذ مع التحقق' }, dir, tick(13));
    assert.equal(e1.status, 'pending', 'التوصية تنقلها إلى القائد');
    assert.equal(e1.endorsement?.verdict, 'revise');
    assert.notEqual(e1.status, 'approved', 'التوصية لا تعتمد');
    // ISS-057 (كشفه Antigravity عبر الجسر): التوصية لا تصل إلى المنفّذ قبل قرار القائد
    const ownBefore = (agentThreadView(bk, 'anti', tB.id, 30, dir) as { messages: Array<{ id: string; supervisorEndorsement?: unknown }> }).messages.find((m) => m.id === r1.id);
    assert.ok(ownBefore, 'المنفّذ يرى جولته بحالتها');
    assert.equal(ownBefore!.supervisorEndorsement, undefined, 'لكن بلا توصية المشرف قبل قرار القائد');
    assert.ok(!JSON.stringify(agentInbox(bk, 'anti', tB.id, dir)).includes('أضف التحقق'), 'ولا ملاحظة المشرف في صندوقه');
    assert.throws(() => endorseMessage(bk, 'claude', { messageId: r1.id, verdict: 'approve' }, dir), /لا تنتظر توصية/, 'لا توصية مرتين');
    const a1 = approveMessage(bk, r1.id, { useSuggested: true }, dir, tick(14));
    assert.equal(a1.body, 'تقرير المنفّذ مع التحقق');
    assert.equal(a1.originalBody, 'تقرير المنفّذ', 'تطبيق نص المشرف يحفظ الأصل');
    assert.equal((agentThreadView(bk, 'anti', tB.id, 30, dir) as { messages: Array<{ id: string; supervisorEndorsement?: { verdict: string } }> }).messages.find((m) => m.id === r1.id)!.supervisorEndorsement?.verdict, 'revise', 'وبعد قرار القائد تظهر التوصية');
    const r2 = submitMessage(bk, 'qwen', { threadId: tB.id, type: 'report', body: 'تقرير 2' }, dir, tick(15));
    assert.equal(approveMessage(bk, r2.id, {}, dir, tick(16)).status, 'approved', 'القائد يعتمد بلا انتظار التوصية');
    const r3 = submitMessage(bk, 'anti', { threadId: tB.id, type: 'question', body: 'سؤال' }, dir, tick(17));
    assert.equal(r3.status, 'awaiting_endorsement');
    setThreadMode(bk, tB.id, 'A', dir, tick(18));
    assert.equal(readBridge(bk, dir).messages.get(r3.id)!.status, 'pending', 'من (ب) إلى (أ): المنتظرة تنتقل إلى القائد');
    assert.throws(() => endorseMessage(bk, 'claude', { messageId: r3.id, verdict: 'approve' }, dir), /النمط \(ب\) فقط|لا تنتظر/);
    const r4q = submitMessage(bk, 'anti', { threadId: tB.id, type: 'question', body: 'سؤال 2' }, dir, tick(19));
    assert.equal(r4q.status, 'approved', '5.3.0: في (أ) سؤال المنفّذ يصل مباشرة');
    const r4 = submitMessage(bk, 'claude', { threadId: tB.id, type: 'plan', body: 'خطة في (أ)' }, dir, tick(19));
    assert.equal(r4.status, 'pending', 'والخطة تنتظر القائد');
    setThreadMode(bk, tB.id, 'B', dir, tick(20));
    assert.equal(readBridge(bk, dir).messages.get(r4.id)!.status, 'pending', 'من (أ) إلى (ب): المنتظرة تبقى عند القائد');
    assert.throws(() => setThreadMode(bk, tA.id, 'B', dir), /يتطلب مشرفاً/);
    const r5 = submitMessage(bk, 'anti', { threadId: tB.id, type: 'question', body: 'سؤال 3' }, dir, tick(21));
    assert.equal(r5.status, 'awaiting_endorsement');
    const noSup = updateThread(bk, tB.id, { supervisor: null }, dir, tick(22));
    assert.equal(noSup.mode, 'A', 'إزالة المشرف تعيد النمط (أ)');
    assert.equal(readBridge(bk, dir).messages.get(r5.id)!.status, 'pending', 'وما ينتظره ينتقل إلى القائد');
    passedChecks.push('اختبار النمط (ب) (جولة المنفّذ إلى المشرف وحده، والتوصية لا تصل إلى المنفّذ قبل قرار القائد ISS-057، والتوصية بحكمها وملاحظتها تنقلها إلى القائد ولا تعتمد، ولا توصية من غير المشرف ولا على جولته ولا مرتين، وتطبيق نص المشرف يحفظ الأصل، والاعتماد بلا توصية، والتبديل بين النمطين وإزالة المشرف) بنجاح.');

    // ===================== 4. القواعد =====================
    assert.throws(() => submitMessage(bk, 'claude', { threadId: tA.id, type: 'report', body: 'x' }, dir), /من المنفّذين فقط/);
    assert.throws(() => submitMessage(bk, 'anti', { threadId: tA.id, type: 'charter', body: 'x' }, dir), /القائد التقني/);
    assert.throws(() => submitMessage(bk, 'anti', { threadId: tA.id, type: 'directive', body: 'x' }, dir), /للقائد وحده/);
    assert.throws(() => submitMessage(bk, 'anti', { threadId: tA.id, type: 'answer', body: 'x' }, dir), /replyTo/);
    assert.throws(() => submitMessage(bk, 'anti', { threadId: tA.id, type: 'question', body: 'x', to: ['qwen'] }, dir), /ليس في هذا الخيط/);
    assert.throws(() => submitMessage(bk, 'anti', { threadId: tA.id, type: 'question', body: 'x', to: ['anti'] }, dir), /إلى نفسك/);
    assert.throws(() => submitMessage(bk, 'qwen', { threadId: tA.id, type: 'question', body: 'x' }, dir), /ليس لك فيه مستوى/);
    assert.throws(() => submitMessage(bk, 'anti', { threadId: tA.id, type: 'report', body: 'x', refs: { commits: ['zzz'] } }, dir), /إيداع غير صالح/);
    assert.throws(() => submitMessage(bk, 'anti', { threadId: tA.id, type: 'report', body: 'x', refs: { files: ['../etc/passwd'] } }, dir), /مسار ملف/);
    assert.throws(() => submitMessage(bk, 'anti', { threadId: tA.id, type: 'report', body: 'x'.repeat(20001) }, dir), /أطول من/);
    assert.throws(() => submitMessage(bk, 'anti', { threadId: tA.id, type: 'report', body: '   ' }, dir), /مطلوب/);
    const secret = 'sk-ant-' + 'a1B2c3D4e5F6g7H8i9J0kLmN';
    const leaked = submitMessage(bk, 'anti', { threadId: tA.id, type: 'question', body: `المفتاح ${secret} للتجربة` }, dir, tick(23));
    assert.ok(!leaked.body.includes(secret), 'الأسرار تُحذف عند الاستلام');
    const tFull = createThread(bk, { projectId: 'proj-b', title: 'حد', lead: 'claude', executors: ['anti'], mode: 'A' }, dir, T0);
    // 5.3.0: الحد للجولات المنتظرة (الخطط)؛ السؤال يصل مباشرة فلا ينتظر
    for (let i = 0; i < 20; i++) submitMessage(bk, 'claude', { threadId: tFull.id, type: 'plan', body: `خطة ${i}` }, dir, tick(30 + i));
    assert.throws(() => submitMessage(bk, 'claude', { threadId: tFull.id, type: 'plan', body: 'زيادة' }, dir), /تنتظر القائد/, 'حد 20 جولة غير معتمدة');
    const dirv = sendDirective(bk, tA.id, ['anti'], 'توجيه: ابدأ بالاختبارات.', dir, tick(60));
    assert.equal(dirv.status, 'approved');
    assert.equal(dirv.from, 'commander');
    assert.ok((agentInbox(bk, 'anti', tA.id, dir) as Inbox).approvedForYou.some((m) => m.id === dirv.id), 'التوجيه يصل فوراً');
    assert.throws(() => sendDirective(bk, tA.id, ['qwen'], 'x', dir), /ليس في هذا الخيط/);
    // 5.3.0: السؤال يصل مباشرة، فالمنتظرة هنا خطط القائد التقني
    const beforeClose = submitMessage(bk, 'claude', { threadId: tA.id, type: 'plan', body: 'خطة قبل الإغلاق' }, dir, tick(61));
    const beforeClose2 = submitMessage(bk, 'claude', { threadId: tA.id, type: 'plan', body: 'خطة ثانية قبل الإغلاق' }, dir, tick(61));
    updateThread(bk, tA.id, { status: 'closed' }, dir, tick(61));
    assert.throws(() => submitMessage(bk, 'anti', { threadId: tA.id, type: 'question', body: 'x' }, dir), /مغلق/);
    // ISS-059 (كشفه Antigravity عبر الجسر): الخيط المغلق لا يقبل اعتماداً ولا توجيهاً ولا ضوابط، والإرجاع مسموح
    assert.throws(() => approveMessage(bk, beforeClose.id, {}, dir), /مغلق/, 'لا اعتماد في خيط مغلق');
    assert.throws(() => sendDirective(bk, tA.id, ['anti'], 'x', dir), /مغلق/, 'ولا توجيه');
    assert.throws(() => writeCharterByCommander(bk, tA.id, 'x', dir), /مغلق/, 'ولا ضوابط');
    assert.equal(returnMessage(bk, beforeClose2.id, 'أُغلق الخيط', dir).status, 'returned', 'والإرجاع مسموح للتنظيف');
    const tBc = createThread(bk, { projectId: 'proj-b', title: 'مغلق ب', lead: 'claude', supervisor: 'claude', executors: ['anti'], mode: 'B' }, dir, T0);
    const awaitClosed = submitMessage(bk, 'anti', { threadId: tBc.id, type: 'report', body: 'تقرير' }, dir);
    updateThread(bk, tBc.id, { status: 'closed' }, dir);
    assert.throws(() => endorseMessage(bk, 'claude', { messageId: awaitClosed.id, verdict: 'approve' }, dir), /مغلق/, 'ولا توصية');
    passedChecks.push('اختبار قواعد الجسر (من يرسل التقرير والضوابط، والخيط المغلق لا يقبل اعتماداً ولا توصية ولا توجيهاً ولا ضوابط والإرجاع مسموح ISS-059، والتوجيه للقائد وحده، والجواب يحتاج replyTo، والمستلمون من الخيط لا النفس، ومن ليس في الخيط، والمراجع والمسارات، والطول، وحذف الأسرار، وحد 20 جولة، والتوجيه معتمد فوراً، والخيط المغلق) بنجاح.');

    // ===================== 5. الهوية و MCP =====================
    const realDir = resolveBridgeDir();
    agents(bk, realDir);
    saveAgent(bk, { id: 'anti', nameAr: 'Antigravity', harness: 'antigravity', capability: 'write', expectedClient: '' }, realDir, T0);
    const tM = createThread(bk, { projectId: 'proj-b', title: 'خيط MCP', lead: 'claude', supervisor: 'claude', executors: ['anti'], mode: 'B' }, realDir, T0);
    setKnowledgeDeviceKeyEnabled(true, kk);
    assert.equal(readAgentIdFromProcess(['node', 'x.ts', '--agent=anti'], {}), 'anti');
    assert.equal(readAgentIdFromProcess(['node', 'x.ts'], { SECOND_BRAIN_AGENT: 'qwen' }), 'qwen');
    assert.equal(readAgentIdFromProcess(['node', 'x.ts'], {}), null);
    const list = (): string[] => (handleMcpJsonRpcRequest({ jsonrpc: '2.0', id: 2, method: 'tools/list' }) as { result: { tools: Array<{ name: string }> } }).result.tools.map((t) => t.name);
    // 5.4.0: أداتا غرفة المشروع بدل أدوات الجسر الأربع، وفحوص الهوية كما هي
    const roomProject = loadSystemConfig().watchedProjects[0].id;
    setMcpAgentIdForTests(null);
    init('claude-code');
    assert.equal(list().length, 8, 'بلا معرّف وكيل: أداتا الغرفة لا تظهران');
    assert.match(tool(3, 'second_brain_room_read', {}).text, /--agent/, 'واستدعاؤها يشرح ما يجب فعله');
    setMcpAgentIdForTests('anti');
    init('antigravity', '2.0');
    assert.equal(list().length, 10, 'بمعرّف وكيل: 10 أدوات');
    assert.ok(BRIDGE_TOOL_NAMES.every((n) => list().includes(n)));
    assert.ok(!list().some((n) => /bridge_|approve|return|decide|directive/.test(n)), 'لا أدوات الجسر القديمة ولا أداة تعتمد أو ترجع');
    const unset = tool(4, 'second_brain_room_read', {});
    assert.equal(unset.isError, true);
    assert.match(unset.text, /لم يُحدَّد اسم البرنامج/, 'اسم البرنامج غير محدد ← مرفوض');
    assert.equal(readBridge(bk, realDir).agents.get('anti')!.lastSeen?.client, 'antigravity', 'وآخر ظهور مسجّل للقائد');
    adoptLastSeenClient(bk, 'anti', realDir, T0);
    const rooms = JSON.parse(tool(5, 'second_brain_room_read', {}).text) as { you: string; projects: Array<{ id: string }>; noteAr: string };
    assert.equal(rooms.you, 'anti', 'بعد اعتماد الاسم يعمل');
    assert.ok(rooms.projects.some((p) => p.id === roomProject), 'وبلا مشروع يعرض المشاريع');
    assert.match(rooms.noteAr, /الأمر بالتنفيذ يأتي من القائد/);
    const sent = JSON.parse(tool(6, 'second_brain_room_post', { projectId: roomProject, body: 'أنجزت الخطوة 1 عبر MCP' }).text) as { id: string };
    assert.equal(readBridge(bk, realDir).posts.get(sent.id)!.from, 'anti', 'الكاتب من معرّف الوكيل');
    tool(7, 'second_brain_room_post', { projectId: roomProject, body: 'محاولة انتحال', from: 'claude', sourceAI: 'claude-code' });
    const spoofed = [...readBridge(bk, realDir).posts.values()].filter((m) => m.body === 'محاولة انتحال');
    assert.ok(spoofed.length === 1 && spoofed.every((m) => m.from === 'anti'), 'لا معامل يغيّر الكاتب: يبقى من معرّف الوكيل');
    assert.match(tool(8, 'second_brain_room_post', { projectId: 'no-such-project', body: 'x' }).text, /مشروع غير معروف/);
    init('claude-code-impostor');
    assert.match(tool(9, 'second_brain_room_read', {}).text, /لا يطابق/, 'برنامج غير المسجّل ← مرفوض');
    setMcpAgentIdForTests('claude');
    init('claude-code');
    const read = JSON.parse(tool(10, 'second_brain_room_read', { projectId: roomProject }).text) as { posts: Array<{ body: string; fromName: string }> };
    assert.ok(read.posts.some((p) => p.body === 'أنجزت الخطوة 1 عبر MCP' && p.fromName === 'Antigravity'), 'وكيل آخر يقرأ ما كتبه الأول باسمه');
    setMcpAgentIdForTests('ghost');
    assert.match(tool(12, 'second_brain_room_read', {}).text, /غير مسجّل/);
    saveAgent(bk, { id: 'qwen', nameAr: 'Qwen المكتبي', harness: 'claude-code-ollama', capability: 'write', enabled: false }, realDir, T0);
    setMcpAgentIdForTests('qwen');
    assert.match(tool(13, 'second_brain_room_read', {}).text, /معطّل/);
    setMcpAgentIdForTests('claude');
    setKnowledgeDeviceKeyEnabled(false);
    assert.match(tool(14, 'second_brain_room_read', {}).text, /غير متاحة الآن/, 'بلا النسخة المحلية: رسالة واضحة');
    setKnowledgeDeviceKeyEnabled(true, kk);
    const audit = readMcpAudit(30).filter((a) => a.tool.startsWith('second_brain_room_'));
    assert.ok(audit.some((a) => a.agent === 'anti') && audit.some((a) => a.agent === 'claude'), 'سجل العمليات يحمل معرّف الوكيل');
    assert.ok(!JSON.stringify(audit).includes('أنجزت الخطوة 1'), 'وبلا محتوى');
    void tM;
    passedChecks.push('اختبار الهوية و MCP بأداتي الغرفة (المعرّف من --agent أو المتغير، وبلاه لا تظهر الأداتان وتشرحان السبب، وبه 10 أدوات بلا أدوات الجسر القديمة، واسم البرنامج غير المحدد مرفوض ثم يُعتمد، والكاتب من المعرّف لا من معامل، والمشروع المجهول مرفوض، ووكيل آخر يقرأ ما كُتب، والبرنامج غير المطابق والوكيل المجهول والمعطّل مرفوضون، وبلا النسخة المحلية رسالة واضحة، والسجل بالمعرّف بلا محتوى) بنجاح.');

    // ===================== 6. التشفير والنسخ =====================
    const files = listBridgeFiles(realDir);
    assert.ok(files.length >= 6);
    for (const f of files) {
      const raw = fs.readFileSync(f.file, 'utf8');
      for (const plain of ['تقرير عبر MCP', 'Antigravity', 'خيط MCP', 'antigravity']) assert.ok(!raw.includes(plain), `لا نص مقروء في ${path.basename(f.file)}`);
    }
    assert.equal(readBridge(deriveBridgeKey(Buffer.alloc(32, 7)), realDir).unreadable, files.length, 'مفتاح آخر لا يفتح شيئاً');
    assert.equal(readBridge(kk, realDir).unreadable, files.length, 'ولا مفتاح المعرفة نفسه');
    assert.ok(isExpectedBackupEntry('Second-Brain-System/data/agent-bridge/messages/M-0123456789abcdef.enc.json'));
    assert.ok(isExpectedBackupEntry('Second-Brain-System/data/agent-bridge/agents/A-claude.enc.json'));
    assert.equal(isExpectedBackupEntry('Second-Brain-System/data/agent-bridge/messages/evil.cmd'), false);
    assert.equal(isExpectedBackupEntry('Second-Brain-System/data/agent-bridge/../../x.enc.json'), false);
    const bk1 = openEncryptedBackup(createEncryptedSystemBackup(unlockVault(real.masterPassword), { outputDir: path.join(base, 'backups'), extraOutputDir: '' }).backupFilePath, real.masterPassword);
    assert.equal(Object.keys(bk1.filesMap).filter((k) => k.includes('/agent-bridge/')).length, files.length, 'الجسر كله في النسخة الكاملة');
    const fam = openEncryptedBackup(createEncryptedSystemBackup(unlockVault(real.masterPassword), { outputDir: path.join(base, 'backups2'), extraOutputDir: '' }).backupFilePath, real.emergencyKey);
    assert.ok(!Object.keys(fam.filesMap).some((k) => k.includes('/agent-bridge/')), 'ولا شيء منه في الجزء العائلي');
    passedChecks.push('اختبار تشفير الجسر ونسخه (لا نص ولا اسم مقروء في ملفاته، ولا يفتحه مفتاح آخر ولا مفتاح المعرفة نفسه، والنسخة الكاملة تحمله والعائلية لا، ومسارات الاستعادة المسموحة فقط) بنجاح.');

    // 5.4.0: جولة بالطريقة القديمة عبر الخدمة (لا أداة MCP لها الآن) لفحوص المسارات والأرشيف
    const legacy = submitMessage(bk, 'anti', { threadId: tM.id, type: 'report', body: 'تقرير قديم', refs: { commits: ['deadbeef'] } }, realDir, T0);
    endorseMessage(bk, 'claude', { messageId: legacy.id, verdict: 'approve', note: 'سليم' }, realDir, T0);
    // ===================== 7. المسارات =====================
    registerWatchedProject({ id: 'proj-b', name: 'مشروع الجسر', path: base, descriptionAr: '', wifeSummaryAr: '', monthlyIncome: '0', billingNotes: '' });
    const server = await startSecondBrainDesktopServer(0);
    const port = (server.address() as AddressInfo).port;
    try {
      const get = async (p: string, cookie?: string) => {
        const r = await rawRequest(port, { path: p, headers: cookie ? { Cookie: cookie } : {} });
        return { status: r.status, body: r.body ? JSON.parse(r.body) : null };
      };
      assert.equal((await get('/api/bridge/state')).status, 401, 'بلا جلسة');
      const famCookie = String((await postJson(port, '/api/vault/unlock', { key: real.emergencyKey })).headers['set-cookie'] ?? '').split(';')[0];
      assert.equal((await get('/api/bridge/state', famCookie)).status, 403, 'العائلة لا ترى الجسر');
      assert.equal((await postJson(port, '/api/bridge/messages/approve', { id: legacy.id }, famCookie)).status, 403, 'ولا تعتمد');
      resetSessionStateForTests();
      const cookie = String((await postJson(port, '/api/vault/unlock', { key: real.masterPassword })).headers['set-cookie'] ?? '').split(';')[0];
      const st = (await get('/api/bridge/state', cookie)).body as { agents: Array<{ id: string; mcp: { json: string } }>; queue: Array<{ id: string; endorsement: { verdictAr: string } | null }>; pendingCount: number; projects: Array<{ id: string }>; defaultMode: string; summaryAr: string };
      assert.ok(st.agents.find((a) => a.id === 'anti')!.mcp.json.includes('--agent=anti'), 'سطر إعداد MCP بالمعرّف');
      assert.equal(st.queue.find((q) => q.id === legacy.id)!.endorsement!.verdictAr, 'موافق');
      assert.ok(st.pendingCount >= 1);
      assert.match(st.summaryAr, /بانتظار موافقتك/);
      assert.equal(st.defaultMode, 'A', 'النمط الافتراضي (أ)');
      assert.equal((await postJson(port, '/api/bridge/default-mode', { mode: 'B' }, cookie)).status, 200);
      assert.equal(((await get('/api/bridge/state', cookie)).body as { defaultMode: string }).defaultMode, 'B');
      assert.equal((await postJson(port, '/api/bridge/default-mode', { mode: 'C' }, cookie)).status, 400);
      assert.equal((await postJson(port, '/api/bridge/messages/approve', { id: '../x' }, cookie)).status, 400);
      const ap = await postJson(port, '/api/bridge/messages/approve', { id: legacy.id, body: 'تقرير عبر MCP (معدّل)', note: 'جيد' }, cookie);
      assert.equal(ap.status, 200, ap.body);
      assert.equal(JSON.parse(ap.body).message.edited, true);
      assert.equal((await postJson(port, '/api/bridge/messages/approve', { id: legacy.id }, cookie)).status, 400, 'لا اعتماد مرتين');
      const created = await postJson(port, '/api/bridge/threads/create', { projectId: 'proj-b', title: 'خيط من الواجهة', lead: 'claude', supervisor: 'claude', executors: ['anti'], charter: 'ضابط' }, cookie);
      assert.equal(created.status, 200, created.body);
      const newT = JSON.parse(created.body).thread as { id: string; mode: string };
      assert.equal(newT.mode, 'B', 'يأخذ النمط الافتراضي');
      assert.equal((await postJson(port, '/api/bridge/threads/create', { projectId: 'nope', title: 'x', lead: 'claude', executors: ['anti'] }, cookie)).status, 400, 'المشروع من الرادار فقط');
      assert.equal((await postJson(port, '/api/bridge/threads/mode', { id: newT.id, mode: 'A' }, cookie)).status, 200);
      assert.equal((await postJson(port, '/api/bridge/threads/update', { id: newT.id, projectId: 'other' }, cookie)).status, 400, 'مشروع الخيط لا يتغيّر');
      assert.equal((await postJson(port, '/api/bridge/charter', { threadId: newT.id, body: 'ضابط 2' }, cookie)).status, 200);
      const dr = await postJson(port, '/api/bridge/directive', { threadId: newT.id, to: ['anti'], body: 'ابدأ' }, cookie);
      assert.equal(dr.status, 200, dr.body);
      const th = (await get('/api/bridge/thread?id=' + newT.id, cookie)).body as { charters: Array<{ version: number }>; messages: Array<{ typeAr: string; fromName: string }> };
      assert.equal(th.charters[0].version, 2, 'الأحدث أولاً');
      assert.equal(th.messages[0].typeAr, 'توجيه من القائد');
      assert.equal(th.messages[0].fromName, 'القائد');
      assert.equal((await get('/api/bridge/thread?id=T-000000000000', cookie)).status, 404);
      assert.equal((await get('/api/bridge/thread?id=../x', cookie)).status, 400);
      const sv = await postJson(port, '/api/bridge/agents/save', { id: 'gemma', nameAr: 'Gemma على الماك', harness: 'claude-code-ollama', capability: 'read', device: 'MacBook' }, cookie);
      assert.equal(sv.status, 200, sv.body);
      assert.equal((await postJson(port, '/api/bridge/agents/save', { id: 'Bad Id', nameAr: 'x', harness: 'other', capability: 'read' }, cookie)).status, 400);
      assert.equal((await postJson(port, '/api/bridge/agents/adopt', { id: 'gemma' }, cookie)).status, 400, 'لا اسم للاعتماد قبل أول ظهور');
      const q2 = submitMessage(bk, 'claude', { threadId: newT.id, type: 'plan', body: 'خطة للإرجاع' }, realDir);
      assert.equal((await postJson(port, '/api/bridge/messages/return', { id: q2.id }, cookie)).status, 400, 'الإرجاع يحتاج ملاحظة');
      assert.equal((await postJson(port, '/api/bridge/messages/return', { id: q2.id, note: 'وضّح' }, cookie)).status, 200);
    } finally {
      resetSessionStateForTests();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
    passedChecks.push('اختبار مسارات الجسر (بلا جلسة 401 والعائلة 403 حتى في الاعتماد، والحالة بسطر إعداد MCP والتوصية والعدد، والنمط الافتراضي، والاعتماد بتعديل مرة واحدة، وإنشاء الخيط من مشروع الرادار وتبديل نمطه وضوابطه والتوجيه، ورفض المعرّفات غير الصالحة، والوكيل والاعتماد والإرجاع بملاحظة) بنجاح.');
  } finally {
    setMcpAgentIdForTests(null);
    resetMcpClientForTests();
    setKnowledgeDeviceKeyEnabled(true);
    resetSessionStateForTests();
    fs.rmSync(base, { recursive: true, force: true });
    fs.rmSync(resolveBridgeDir(), { recursive: true, force: true });
  }
  return passedChecks;
}
