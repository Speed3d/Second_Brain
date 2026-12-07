/**
 * ============================================================================
 * الملف: tests/50-ollama-agent-launch.test.ts
 * القسم: Tests (الاختبارات الدائمة الموثقة — القانون الثامن)
 * Hint بالعربي: اختبارات وكيل Ollama المحلي في الجسر (الإصدار 4.10.0): ملف MCP المستقل بمعرّف الوكيل وحده،
 *               وسطر التشغيل بـ --strict-mcp-config، والنموذج غير الصالح لا يدخل السطر، وغير وكلاء Ollama بلا ملف،
 *               والحفظ عبر الخادم يكتب الملف في البيئة المعزولة وبطاقة الوكيل تحمل السطر.
 *               لا يشغّل Ollama ولا Claude Code الحقيقيين.
 * ============================================================================
 */

import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { AddressInfo } from 'node:net';
import {
  buildOllamaLaunchCommand,
  buildOllamaMcpConfig,
  defaultLaunchDir,
  ollamaLaunchInfo,
  writeOllamaLaunchConfig,
} from '../src/features/agent-bridge/ollama-launch.ts';
import { resolveBridgeDir } from '../src/features/agent-bridge/bridge-store.ts';
import { getSystemRootDir } from '../src/core/config-manager.ts';
import { startSecondBrainDesktopServer } from '../src/features/dashboard-app/desktop-server.ts';
import { resetSessionStateForTests } from '../src/features/dashboard-app/session-manager.ts';
import { postJson, rawRequest } from './06-security.test.ts';
import { ensureTestVault } from './test-environment.ts';

/**
 * Hint بالعربي: دالة تشغيل اختبارات وكيل Ollama وإرجاع نتائج الفحص.
 */
