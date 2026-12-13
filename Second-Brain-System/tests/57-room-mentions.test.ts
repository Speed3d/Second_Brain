/**
 * ============================================================================
 * الملف: tests/57-room-mentions.test.ts
 * القسم: Tests (الاختبارات الدائمة الموثقة — القانون الثامن)
 * Hint بالعربي: اختبارات الذكر بـ @ في غرفة المشروع (الإصدار 5.4.1، طلب القائد 2026-12-13):
 *               - تحليل الذكر: ‎@معرّف لوكيل مسجّل (بلا حساسية للحالة)، و «@الكل» و «@all»، وتجاهل البريد وغير المسجّل والمكرر.
 *               - الرسائل تحمل من ذُكر، وللوكيل mentionsYou (ما ذكره هو أو الكل، لا رسالته هو).
 *               - قائمة @: الوكلاء المفعّلون وحدهم بأسمائهم وآخر جهاز.
 *               - أداة MCP تعدّ ما يذكر الوكيل، والواجهة: القائمة، ومستمع الالتقاط قبل Enter، والتمييز بلا HTML.
 * ============================================================================
 */

import * as assert from 'node:assert/strict';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { getSystemRootDir, loadSystemConfig } from '../src/core/config-manager.ts';
import { saveAgent } from '../src/features/agent-bridge/bridge-service.ts';
import { deriveBridgeKey, readBridge, resolveBridgeDir } from '../src/features/agent-bridge/bridge-store.ts';
import { setKnowledgeDeviceKeyEnabled } from '../src/features/knowledge/knowledge-access.ts';
import { deriveKnowledgeKey } from '../src/features/knowledge/knowledge-store.ts';
import { listRoomPosts, mentionableAgents, mentionsOf, postToRoom } from '../src/features/project-room/room-service.ts';
import { handleMcpJsonRpcRequest, resetMcpClientForTests, setMcpAgentIdForTests } from '../src/tools/mcp-memory-server.ts';
import { ensureTestVault } from './test-environment.ts';

/**
 * Hint بالعربي: دالة تشغيل اختبارات الذكر في الغرفة. المخرجات: قائمة الفحوص الناجحة.
 */
