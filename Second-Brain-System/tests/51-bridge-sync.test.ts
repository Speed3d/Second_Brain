/**
 * ============================================================================
 * الملف: tests/51-bridge-sync.test.ts
 * القسم: Tests (الاختبارات الدائمة الموثقة — القانون الثامن)
 * Hint بالعربي: اختبارات مزامنة جسر الوكلاء بين الأجهزة (الإصدار 4.11.0، قرارات القائد 2026-12-07)، بمحاكاة
 *               ثلاثة أجهزة (Asus والماك ومكتبي جديد يلتحق لاحقاً) ومجلد Drive وهمي:
 *               الدمج التلقائي (متماثل وحتمي، والقراءات تُجمع، والحالة لا تتراجع، وأول قرار للقائد يبقى، وآخر ظهور
 *               الأحدث، والضوابط المختلفة تعارض حقيقي)، والجسران يجتمعان، والمكتبي يلتحق بكل شيء، والقراءة المتزامنة
 *               بلا تعارض، وآخر ظهور باسم الجهاز، وملف تشغيل وكيل Ollama يُكتب على كل جهاز بمساراته، والحد الأدنى 4.11.0.
 * ============================================================================
 */

import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { loadSystemConfig } from '../src/core/config-manager.ts';
import { deriveBridgeKey, readBridge } from '../src/features/agent-bridge/bridge-store.ts';
import { mergeAgents, mergeBridgeValues, mergeMessages } from '../src/features/agent-bridge/bridge-merge.ts';
import { agentInbox, approveMessage, createThread, resolveMcpAgent, returnMessage, saveAgent, submitMessage, writeCharterByCommander } from '../src/features/agent-bridge/bridge-service.ts';
import type { AgentRecord, MessageRecord } from '../src/features/agent-bridge/bridge-types.ts';
import { deriveKnowledgeKey } from '../src/features/knowledge/knowledge-store.ts';
import { MIN_SYNC_APP_VERSION, runSyncCycle } from '../src/features/sync/multi-writer-sync.ts';
import type { SyncContext } from '../src/features/sync/sync-context.ts';
import { listConflicts } from '../src/features/sync/sync-store.ts';
import { createVault, unlockVault } from '../src/features/vault/vault-manager.ts';
import { writeFixtureFile } from './test-environment.ts';

const PASS = 'Bridge-Sync-Test-Pass-2026';

function makeSyncDevice(baseDir: string, name: string, syncRoot: string, vaultSource: string): SyncContext {
  const rootDir = path.join(baseDir, name);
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
  // هوية الجهاز (يقرؤها «آخر ظهور»)
  writeFixtureFile(path.join(dataDir, 'device.json'), JSON.stringify({ deviceId: `id-${name}`, deviceName: name, platform: 'test' }));
  fs.mkdirSync(ctx.obsidianDir, { recursive: true });
  return ctx;
}

const msg = (over: Partial<MessageRecord>): MessageRecord => ({
  id: 'M-0123456789abcdef',
  threadId: 'T-0123456789ab',
  seq: 1,
  type: 'plan',
  from: 'claude-laptop',
  to: ['antigravity'],
  replyTo: null,
  body: 'نص',
  originalBody: null,
  bodyHash: null,
  refs: { files: [], commits: [], decisions: [] } as unknown as MessageRecord['refs'],
  charterVersion: 1,
  status: 'pending',
  endorsement: null,
  commanderNote: '',
  decidedAt: null,
  readBy: {},
  answeredBy: {},
  createdAt: '2026-12-07T10:00:00.000Z',
  ...over,
});

/**
 * Hint بالعربي: دالة تشغيل اختبارات مزامنة الجسر وإرجاع نتائج الفحص.
 */
