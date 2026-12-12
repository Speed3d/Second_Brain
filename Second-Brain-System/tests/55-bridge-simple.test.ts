/**
 * ============================================================================
 * الملف: tests/55-bridge-simple.test.ts
 * القسم: Tests (الاختبارات الدائمة الموثقة — القانون الثامن)
 * Hint بالعربي: اختبارات تبسيط الجسر (الإصدار 5.3.0، قرارات القائد الثلاثة 2026-12-12):
 *               - (أ) رسائل مباشرة بلا تجهيز: بلا threadId يُنشأ «💬 مباشر» للمشروع ويتّسع تلقائياً (ولوكيل قراءة فقط)،
 *                 ويُعاد استعماله، ويرفض غير المسجّل والنفس وبلا مشروع، ولا ضوابط فيه.
 *               - (ب) الاعتماد حسب النوع: السؤال والجواب والتقرير تصل مباشرة موسومة (وللوكيل ملاحظة «للاطلاع فقط»)،
 *                 والجواب الواصل يعلّم السؤال «رُدّ عليه»، والخطة تنتظر، وفي النمط (ب) تمرّ جولة المنفّذ على المشرف.
 *               - (ج) حذف الخيط: يختفي من الصندوق والعرض والحالة و«بانتظار قرارك»، ولا يُعدَّل، والحذف يبقى عند الدمج
 *                 وعبر المزامنة بين جهازين حتى مع تعديل متزامن. والمغلق يُعرض مؤرشفاً.
 *               - أداة MCP بلا threadId، ومسار الحذف بكلمة المرور، والحد الأدنى 5.3.0.
 * ============================================================================
 */

import * as assert from 'node:assert/strict';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { getSystemRootDir, loadSystemConfig } from '../src/core/config-manager.ts';
import { mergeBridgeValues } from '../src/features/agent-bridge/bridge-merge.ts';
import { agentInbox, agentThreadView, approveMessage, createThread, deleteThread, saveAgent, submitMessage, updateThread } from '../src/features/agent-bridge/bridge-service.ts';
import { deriveBridgeKey, readBridge } from '../src/features/agent-bridge/bridge-store.ts';
import type { ThreadRecord } from '../src/features/agent-bridge/bridge-types.ts';
import { deriveKnowledgeKey } from '../src/features/knowledge/knowledge-store.ts';
import { MIN_SYNC_APP_VERSION, runSyncCycle } from '../src/features/sync/multi-writer-sync.ts';
import type { SyncContext } from '../src/features/sync/sync-context.ts';
import { listConflicts } from '../src/features/sync/sync-store.ts';
import { getBridgeRoutes } from '../src/features/dashboard-app/routes/bridge-routes.ts';
import { createVault, unlockVault } from '../src/features/vault/vault-manager.ts';
import { writeFixtureFile } from './test-environment.ts';

type Inbox = { threads: Array<{ id: string }>; approvedForYou: Array<{ id: string; deliveredDirectly?: boolean; deliveredNoteAr?: string; approvedByCommanderAt?: string; body: string }> };
const PASS = 'Bridge-Simple-Test-Pass-2026';

function makeDevice(base: string, name: string, syncRoot: string, vaultSource: string): SyncContext {
  const rootDir = path.join(base, name);
  const dataDir = path.join(rootDir, 'Second-Brain-System', 'data');
  const vaultFile = path.join(dataDir, 'encrypted-vault', 'vault.aes256.json');
  fs.mkdirSync(path.dirname(vaultFile), { recursive: true });
  fs.copyFileSync(vaultSource, vaultFile);
  const ctx: SyncContext = {
    device: { deviceId: `id-${name}`, deviceName: name, platform: 'test' },
    syncRoot,
    rootDir,
    dataDir,
    vaultFile,
    obsidianDir: path.join(rootDir, 'Obsidian-Vault'),
    brandingPath: path.join(rootDir, 'config', 'branding.json'),
    settingsPath: path.join(rootDir, 'config', 'settings.json'),
  };
  writeFixtureFile(ctx.brandingPath, JSON.stringify({ appName: 'Second Brain' }));
  writeFixtureFile(ctx.settingsPath, JSON.stringify({ watchedProjects: [] }));
  fs.mkdirSync(ctx.obsidianDir, { recursive: true });
  return ctx;
}

/**
 * Hint بالعربي: دالة تشغيل اختبارات تبسيط الجسر. المخرجات: قائمة الفحوص الناجحة.
 */