export async function runRoomMentionsTests(): Promise<string[]> {
  const passedChecks: string[] = [];

  // ===================== 1. التحليل =====================
  const ids = ['claude-mac', 'claude-laptop', 'antigravity'];
  assert.deepEqual(mentionsOf('@claude-mac أكمل', ids), ['claude-mac']);
  assert.deepEqual(mentionsOf('مرحبا @Claude-Laptop.', ids), ['claude-laptop'], 'بلا حساسية للحالة، والنقطة بعده');
  assert.deepEqual(mentionsOf('@الكل انتبهوا، و @all', ids), ['all'], '«@الكل» و «@all» واحد');
  assert.deepEqual(mentionsOf('email a@claude-mac.com', ids), [], 'البريد ليس ذكراً');
  assert.deepEqual(mentionsOf('@claude-asus مرحبا', ids), [], 'غير المسجّل يُتجاهل');
  assert.deepEqual(mentionsOf('(@antigravity) و @claude-mac، ثم @claude-mac', ids), ['antigravity', 'claude-mac'], 'الأقواس والفاصلة العربية، بلا تكرار');
  passedChecks.push('اختبار تحليل الذكر (المعرّف المسجّل بلا حساسية للحالة، و«@الكل» و«@all»، وتجاهل البريد وغير المسجّل والمكرر، والأقواس والفواصل العربية) بنجاح.');

  // ===================== 2. الرسائل وقائمة @ =====================
  const bk = deriveBridgeKey(crypto.randomBytes(32));
  const dir = path.join(loadSystemConfig().paths.rootDir, 'room-mentions-sim');
  fs.rmSync(dir, { recursive: true, force: true });
  try {
    saveAgent(bk, { id: 'claude-mac', nameAr: 'Claude على الماك', harness: 'claude-code', capability: 'write', expectedClient: 'claude-code', device: 'MacBook' }, dir);
    saveAgent(bk, { id: 'claude-laptop', nameAr: 'Claude على اللابتوب', harness: 'claude-code', capability: 'write', expectedClient: 'claude-code' }, dir);
    saveAgent(bk, { id: 'old-agent', nameAr: 'معطّل', harness: 'other', capability: 'read', enabled: false }, dir);
    postToRoom(bk, { projectId: 'p', from: 'commander', body: '@claude-mac أكمل رسالة الخطأ', device: 'Asus' }, dir);
    postToRoom(bk, { projectId: 'p', from: 'claude-mac', body: '@claude-laptop تم، راجعها', device: 'MacBook' }, dir);
    postToRoom(bk, { projectId: 'p', from: 'commander', body: '@الكل اجتماع', device: 'Asus' }, dir);
    postToRoom(bk, { projectId: 'p', from: 'claude-mac', body: '@الكل أنا جاهز', device: 'MacBook' }, dir);
    const data = readBridge(bk, dir);
    const posts = listRoomPosts(data, 'p');
    assert.deepEqual(posts.map((p) => p.mentions), [['claude-mac'], ['claude-laptop'], ['all'], ['all']], 'كل رسالة تحمل من ذُكر');
    assert.ok(posts.every((p) => p.mentionsYou === undefined), 'بلا وكيل: لا mentionsYou');
    const forMac = listRoomPosts(data, 'p', { forAgent: 'claude-mac' }).map((p) => p.mentionsYou);
    assert.deepEqual(forMac, [true, false, true, false], 'للماك: ما ذكره والكل، لا رسالته هو');
    assert.deepEqual(listRoomPosts(data, 'p', { forAgent: 'claude-laptop' }).map((p) => p.mentionsYou), [false, true, true, true]);
    const menu = mentionableAgents(data);
    assert.deepEqual(menu.map((a) => a.id), ['claude-laptop', 'claude-mac'], 'قائمة @: المفعّلون وحدهم');
    assert.equal(menu.find((a) => a.id === 'claude-mac')?.device, 'MacBook', 'وجهاز الوكيل');
    passedChecks.push('اختبار الرسائل وقائمة @ (كل رسالة بمن ذُكر، و mentionsYou للوكيل بما ذكره أو الكل لا رسالته هو، والقائمة بالمفعّلين وحدهم وأجهزتهم) بنجاح.');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }

  // ===================== 3. أداة MCP =====================
  const { vault } = ensureTestVault();
  const kk = deriveKnowledgeKey(vault.dataKey);
  const rbk = deriveBridgeKey(kk);
  const realDir = resolveBridgeDir();
  const projectId = loadSystemConfig().watchedProjects[0].id;
  try {
    setKnowledgeDeviceKeyEnabled(true, kk);
    saveAgent(rbk, { id: 'claude-mac', nameAr: 'Claude على الماك', harness: 'claude-code', capability: 'write', expectedClient: 'claude-code' }, realDir);
    postToRoom(rbk, { projectId, from: 'commander', body: '@claude-mac ابدأ', device: 'Asus' }, realDir);
    setMcpAgentIdForTests('claude-mac');
    handleMcpJsonRpcRequest({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', clientInfo: { name: 'claude-code', version: '1' } } });
    const r = handleMcpJsonRpcRequest({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'second_brain_room_read', arguments: { projectId } } }) as { result: { content: Array<{ text: string }> } };
    const out = JSON.parse(r.result.content[0].text) as { mentionsYou: number; posts: Array<{ mentionsYou?: boolean }>; noteAr: string };
    assert.equal(out.mentionsYou, 1, 'الأداة تعدّ ما يذكر الوكيل');
    assert.equal(out.posts.filter((p) => p.mentionsYou).length, 1);
    assert.match(out.noteAr, /موجّهة إليك بالاسم/);
    passedChecks.push('اختبار أداة MCP (عدد ما يذكر الوكيل في رأس الرد، والرسالة موسومة، والملاحظة تشرح) بنجاح.');
  } finally {
    setMcpAgentIdForTests(null);
    resetMcpClientForTests();
    fs.rmSync(realDir, { recursive: true, force: true });
  }

  // ===================== 4. الواجهة =====================
  const pub = path.join(getSystemRootDir(), 'src', 'features', 'dashboard-app', 'public');
  const html = fs.readFileSync(path.join(pub, 'index.html'), 'utf-8');
  assert.match(html, /<ul class="mention-menu" id="mentionMenu" role="listbox"[^>]*hidden><\/ul>/, 'قائمة @ مخفية افتراضياً');
  assert.match(html, /id="chatInput"[^>]*aria-controls="mentionMenu"[^>]*aria-autocomplete="list"/, 'وخانة المحادثة مرتبطة بها لقارئ الشاشة');
  const app = fs.readFileSync(path.join(pub, 'app.js'), 'utf-8');
  assert.match(app, /\.form\.addEventListener\('keydown', onMentionKeydown, true\)/, 'الالتقاط قبل مستمع Enter فلا يُرسل الاختيار الرسالة');
  assert.match(app, /function appendWithMentions[\s\S]{0,900}el\('span', \{ className: 'mention', text: m\[0\] \}\)/, 'التمييز نصاً بلا HTML');
  const routes = fs.readFileSync(path.join(getSystemRootDir(), 'src', 'features', 'dashboard-app', 'routes', 'room-routes.ts'), 'utf-8');
  assert.match(routes, /agents: mentionableAgents\(data\)/, 'الغرفة ترسل قائمة @');
  passedChecks.push('اختبار الواجهة (قائمة @ مخفية ومرتبطة بالخانة لقارئ الشاشة، والالتقاط قبل Enter، والتمييز نصاً بلا HTML، والغرفة ترسل الوكلاء) بنجاح.');
  return passedChecks;
}