export async function runOllamaAgentLaunchTests(): Promise<string[]> {
  const passedChecks: string[] = [];
  // حارس: المجلد الذي يُكتب ويُحذف هنا يجب أن يكون في البيئة المعزولة المؤقتة، لا في data الحقيقي
  const isolated = (p: string): boolean => path.resolve(p).toLowerCase().startsWith(path.resolve(os.tmpdir()).toLowerCase());
  assert.ok(isolated(defaultLaunchDir()) && isolated(resolveBridgeDir()), 'الاختبار يعمل في البيئة المعزولة وحدها');
  assert.ok(!path.resolve(defaultLaunchDir()).startsWith(path.resolve(getSystemRootDir())), 'لا يمسّ data الحقيقي');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-ollama-launch-'));
  try {
    // 1. ملف MCP المستقل وسطر التشغيل
    const cfg = JSON.parse(buildOllamaMcpConfig('ollama-laptop', 'D:/sb/src/tools/mcp-memory-server.ts'));
    assert.deepEqual(Object.keys(cfg.mcpServers), ['second-brain'], 'خادم واحد فقط: لا شيء من ~/.claude.json');
    assert.deepEqual(cfg.mcpServers['second-brain'], { command: 'node', args: ['D:/sb/src/tools/mcp-memory-server.ts', '--agent=ollama-laptop'] });
    assert.throws(() => buildOllamaMcpConfig('Bad Id'), /غير صالح/);
    assert.throws(() => buildOllamaMcpConfig('x" --agent=claude-laptop'), /غير صالح/, 'لا حقن معرّف آخر');
    const cmd = buildOllamaLaunchCommand('C:\\data\\agent-launch\\ollama-laptop.mcp.json', 'qwen3:4b');
    assert.equal(cmd, 'ollama launch claude -m qwen3:4b -- --strict-mcp-config --mcp-config "C:/data/agent-launch/ollama-laptop.mcp.json"');
    assert.ok(cmd.indexOf(' -- ') < cmd.indexOf('--strict-mcp-config'), 'خيارات Claude Code بعد -- لا خيارات Ollama');
    assert.equal(buildOllamaLaunchCommand('/d/x.mcp.json', ''), 'ollama launch claude -- --strict-mcp-config --mcp-config "/d/x.mcp.json"', 'بلا نموذج يسأل Ollama');
    for (const bad of ['qwen3:4b; whoami', 'qwen3:4b && del x', '$(whoami)', 'a b', '-m x']) {
      assert.ok(!buildOllamaLaunchCommand('/d/x.mcp.json', bad).includes(bad), `النموذج غير الصالح لا يدخل السطر: ${bad}`);
    }
    assert.ok(buildOllamaLaunchCommand('/d/x.mcp.json', 'library/qwen2.5-coder:7b').includes('-m library/qwen2.5-coder:7b'));
    passedChecks.push('اختبار ملف MCP المستقل (second-brain وحده بمعرّف الوكيل، ورفض المعرّف غير الصالح والمحقون) وسطر التشغيل (-- ثم --strict-mcp-config، والنموذج غير الصالح لا يدخل السطر، وبلا نموذج يسأل Ollama) بنجاح.');

    // 2. الكتابة لوكلاء Ollama وحدهم
    const info = writeOllamaLaunchConfig({ id: 'ollama-laptop', harness: 'claude-code-ollama', model: 'qwen3:4b' }, tmp);
    assert.ok(info && fs.existsSync(info.configPath));
    assert.equal(path.basename(info.configPath), 'ollama-laptop.mcp.json');
    assert.match(fs.readFileSync(info.configPath, 'utf8'), /--agent=ollama-laptop/);
    assert.deepEqual(ollamaLaunchInfo({ id: 'ollama-laptop', harness: 'claude-code-ollama', model: 'qwen3:4b' }, tmp), info);
    writeOllamaLaunchConfig({ id: 'ollama-laptop', harness: 'claude-code-ollama', model: 'qwen3:8b' }, tmp);
    assert.match(fs.readFileSync(info.configPath, 'utf8'), /--agent=ollama-laptop/, 'إعادة الكتابة عند كل حفظ');
    for (const harness of ['claude-code', 'antigravity', 'other'] as const) {
      assert.equal(writeOllamaLaunchConfig({ id: 'x-' + harness, harness, model: '' }, tmp), null);
      assert.equal(ollamaLaunchInfo({ id: 'x-' + harness, harness, model: '' }, tmp), null);
    }
    assert.deepEqual(fs.readdirSync(tmp), ['ollama-laptop.mcp.json'], 'لا ملف لغير وكلاء Ollama');
    assert.ok(defaultLaunchDir().endsWith(path.join('data', 'agent-launch')), 'داخل data (خارج Git)');
    passedChecks.push('اختبار الكتابة (ملف لكل وكيل Ollama باسم معرّفه يُعاد عند كل حفظ، ولا ملف ولا سطر لوكلاء Claude Code و Antigravity وغيرهم، والمجلد داخل data) بنجاح.');

    // 3. عبر الخادم في البيئة المعزولة
    const launchDir = defaultLaunchDir();
    const server = await startSecondBrainDesktopServer(0);
    const port = (server.address() as AddressInfo).port;
    try {
      const cookie = String((await postJson(port, '/api/vault/unlock', { key: ensureTestVault().masterPassword })).headers['set-cookie'] ?? '').split(';')[0];
      const sv = await postJson(port, '/api/bridge/agents/save', { id: 'ollama-test', nameAr: 'Qwen على اللابتوب', harness: 'claude-code-ollama', model: 'qwen3:4b', capability: 'read', device: 'Asus', expectedClient: 'claude-code' }, cookie);
      assert.equal(sv.status, 200, sv.body);
      const saved = JSON.parse(sv.body);
      assert.match(saved.messageAr, /ملف MCP المستقل/);
      assert.equal(saved.agent.ollamaLaunch.command, buildOllamaLaunchCommand(path.join(launchDir, 'ollama-test.mcp.json'), 'qwen3:4b'));
      const written = JSON.parse(fs.readFileSync(path.join(launchDir, 'ollama-test.mcp.json'), 'utf8'));
      assert.deepEqual(written.mcpServers['second-brain'].args.slice(-1), ['--agent=ollama-test']);
      const cl = JSON.parse((await postJson(port, '/api/bridge/agents/save', { id: 'claude-test', nameAr: 'Claude', harness: 'claude-code', capability: 'write' }, cookie)).body);
      assert.equal(cl.agent.ollamaLaunch, null);
      assert.equal(fs.existsSync(path.join(launchDir, 'claude-test.mcp.json')), false);
      const state = JSON.parse((await rawRequest(port, { path: '/api/bridge/state', headers: { Cookie: cookie } })).body);
      assert.ok(state.agents.find((a: { id: string }) => a.id === 'ollama-test').ollamaLaunch.command.includes('--strict-mcp-config'), 'البطاقة تحمل السطر');
      assert.equal((await postJson(port, '/api/bridge/agents/save', { id: 'ollama-x', nameAr: 'x', harness: 'claude-code-ollama', capability: 'read' })).status, 401, 'بلا جلسة');
      assert.equal(fs.existsSync(path.join(launchDir, 'ollama-x.mcp.json')), false);
    } finally {
      resetSessionStateForTests();
      await new Promise<void>((res) => server.close(() => res()));
    }
    passedChecks.push('اختبار المسار عبر الخادم (حفظ وكيل Ollama يكتب ملفه برسالة، وبطاقته في الحالة تحمل سطر التشغيل، وClaude Code بلا ملف ولا سطر، وبلا جلسة 401 ولا ملف) بنجاح.');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
    fs.rmSync(defaultLaunchDir(), { recursive: true, force: true });
    fs.rmSync(resolveBridgeDir(), { recursive: true, force: true });
  }
  return passedChecks;
}