export async function runBridgeSyncTests(): Promise<string[]> {
  const passedChecks: string[] = [];

  // 1. الدمج التلقائي (وحدة)
  const approved = msg({ status: 'approved', body: 'نص معتمد', bodyHash: 'h1', decidedAt: '2026-12-07T10:05:00.000Z', readBy: { antigravity: '2026-12-07T10:06:00.000Z' } });
  const stillPending = msg({ readBy: { 'claude-mac': '2026-12-07T10:07:00.000Z' } });
  const m1 = mergeMessages(approved, stillPending);
  assert.deepEqual(m1, mergeMessages(stillPending, approved), 'الدمج متماثل: الجهازان يصلان إلى النتيجة نفسها');
  assert.equal(m1.status, 'approved', 'الحالة لا تتراجع');
  assert.equal(m1.body, 'نص معتمد');
  assert.deepEqual(Object.keys(m1.readBy), ['antigravity', 'claude-mac'], 'القراءات تُجمع');
  const early = mergeMessages(msg({ readBy: { x: '2026-12-07T10:01:00.000Z' } }), msg({ readBy: { x: '2026-12-07T10:09:00.000Z' } }));
  assert.equal(early.readBy.x, '2026-12-07T10:01:00.000Z', 'الأقدم لكل وكيل');
  const ret = msg({ status: 'returned', commanderNote: 'أعد', decidedAt: '2026-12-07T10:02:00.000Z' });
  const appr = msg({ status: 'approved', bodyHash: 'h', decidedAt: '2026-12-07T10:03:00.000Z' });
  assert.equal(mergeMessages(appr, ret).status, 'returned', 'أول قرار للقائد يبقى');
  assert.deepEqual(mergeMessages(appr, ret), mergeMessages(ret, appr));
  const endorsed = msg({ status: 'pending', endorsement: { by: 'antigravity', verdict: 'approve', note: '', suggestedBody: null, at: '2026-12-07T10:04:00.000Z' } as MessageRecord['endorsement'] });
  assert.ok(mergeMessages(msg({}), endorsed).endorsement, 'التوصية من أيٍّ يحملها');
  const agent = (over: Partial<AgentRecord>): AgentRecord => ({ id: 'claude-mac', nameAr: 'Claude', harness: 'claude-code', model: '', device: '', capability: 'write', expectedClient: 'claude-code', enabled: true, lastSeen: null, createdAt: '2026-12-07T09:00:00.000Z', updatedAt: '2026-12-07T09:00:00.000Z', ...over });
  const seenMac = { client: 'claude-code', version: '1', at: '2026-12-07T11:00:00.000Z', accepted: true, device: 'Mac' };
  const ag = mergeAgents(agent({ nameAr: 'اسم جديد', updatedAt: '2026-12-07T09:30:00.000Z' }), agent({ lastSeen: seenMac }));
  assert.deepEqual([ag.nameAr, ag.lastSeen?.device], ['اسم جديد', 'Mac'], 'الحقول من الأحدث تعديلاً، وآخر ظهور الأحدث وقتاً من أي جانب');
  const ch = { id: 'C-0123456789ab-v2', threadId: 'T-0123456789ab', version: 2, body: 'أ', sourceMessageId: null, createdAt: '2026-12-07T10:00:00.000Z' };
  assert.equal(mergeBridgeValues('charter', ch, { ...ch, body: 'ب' }), null, 'ضوابط مختلفة بالرقم نفسه = تعارض حقيقي');
  assert.deepEqual(mergeBridgeValues('charter', ch, { ...ch }), ch);
  passedChecks.push('اختبار الدمج التلقائي (متماثل، والقراءات تُجمع بالأقدم، والحالة لا تتراجع والنص المجمّد يبقى، وأول قرار للقائد يبقى، والتوصية لا تضيع، والوكيل من الأحدث تعديلاً و«آخر ظهور» الأحدث، والضوابط المختلفة تعارض حقيقي) بنجاح.');

  // 2. ثلاثة أجهزة
  assert.ok(MIN_SYNC_APP_VERSION >= '4.11.0', 'الحد الأدنى 4.11.0 على الأقل: نوع bridge: يرفضه كود 4.10.x');
  const base = path.join(loadSystemConfig().paths.rootDir, 'bridge-sync-sim');
  fs.rmSync(base, { recursive: true, force: true });
  try {
    const syncRoot = path.join(base, 'Drive', 'Second-Brain-Sync');
    fs.mkdirSync(syncRoot, { recursive: true });
    const seed = path.join(base, 'seed', 'vault.aes256.json');
    fs.mkdirSync(path.dirname(seed), { recursive: true });
    createVault(PASS, seed);
    const A = makeSyncDevice(base, 'Asus', syncRoot, seed);
    const B = makeSyncDevice(base, 'Mac', syncRoot, seed);
    const vA = unlockVault(PASS, A.vaultFile);
    const vB = unlockVault(PASS, B.vaultFile);
    const bk = deriveBridgeKey(deriveKnowledgeKey(vA.dataKey));
    const dir = (c: SyncContext) => path.join(c.dataDir, 'agent-bridge');
    let clock = Date.parse('2026-12-07T12:00:00.000Z');
    const at = () => new Date((clock += 1000));
    const cycle = (c: SyncContext, v: typeof vA) => runSyncCycle(c, v, { now: (clock += 1000) });
    cycle(A, vA);
    cycle(B, vB);

    // كل جهاز سجّل وكيليه وخيطه قبل المزامنة (كما حدث فعلاً على Windows والماك)
    const reg = (c: SyncContext, id: string, harness: string) => saveAgent(bk, { id, nameAr: id, harness, capability: 'write', expectedClient: harness === 'antigravity' ? 'antigravity-client' : 'claude-code' }, dir(c), at());
    reg(A, 'claude-laptop', 'claude-code');
    reg(A, 'antigravity', 'antigravity');
    reg(B, 'claude-mac', 'claude-code');
    reg(B, 'antigravity-mac', 'antigravity');
    const tA = createThread(bk, { projectId: 'p1', title: 'خيط Windows', lead: 'claude-laptop', supervisor: null, executors: ['antigravity'], mode: 'A', charter: 'ضوابط Windows' }, dir(A), at());
    const tB = createThread(bk, { projectId: 'p1', title: 'خيط الماك', lead: 'claude-mac', supervisor: null, executors: ['antigravity-mac'], mode: 'A', charter: 'ضوابط الماك' }, dir(B), at());
    cycle(A, vA);
    cycle(B, vB);
    cycle(A, vA);
    for (const c of [A, B]) {
      const d = readBridge(bk, dir(c));
      assert.deepEqual([...d.agents.keys()].sort(), ['antigravity', 'antigravity-mac', 'claude-laptop', 'claude-mac'], `الوكلاء الأربعة على ${c.device.deviceName}`);
      assert.ok(d.threads.has(tA.id) && d.threads.has(tB.id), 'والخيطان');
      assert.equal(d.charters.size, 2, 'وضوابطهما');
    }
    assert.equal(listConflicts(A, vA.dataKey).length + listConflicts(B, vB.dataKey).length, 0, 'الدمج الأول بلا تعارض');
    passedChecks.push('اختبار اجتماع الجسرين (وكيلا Windows ووكيلا الماك وخيط كل جهاز وضوابطه على الجهازين، بلا تعارض) بنجاح.');

    // 3. القراءة المتزامنة وآخر ظهور باسم الجهاز
    const sent = submitMessage(bk, 'claude-laptop', { threadId: tA.id, type: 'plan', body: 'الخطة: اقرأ وراجع', to: ['antigravity'] }, dir(A), at());
    approveMessage(bk, sent.id, {}, dir(A), at());
    cycle(A, vA);
    cycle(B, vB);
    // الجولة نفسها تُقرأ على الجهازين في الوقت نفسه (وكيل على كل جهاز)، وكل استدعاء يحدّث «آخر ظهور»
    resolveMcpAgent(bk, 'antigravity', { name: 'antigravity-client', version: '2' }, dir(A), at());
    agentInbox(bk, 'antigravity', null, dir(A), at());
    resolveMcpAgent(bk, 'claude-mac', { name: 'claude-code', version: '3' }, dir(B), at());
    const onMac = readBridge(bk, dir(B)).messages.get(sent.id)!;
    const { writeBridgeRecord } = await import('../src/features/agent-bridge/bridge-store.ts');
    writeBridgeRecord(bk, 'message', { ...onMac, readBy: { ...onMac.readBy, 'claude-mac': at().toISOString() } }, dir(B));
    const r1 = cycle(A, vA);
    const r2 = cycle(B, vB);
    const r3 = cycle(A, vA);
    const r4 = cycle(B, vB);
    assert.equal(r1.conflicts + r2.conflicts + r3.conflicts + r4.conflicts, 0, 'القراءة المتزامنة بلا تعارض');
    for (const c of [A, B]) {
      const m = readBridge(bk, dir(c)).messages.get(sent.id)!;
      assert.equal(m.status, 'approved');
      assert.deepEqual(Object.keys(m.readBy).sort(), ['antigravity', 'claude-mac'], `القراءتان على ${c.device.deviceName}`);
    }
    assert.equal(readBridge(bk, dir(A)).agents.get('claude-mac')!.lastSeen!.device, 'Mac', '«آخر ظهور» يحمل اسم الجهاز ويصل إلى الآخر');
    assert.equal(readBridge(bk, dir(B)).agents.get('antigravity')!.lastSeen!.device, 'Asus');
    passedChecks.push('اختبار القراءة المتزامنة (الجولة تُقرأ على الجهازين معاً، فتُجمع القراءتان بلا تعارض وتبقى معتمدة) و«آخر ظهور» باسم الجهاز يصل إلى الآخر بنجاح.');

    // 4. قراران مختلفان على جهازين: الأول يبقى بلا تعارض. وضوابط مختلفة بالرقم نفسه: تعارض حقيقي للقائد
    const p2 = submitMessage(bk, 'claude-laptop', { threadId: tA.id, type: 'plan', body: 'خطة ثانية', to: ['antigravity'] }, dir(A), at());
    cycle(A, vA);
    cycle(B, vB);
    returnMessage(bk, p2.id, 'أعدها', dir(B), at());
    approveMessage(bk, p2.id, {}, dir(A), at());
    cycle(A, vA);
    cycle(B, vB);
    cycle(A, vA);
    cycle(B, vB);
    assert.equal(readBridge(bk, dir(A)).messages.get(p2.id)!.status, 'returned', 'أول قرار (الإرجاع على الماك) يبقى');
    assert.equal(readBridge(bk, dir(B)).messages.get(p2.id)!.status, 'returned');
    assert.equal(listConflicts(A, vA.dataKey).length + listConflicts(B, vB.dataKey).length, 0);
    writeCharterByCommander(bk, tA.id, 'ضوابط جديدة من Windows', dir(A), at());
    writeCharterByCommander(bk, tA.id, 'ضوابط جديدة من الماك', dir(B), at());
    cycle(A, vA);
    cycle(B, vB);
    cycle(A, vA);
    const charterConflicts = [...listConflicts(A, vA.dataKey), ...listConflicts(B, vB.dataKey)].filter((x) => x.key === `bridge:charter/${tA.id.replace(/^T-/, 'C-')}-v2`);
    assert.ok(charterConflicts.length >= 1, 'إصداران مختلفان للضوابط برقم واحد = تعارض ينتظر القائد');
    assert.equal(listConflicts(A, vA.dataKey).length + listConflicts(B, vB.dataKey).length, charterConflicts.length, 'والتعارض الوحيد هو الضوابط');
    passedChecks.push('اختبار القرارين المختلفين (إرجاع على جهاز واعتماد على آخر: الأول يبقى على الجهازين بلا تعارض) والضوابط المختلفة بالرقم نفسه (تعارض حقيقي ينتظر القائد) بنجاح.');

    // 5. المكتبي يلتحق لاحقاً، ووكيل Ollama يُسجَّل على اللابتوب لكن ملفه يُكتب على المكتبي بمساراته
    saveAgent(bk, { id: 'ollama-desktop', nameAr: 'Qwen على المكتبي', harness: 'claude-code-ollama', model: 'qwen2.5-coder:32b', capability: 'read', expectedClient: 'claude-code' }, dir(A), at());
    cycle(A, vA);
    const C = makeSyncDevice(base, 'Desktop', syncRoot, seed);
    const vC = unlockVault(PASS, C.vaultFile);
    cycle(C, vC);
    cycle(C, vC);
    const dC = readBridge(bk, dir(C));
    assert.deepEqual([...dC.agents.keys()].sort(), ['antigravity', 'antigravity-mac', 'claude-laptop', 'claude-mac', 'ollama-desktop'], 'المكتبي يرى كل الوكلاء');
    assert.ok(dC.threads.has(tA.id) && dC.threads.has(tB.id), 'وكل الخيوط');
    assert.deepEqual(Object.keys(dC.messages.get(sent.id)!.readBy).sort(), ['antigravity', 'claude-mac'], 'والجولات بقراءاتها');
    const launch = path.join(C.dataDir, 'agent-launch', 'ollama-desktop.mcp.json');
    assert.ok(fs.existsSync(launch), 'ملف تشغيل وكيل Ollama كُتب على المكتبي');
    const args = JSON.parse(fs.readFileSync(launch, 'utf8')).mcpServers['second-brain'].args as string[];
    assert.equal(args[1], '--agent=ollama-desktop');
    assert.ok(!fs.existsSync(path.join(C.dataDir, 'agent-launch', 'claude-laptop.mcp.json')), 'لا ملف لغير وكلاء Ollama');
    passedChecks.push('اختبار التحاق جهاز ثالث (المكتبي يرى الوكلاء الخمسة والخيوط والجولات بقراءاتها، وملف تشغيل وكيل Ollama المسجّل على اللابتوب يُكتب على المكتبي، ولا ملف لغيره) بنجاح.');
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
  return passedChecks;
}
