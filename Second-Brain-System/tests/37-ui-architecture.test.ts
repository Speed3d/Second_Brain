/**
 * ============================================================================
 * الملف: tests/37-ui-architecture.test.ts
 * القسم: Tests (الاختبارات الدائمة الموثقة — القانون الثامن)
 * Hint بالعربي: اختبارات «دستور الواجهة» (docs/18، الإصدار 4.3.0 وما بعده). فحوص ثابتة على index.html و app.js
 *               تمنع رجوع الفوضى: الإعدادات بأبوابها السبعة، وكل ضبط في بابه، ولكل شيء بيت واحد (لا نموذج
 *               ولا حقل مكرر)، ولا نموذج داخل نموذج، و«الربط» خارج الشريط الجانبي، والحفظ يجمع الأبواب كلها.
 * ============================================================================
 */

import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { AddressInfo } from 'node:net';
import { getSystemRootDir } from '../src/core/config-manager.ts';
import { startSecondBrainDesktopServer } from '../src/features/dashboard-app/desktop-server.ts';
import { resetSessionStateForTests } from '../src/features/dashboard-app/session-manager.ts';
import { postJson, rawRequest } from './06-security.test.ts';
import { ensureTestVault } from './test-environment.ts';

/** أبواب الإعدادات بترتيبها (docs/18 القسم 3.2) */
export const SETTINGS_GATES = ['general', 'ai', 'security', 'backup', 'connect', 'family', 'advanced'] as const;

/** أين يعيش كل ضبط (البيت الواحد): المعرّف أو النموذج ← الباب */
const HOMES: Array<[string, (typeof SETTINGS_GATES)[number]]> = [
  ['name="identity.appName"', 'general'],
  ['name="ai.defaultMode"', 'ai'],
  ['name="ai.apiKeysEnabled"', 'ai'],
  ['data-form="ai-key"', 'ai'],
  ['id="voiceCard"', 'ai'],
  ['connect-card" data-provider="claude-cli"', 'ai'],
  ['connect-card" data-provider="ollama"', 'ai'],
  ['name="security.autoLockMinutes"', 'security'],
  ['id="passkeysCard"', 'security'],
  ['id="twoFactorCard"', 'security'],
  ['id="passkeyProbeCard"', 'security'],
  ['data-form="change-password"', 'security'],
  ['data-form="rotate"', 'security'],
  ['name="security.backupRetention"', 'backup'],
  ['data-form="sync-settings"', 'backup'],
  ['name="connectors.claudeCode"', 'connect'],
  ['name="watcher.enabled"', 'connect'],
  ['id="mcpCard"', 'connect'],
  ['id="knowledgeDeviceKeyRow"', 'connect'],
  ['id="bridgeAgentsSettings"', 'connect'],
  ['id="familyVaultCard"', 'family'],
  ['id="pathsList"', 'advanced'],
  ['id="devPanel"', 'advanced'],
];

/** حدود باب في الصفحة: من بدايته إلى بداية الباب التالي (أو نهاية الإعدادات) */
function gateSpan(html: string, gate: string, settingsEnd: number): [number, number] {
  const start = html.indexOf(`class="settings-gate" data-gate="${gate}"`);
  assert.ok(start > 0, `باب ${gate} موجود`);
  const next = html.indexOf('class="settings-gate" data-gate="', start + 10);
  return [start, next > 0 && next < settingsEnd ? next : settingsEnd];
}

/** أقصى عمق لتداخل النماذج (يجب أن يكون 1: لا نموذج داخل نموذج) */
function maxFormDepth(html: string): number {
  let depth = 0;
  let max = 0;
  for (const m of html.matchAll(/<(\/?)form\b/g)) {
    depth += m[1] ? -1 : 1;
    max = Math.max(max, depth);
    assert.ok(depth >= 0, 'إغلاق نموذج بلا فتح');
  }
  assert.equal(depth, 0, 'كل نموذج مُغلق');
  return max;
}

/**
 * Hint بالعربي: دالة تشغيل اختبارات دستور الواجهة وإرجاع نتائج الفحص.
 */