export async function runBridgeSimpleTests(): Promise<string[]> {
  const passedChecks: string[] = [];
  const base = path.join(loadSystemConfig().paths.rootDir, 'bridge-simple-sim');
  fs.rmSync(base, { recursive: true, force: true });
  try {
    const bk = deriveBridgeKey(crypto.randomBytes(32));
    const dir = path.join(base, 'b');
    let clock = Date.parse('2026-12-12T12:00:00.000Z');
    const at = () => new Date((clock += 1000));
    for (const [id, cap] of [['claude-mac', 'write'], ['claude-laptop', 'write'], ['antigravity', 'write'], ['ollama-laptop', 'read']] as const) {
      saveAgent(bk, { id, nameAr: id, harness: id.startsWith('antigravity') ? 'antigravity' : id.startsWith('ollama') ? 'claude-code-ollama' : 'claude-code', capability: cap, expectedClient: 'claude-code' }, dir, at());
    }

    // ===================== 1. (أ) رسائل مباشرة =====================
    const q = submitMessage(bk, 'claude-mac', { projectId: 'second-brain', type: 'question', body: 'هل تصلك هذه الجولة والخزنة مقفلة؟', to: ['claude-laptop'] }, dir, at());
    const dt = readBridge(bk, dir).threads.get(q.threadId)!;
    assert.deepEqual([dt.direct, dt.projectId, dt.lead, dt.executors, dt.status], [true, 'second-brain', 'claude-mac', ['claude-laptop'], 'open'], 'أُنشئ «💬 مباشر» للمشروع بالمرسِل والمستلم');
    const again = submitMessage(bk, 'claude-mac', { projectId: 'second-brain', type: 'question', body: 'وسؤال لـ Ollama', to: ['ollama-laptop'] }, dir, at());
    assert.equal(again.threadId, q.threadId, 'الخيط المباشر نفسه يُعاد استعماله');
    assert.deepEqual(readBridge(bk, dir).threads.get(q.threadId)!.executors, ['claude-laptop', 'ollama-laptop'], 'ويتّسع بالمستلم الجديد (ولو قراءة فقط)');
    const other = submitMessage(bk, 'claude-laptop', { projectId: 'other-project', type: 'question', body: 'مشروع آخر', to: ['antigravity'] }, dir, at());
    assert.notEqual(other.threadId, q.threadId, 'لكل مشروع خيطه المباشر');
    assert.throws(() => submitMessage(bk, 'claude-mac', { projectId: 'second-brain', type: 'question', body: 'x', to: ['ghost'] }, dir), /ليس وكيلاً مسجّلاً/);
    assert.throws(() => submitMessage(bk, 'claude-mac', { projectId: 'second-brain', type: 'question', body: 'x', to: ['claude-mac'] }, dir), /إلى نفسك/);
    assert.throws(() => submitMessage(bk, 'claude-mac', { type: 'question', body: 'x', to: ['claude-laptop'] }, dir), /projectId/);
    assert.throws(() => submitMessage(bk, 'claude-mac', { projectId: 'second-brain', type: 'question', body: 'x' }, dir), /حدّد to/);
    assert.throws(() => submitMessage(bk, 'claude-mac', { projectId: 'second-brain', type: 'charter', body: 'x', to: ['claude-laptop'] }, dir), /الضوابط في خيط بمستويات/);
    // داخل الخيط المباشر بمعرّفه: مستلم جديد يُضاف بلا تعديل يدوي
    const viaId = submitMessage(bk, 'claude-laptop', { threadId: q.threadId, type: 'question', body: 'إلى Antigravity', to: ['antigravity'] }, dir, at());
    assert.ok(readBridge(bk, dir).threads.get(q.threadId)!.executors.includes('antigravity') && viaId.to[0] === 'antigravity', 'بمعرّف الخيط المباشر أيضاً يتّسع');
    passedChecks.push('اختبار الرسائل المباشرة (بلا خيط يُنشأ «💬 مباشر» للمشروع بالمرسِل والمستلم، ويُعاد استعماله ويتّسع بأي وكيل مسجّل ولو قراءة فقط، ولكل مشروع خيطه، ويُرفض غير المسجّل والنفس وبلا مشروع أو مستلم، ولا ضوابط فيه) بنجاح.');

    // ===================== 2. (ب) الاعتماد حسب النوع =====================
    assert.deepEqual([q.status, q.autoApproved, typeof q.bodyHash], ['approved', true, 'string'], 'السؤال يصل مباشرة ببصمة');
    const inbox = agentInbox(bk, 'claude-laptop', null, dir, at()) as unknown as Inbox;
    const seen = inbox.approvedForYou.find((m) => m.id === q.id)!;
    assert.ok(seen.deliveredDirectly && !seen.approvedByCommanderAt, 'في صندوق اللابتوب موسوماً «وصلت مباشرة» لا «اعتمدها القائد»');
    assert.match(seen.deliveredNoteAr ?? '', /للاطلاع فقط/, 'ومعه ملاحظة: معلومات فقط، والتنفيذ بأمر القائد');
    const ans = submitMessage(bk, 'claude-laptop', { threadId: q.threadId, type: 'answer', body: 'نعم وصلت.', replyTo: q.id }, dir, at());
    assert.deepEqual([ans.status, ans.to], ['approved', ['claude-mac']], 'الجواب يصل مباشرة إلى السائل');
    assert.ok(readBridge(bk, dir).messages.get(q.id)!.answeredBy['claude-laptop'], 'ويعلّم السؤال «رُدّ عليه»');
    assert.ok(!(agentInbox(bk, 'claude-laptop', null, dir) as unknown as Inbox).approvedForYou.some((m) => m.id === q.id), 'فيخرج من صندوقه');
    const planD = submitMessage(bk, 'claude-mac', { threadId: q.threadId, type: 'plan', body: 'الخطة', to: ['claude-laptop'] }, dir, at());
    assert.equal(planD.status, 'pending', 'الخطة تنتظر القائد حتى في المباشر');
    assert.ok(!(agentInbox(bk, 'claude-laptop', null, dir) as unknown as Inbox).approvedForYou.some((m) => m.id === planD.id), 'ولا يراها المستلم قبل الاعتماد');
    approveMessage(bk, planD.id, {}, dir, at());
    assert.ok((agentInbox(bk, 'claude-laptop', null, dir) as unknown as Inbox).approvedForYou.find((m) => m.id === planD.id)?.approvedByCommanderAt, 'وبعد الاعتماد تصل «اعتمدها القائد»');
    const tB = createThread(bk, { projectId: 'second-brain', title: 'بمستويات', lead: 'claude-mac', supervisor: 'claude-mac', executors: ['claude-laptop'], mode: 'B' }, dir, at());
    const rB = submitMessage(bk, 'claude-laptop', { threadId: tB.id, type: 'report', body: 'تقرير' }, dir, at());
    assert.equal(rB.status, 'awaiting_endorsement', 'في النمط (ب) تقرير المنفّذ يمرّ على المشرف (لا يصل مباشرة)');
    const qB = submitMessage(bk, 'claude-mac', { threadId: tB.id, type: 'question', body: 'سؤال المشرف' }, dir, at());
    assert.equal(qB.status, 'approved', 'وسؤال غير المنفّذ يصل مباشرة');
    passedChecks.push('اختبار الاعتماد حسب النوع (السؤال والجواب والتقرير تصل مباشرة موسومة وبملاحظة «للاطلاع فقط»، والجواب يعلّم السؤال، والخطة تنتظر ولا تُرى قبل الاعتماد ثم تصل «اعتمدها القائد»، وفي النمط (ب) تقرير المنفّذ يمرّ على المشرف) بنجاح.');

    // ===================== 3. (ج) الحذف والأرشفة =====================
    const tT = createThread(bk, { projectId: 'second-brain', title: 'خيط تجربة', lead: 'claude-mac', supervisor: null, executors: ['claude-laptop'], mode: 'A' }, dir, at());
    const pend = submitMessage(bk, 'claude-mac', { threadId: tT.id, type: 'plan', body: 'خطة في خيط التجربة' }, dir, at());
    deleteThread(bk, tT.id, dir, at());
    assert.throws(() => deleteThread(bk, tT.id, dir), /غير موجود/, 'لا حذف مرتين');
    assert.throws(() => updateThread(bk, tT.id, { status: 'open' }, dir), /غير موجود/, 'ولا تعديل بعده');
    assert.throws(() => submitMessage(bk, 'claude-mac', { threadId: tT.id, type: 'question', body: 'x' }, dir), /غير موجود/, 'ولا إرسال');
    assert.throws(() => agentThreadView(bk, 'claude-laptop', tT.id, 30, dir), /غير موجود/);
    assert.ok(!(agentInbox(bk, 'claude-laptop', null, dir) as unknown as Inbox).threads.some((t) => t.id === tT.id), 'ويختفي من الصندوق');
    assert.throws(() => updateThread(bk, tB.id, { status: 'deleted' }, dir), /بزر/, 'الحذف بزره لا بتعديل الحالة');
    const del = readBridge(bk, dir).threads.get(tT.id)!;
    const edited: ThreadRecord = { ...del, status: 'open', title: 'عُدّل على جهاز آخر', updatedAt: '2099-01-01T00:00:00.000Z' };
    assert.equal((mergeBridgeValues('thread', del, edited) as ThreadRecord).status, 'deleted', 'الحذف يبقى أمام تعديل أحدث');
    assert.deepEqual(mergeBridgeValues('thread', del, edited), mergeBridgeValues('thread', edited, del), 'والدمج متماثل');
    // الحالة كما تراها الواجهة: لا خيط محذوف ولا جولته في «بانتظار قرارك»، والمغلق موجود (يُعرض مؤرشفاً)
    updateThread(bk, tB.id, { status: 'closed' }, dir, at());
    const data = readBridge(bk, dir);
    const visible = [...data.threads.values()].filter((t) => t.status !== 'deleted');
    assert.ok(!visible.some((t) => t.id === tT.id) && visible.some((t) => t.id === tB.id && t.status === 'closed'), 'المحذوف مخفي والمغلق باقٍ للأرشيف');
    assert.ok(data.messages.has(pend.id), 'جولات المحذوف تبقى مشفّرة مخفية (لا حذف جماعي يحتاج تأكيداً)');
    const routes = getBridgeRoutes();
    const delRoute = routes.find((r) => r.path === '/api/bridge/threads/delete')!;
    assert.ok(delRoute.requiresSession && delRoute.commanderOnly, 'مسار الحذف للقائد');
    const src = fs.readFileSync(path.join(getSystemRootDir(), 'src', 'features', 'dashboard-app', 'routes', 'bridge-routes.ts'), 'utf-8');
    const i = src.indexOf("'/api/bridge/threads/delete'");
    assert.match(src.slice(i, src.indexOf("path: '", i + 10)), /assertSettingsAuth\(session\)/, 'وبكلمة المرور الرئيسية');
    assert.match(src, /alive\(m\.threadId\)/, 'و«بانتظار قرارك» يستبعد جولات المحذوف');
    passedChecks.push('اختبار حذف الخيط (لا حذف مرتين ولا تعديل ولا إرسال ولا عرض بعده، ويختفي من الصندوق، والحذف بزره وحده، ويبقى أمام تعديل أحدث بدمج متماثل، والمغلق باقٍ للأرشيف، وجولاته مخفية بلا حذف جماعي، والمسار للقائد بكلمة المرور ويستبعدها من «بانتظار قرارك») بنجاح.');

    // ===================== 4. الحذف عبر المزامنة بين جهازين =====================
    assert.ok(MIN_SYNC_APP_VERSION >= '5.3.0', 'الحد الأدنى 5.3.0 على الأقل: الخيط المحذوف يرفضه كود 5.2.x');
    const syncRoot = path.join(base, 'Drive', 'Second-Brain-Sync');
    fs.mkdirSync(syncRoot, { recursive: true });
    const seed = path.join(base, 'seed', 'vault.aes256.json');
    fs.mkdirSync(path.dirname(seed), { recursive: true });
    createVault(PASS, seed);
    const A = makeDevice(base, 'Asus', syncRoot, seed);
    const B = makeDevice(base, 'Mac', syncRoot, seed);
    const vA = unlockVault(PASS, A.vaultFile);
    const vB = unlockVault(PASS, B.vaultFile);
    const sbk = deriveBridgeKey(deriveKnowledgeKey(vA.dataKey));
    const bd = (c: SyncContext) => path.join(c.dataDir, 'agent-bridge');
    const cycle = (c: SyncContext, v: typeof vA) => runSyncCycle(c, v, { now: (clock += 1000) });
    cycle(A, vA);
    cycle(B, vB);
    saveAgent(sbk, { id: 'claude-mac', nameAr: 'mac', harness: 'claude-code', capability: 'write', expectedClient: 'claude-code' }, bd(A), at());
    saveAgent(sbk, { id: 'claude-laptop', nameAr: 'laptop', harness: 'claude-code', capability: 'write', expectedClient: 'claude-code' }, bd(A), at());
    const st = submitMessage(sbk, 'claude-mac', { projectId: 'p1', type: 'question', body: 'سؤال', to: ['claude-laptop'] }, bd(A), at());
    cycle(A, vA);
    cycle(B, vB);
    assert.ok(readBridge(sbk, bd(B)).threads.get(st.threadId)?.direct, 'الخيط المباشر وصل إلى الماك');
    // تعارض متزامن: Asus يحذف، والماك يغلقه قبل أن يصله الحذف
    deleteThread(sbk, st.threadId, bd(A), at());
    updateThread(sbk, st.threadId, { status: 'closed' }, bd(B), at());
    cycle(A, vA);
    cycle(B, vB);
    cycle(A, vA);
    assert.equal(readBridge(sbk, bd(A)).threads.get(st.threadId)!.status, 'deleted', 'محذوف على Asus');
    assert.equal(readBridge(sbk, bd(B)).threads.get(st.threadId)!.status, 'deleted', 'وعلى الماك رغم إغلاقه المتزامن');
    assert.equal(listConflicts(A, vA.dataKey).length + listConflicts(B, vB.dataKey).length, 0, 'بلا تعارض');
    passedChecks.push('اختبار الحذف بين جهازين (الخيط المباشر يصل، والحذف على جهاز مع إغلاق متزامن على الآخر ينتهي محذوفاً على الجهازين بلا تعارض، والحد الأدنى 5.3.0) بنجاح.');
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
  return passedChecks;
}