export async function runUiArchitectureTests(): Promise<string[]> {
  const passedChecks: string[] = [];
  const publicDir = path.join(getSystemRootDir(), 'src', 'features', 'dashboard-app', 'public');
  const html = fs.readFileSync(path.join(publicDir, 'index.html'), 'utf-8');
  const appJs = fs.readFileSync(path.join(publicDir, 'app.js'), 'utf-8');
  const bridgeJs = fs.readFileSync(path.join(publicDir, 'agent-bridge-view.js'), 'utf-8');

  // ===================== 1. الأبواب والبيت الواحد =====================
  const settingsStart = html.indexOf('data-panel="settings"');
  const settingsEnd = html.indexOf('id="familyShell"');
  assert.ok(settingsStart > 0 && settingsEnd > settingsStart);
  const tabs = [...html.matchAll(/class="settings-tab" data-action="settings-gate" data-gate="([a-z]+)"/g)].map((m) => m[1]);
  assert.deepEqual(tabs, [...SETTINGS_GATES], 'فهرس الأبواب السبعة بترتيبها');
  for (const g of SETTINGS_GATES) gateSpan(html, g, settingsEnd);
  for (const [needle, gate] of HOMES) {
    const first = html.indexOf(needle);
    assert.ok(first > 0, `${needle} موجود`);
    assert.equal(html.indexOf(needle, first + 1), -1, `${needle} في بيت واحد (لا نسخة ثانية)`);
    const [a, b] = gateSpan(html, gate, settingsEnd);
    assert.ok(first > a && first < b, `${needle} في باب «${gate}»`);
  }
  // كل حقل إعدادات (name="قسم.حقل") يظهر مرة واحدة، وكلها داخل الإعدادات
  const fields = [...html.matchAll(/name="((?:identity|ai|connectors|watcher|security)\.[A-Za-z]+)"/g)];
  const names = fields.map((m) => m[1]);
  assert.equal(new Set(names).size, names.length, 'لا حقل إعدادات مكرر');
  assert.ok(fields.every((m) => (m.index ?? 0) > settingsStart && (m.index ?? 0) < settingsEnd), 'كل حقول الإعدادات داخل قسم الإعدادات');
  assert.equal(maxFormDepth(html), 1, 'لا نموذج داخل نموذج');
  passedChecks.push('اختبار أبواب الإعدادات (فهرس الأبواب السبعة بترتيبها، وكل ضبط في بابه وفي بيت واحد بلا نسخة، وكل حقول الإعدادات داخلها بلا تكرار، ولا نموذج داخل نموذج) بنجاح.');

  // ===================== 2. الشريط الجانبي والأقسام =====================
  const nav = html.slice(html.indexOf('<nav class="sidebar'), html.indexOf('</nav>', html.indexOf('<nav class="sidebar')));
  assert.ok(nav.length > 0, 'الشريط الجانبي موجود');
  assert.ok(!nav.includes('data-view="connect"'), '«الربط» خرج من الشريط الجانبي (محتواه في الإعدادات)');
  assert.ok(!html.includes('data-panel="connect"'), 'ولا قسم «الربط»');
  assert.ok(nav.includes('data-view="settings"'), 'الإعدادات في الشريط');
  for (const v of ['command', 'projects', 'vault', 'knowledge', 'bridge', 'emergency']) assert.ok(nav.includes(`data-view="${v}"`), `«${v}» في الشريط`);
  // أقسام الاستعمال بلا ضبط: الخزنة بلا Passkeys ومفاتيح API، والجسر بلا سجل الوكلاء
  const vault = html.slice(html.indexOf('data-panel="vault"'), html.indexOf('data-panel="memory"'));
  for (const n of ['passkeysCard', 'twoFactorCard', 'data-form="ai-key"']) assert.ok(!vault.includes(n), `الخزنة بلا ${n}`);
  assert.match(bridgeJs, /if \(h\.agentsRoot\) h\.agentsRoot\.replaceChildren\(\.\.\.agentsCard\)/, 'سجل وكلاء الجسر يُرسم في الإعدادات');
  assert.match(bridgeJs, /\]\.filter\(Boolean\)\)/, 'ولا «null» في اللوحة');
  passedChecks.push('اختبار الشريط الجانبي (خرج «الربط» وقسمه، وبقيت أقسام الاستعمال، والخزنة بلا إعدادات الدخول ومفاتيح API، وسجل وكلاء الجسر في الإعدادات بلا «null») بنجاح.');

  // ===================== 3. منطق الواجهة =====================
  assert.match(appJs, /function settingsFields\(\) \{\n {4}return \$\$\('\[data-form="settings"\] input, \[data-form="settings"\] select'\);/, 'الحقول من كل نماذج الإعدادات');
  assert.match(appJs, /function collectSettings\(form\) \{\n[^\n]*\n {4}settingsFields\(\)\.forEach/, 'والحفظ يجمعها كلها (فلا يضيع باب)');
  assert.match(appJs, /function requireSettingsAuth\(\) \{\n {4}\$\('#devPanel'\)\.hidden = true;\n {4}\$\('#settingsBody'\)\.hidden = true;/, 'طلب كلمة المرور يخفي الأبواب كلها');
  assert.match(appJs, /function lockSettings\(\) \{\n {4}\$\('#devPanel'\)\.hidden = true;\n {4}\$\('#settingsBody'\)\.hidden = true;/, 'وكذلك الخروج من الإعدادات');
  assert.match(appJs, /'settings-gate': \(b\) => showSettingsGate\(b\.dataset\.gate\)/);
  assert.match(appJs, /const SETTINGS_GATES = \['general', 'ai', 'security', 'backup', 'connect', 'family', 'advanced'\];/, 'الأبواب نفسها في app.js');
  passedChecks.push('اختبار منطق الأبواب (الحقول والحفظ من كل الأبواب، وكلمة المرور تخفيها كلها، والتنقل بين الأبواب بالأسماء نفسها) بنجاح.');

  // ===================== 4. الحفظ عبر HTTP بكل الأبواب =====================
  resetSessionStateForTests();
  const server = await startSecondBrainDesktopServer(0);
  const port = (server.address() as AddressInfo).port;
  try {
    const { masterPassword } = ensureTestVault();
    const cookie = String((await postJson(port, '/api/vault/unlock', { key: masterPassword })).headers['set-cookie'] ?? '').split(';')[0];
    assert.equal((await postJson(port, '/api/settings/auth', { password: masterPassword }, cookie)).status, 200);
    const current = JSON.parse((await rawRequest(port, { path: '/api/settings', headers: { Cookie: cookie } })).body) as Record<string, Record<string, unknown>>;
    // ما يرسله collectSettings: كل حقول الأبواب مجتمعة (identity و ai و connectors و watcher و security)
    const payload: Record<string, Record<string, unknown>> = { identity: {}, ai: {}, connectors: {}, watcher: {}, security: {} };
    for (const n of names) {
      const [sec, key] = n.split('.');
      payload[sec][key] = (current[sec] ?? {})[key];
    }
    payload.security.autoLockMinutes = 17;
    payload.identity.commanderName = 'القائد التجريبي';
    payload.ai.providerOrder = (current.ai ?? {}).providerOrder ?? null;
    const saved = await postJson(port, '/api/settings', payload, cookie);
    assert.equal(saved.status, 200, saved.body);
    const after = JSON.parse((await rawRequest(port, { path: '/api/settings', headers: { Cookie: cookie } })).body) as { security: { autoLockMinutes: number }; identity: { commanderName: string } };
    assert.equal(after.security.autoLockMinutes, 17, 'حقل باب «الأمان» يُحفظ');
    assert.equal(after.identity.commanderName, 'القائد التجريبي', 'وحقل باب «عام» معه في الحفظ نفسه');
    // إعادة الأصل
    payload.security.autoLockMinutes = (current.security ?? {}).autoLockMinutes;
    payload.identity.commanderName = (current.identity ?? {}).commanderName;
    assert.equal((await postJson(port, '/api/settings', payload, cookie)).status, 200);
  } finally {
    resetSessionStateForTests();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  passedChecks.push('اختبار حفظ الإعدادات عبر HTTP (كل حقول الأبواب في طلب واحد كما يرسلها collectSettings، وحقل من «الأمان» وحقل من «عام» يُحفظان معاً) بنجاح.');
  return passedChecks;
}
