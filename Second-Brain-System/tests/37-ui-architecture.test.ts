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
  ['connect-card" data-provider="antigravity-cli"', 'ai'],
  ['name="ai.antigravityCliModel"', 'ai'],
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
  ['id="automationRulesCard"', 'connect'],
  ['name="notifications.enabled"', 'connect'],
  ['id="reportsScheduleCard"', 'general'],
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
  const fields = [...html.matchAll(/name="((?:identity|ai|connectors|watcher|notifications|security)\.[A-Za-z]+)"/g)];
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
  for (const v of ['command', 'projects', 'vault', 'knowledge', 'emergency']) assert.ok(nav.includes(`data-view="${v}"`), `«${v}» في الشريط`);
  // 4.4.0: «✅ المهام» ثالثاً في الشريط (docs/18 القسم 3.1)
  const order = [...nav.matchAll(/data-view="([a-z]+)"/g)].map((m) => m[1]);
  // 5.0.0: «🖥️ الأجهزة»، و 5.4.0: «🌉 الجسر» خرج من الشريط (غرفة المشروع في «القيادة»، docs/21)
  assert.deepEqual(order, ['command', 'projects', 'tasks', 'vault', 'knowledge', 'devices', 'emergency', 'settings'], 'الشريط الجانبي بالترتيب: 8 أقسام (الجسر صار غرفة المشروع في القيادة)');
  // أقسام الاستعمال بلا ضبط: الخزنة بلا Passkeys ومفاتيح API، والجسر بلا سجل الوكلاء
  const vault = html.slice(html.indexOf('data-panel="vault"'), html.indexOf('data-panel="knowledge"'));
  assert.ok(vault.length > 100, 'قسم الخزنة يسبق المعرفة');
  for (const n of ['passkeysCard', 'twoFactorCard', 'data-form="ai-key"']) assert.ok(!vault.includes(n), `الخزنة بلا ${n}`);
  assert.match(bridgeJs, /if \(h\.agentsRoot\) h\.agentsRoot\.replaceChildren\(\.\.\.agentsCard\)/, 'سجل وكلاء الجسر يُرسم في الإعدادات');
  assert.match(bridgeJs, /\]\.filter\(Boolean\)\)/, 'ولا «null» في اللوحة');
  // 4.3.1: «المزامنة» خرجت من الشريط، وصفحتها تبقى للتفاصيل، وحالتها في زر الشريط العلوي
  assert.ok(!nav.includes('data-view="sync"'), '«المزامنة» خرجت من الشريط الجانبي');
  assert.ok(html.includes('data-panel="sync"'), 'وصفحة تفاصيلها باقية (تُفتح من النافذة ومن «بانتظار قرارك»)');
  const topbar = html.slice(html.indexOf('<header class="topbar">'), html.indexOf('</header>'));
  assert.match(topbar, /<div class="sync-pop-wrap" data-commander-only>/, 'زر المزامنة في الشريط العلوي، للقائد');
  assert.match(topbar, /id="syncBtn" data-action="sync-popover" aria-haspopup="dialog" aria-expanded="false"/);
  assert.match(topbar, /id="syncPopover" role="dialog"[^>]*hidden/, 'والنافذة مخفية حتى يُضغط');
  const command = html.slice(html.indexOf('data-panel="command"'), html.indexOf('data-panel="projects"'));
  assert.match(command, /data-commander-only data-shown-when="0" id="decisionsCard" hidden/, '«بانتظار قرارك» في القيادة، للقائد، بشرط ظهور «0» (ISS-033)');
  // 4.3.2: «الذاكرة» دُمجت في «المعرفة» بأربعة تبويبات وبحث واحد
  assert.ok(!nav.includes('data-view="memory"') && !html.includes('data-panel="memory"'), '«الذاكرة» لم تعد قسماً مستقلاً');
  const knowledge = html.slice(html.indexOf('data-panel="knowledge"'), html.indexOf('data-panel="bridge"'));
  const ktabs = [...knowledge.matchAll(/data-action="knowledge-tab" data-tab="([a-z]+)"/g)].map((m) => m[1]);
  assert.deepEqual(ktabs, ['review', 'graph', 'timeline', 'memory'], 'تبويبات المعرفة الأربعة، والمراجعة أولاً');
  for (const [needle, tab] of [['id="knowledgeReviewCard"', 'review'], ['id="extractProvider"', 'review'], ['id="knowledgeCanvas"', 'graph'], ['id="knowledgeTimeline"', 'timeline'], ['id="memoryList"', 'memory'], ['data-action="harvest"', 'memory']] as const) {
    const at = knowledge.indexOf(needle);
    const start = knowledge.indexOf(`class="knowledge-tab" data-tab="${tab}"`);
    const next = knowledge.indexOf('class="knowledge-tab" data-tab="', start + 10);
    assert.ok(at > start && (next < 0 || at < next), `${needle} في تبويب «${tab}»`);
    assert.equal(html.indexOf(needle, html.indexOf(needle) + 1), -1, `${needle} في بيت واحد`);
  }
  assert.match(knowledge, /id="knowledgeUnifiedSearch"/, 'بحث واحد في المعرفة والذاكرة');
  // 4.3.3: «العائلة والطوارئ» بثلاثة تبويبات، والبوابة للقائد وحده، وصفحة المشروع بأربعة تبويبات
  assert.match(nav, /data-view="emergency"><span aria-hidden="true">🛡️<\/span><span>العائلة والطوارئ<\/span>/, 'اسم القسم «العائلة والطوارئ»');
  const emergency = html.slice(html.indexOf('data-panel="emergency"'), html.indexOf('data-panel="settings"'));
  const etabs = [...emergency.matchAll(/data-action="panel-tab" data-group="emergency" data-tab="([a-z]+)"/g)].map((m) => m[1]);
  assert.deepEqual(etabs, ['portal', 'kit', 'backup'], 'تبويبات العائلة والطوارئ');
  assert.match(emergency, /data-group="emergency" data-tab="portal" data-commander-only>/, 'تبويب البوابة للقائد وحده');
  for (const [needle, tab] of [['id="portalCard"', 'portal'], ['data-form="kit"', 'kit'], ['id="backupsList"', 'backup'], ['data-form="restore-drill"', 'backup']] as const) {
    const at = emergency.indexOf(needle);
    const start = emergency.indexOf(`class="ptab" data-group="emergency" data-tab="${tab}"`);
    const next = emergency.indexOf('class="ptab" data-group="emergency"', start + 10);
    assert.ok(at > start && (next < 0 || at < next), `${needle} في تبويب «${tab}»`);
  }
  assert.ok(!emergency.includes('data-form="change-password"') && !emergency.includes('id="familyVaultCard"'), 'وبلا إعدادات (كلمة المرور والخزنة العائلية في الإعدادات)');
  passedChecks.push('اختبار الشريط الجانبي والقيادة والمعرفة والطوارئ («العائلة والطوارئ» بتبويباتها الثلاثة والبوابة للقائد وبلا إعدادات، وخرج «الربط» وقسمه، و«الذاكرة» تبويب في «المعرفة» بتبويباتها الأربعة وبحثها الواحد وكل بطاقة في تبويبها و«المزامنة» مع بقاء صفحة تفاصيلها، وزر المزامنة ونافذته في الشريط العلوي، و«بانتظار قرارك» في القيادة، وبقيت أقسام الاستعمال، والخزنة بلا إعدادات الدخول ومفاتيح API، وسجل وكلاء الجسر في الإعدادات بلا «null») بنجاح.');

  // ===================== 3. منطق الواجهة =====================
  assert.match(appJs, /function settingsFields\(\) \{\n {4}return \$\$\('\[data-form="settings"\] input, \[data-form="settings"\] select'\);/, 'الحقول من كل نماذج الإعدادات');
  assert.match(appJs, /function collectSettings\(form\) \{\n[^\n]*\n {4}settingsFields\(\)\.forEach/, 'والحفظ يجمعها كلها (فلا يضيع باب)');
  assert.match(appJs, /function requireSettingsAuth\(\) \{\n {4}\$\('#devPanel'\)\.hidden = true;\n {4}\$\('#settingsBody'\)\.hidden = true;/, 'طلب كلمة المرور يخفي الأبواب كلها');
  assert.match(appJs, /function lockSettings\(\) \{\n {4}\$\('#devPanel'\)\.hidden = true;\n {4}\$\('#settingsBody'\)\.hidden = true;/, 'وكذلك الخروج من الإعدادات');
  assert.match(appJs, /'settings-gate': \(b\) => showSettingsGate\(b\.dataset\.gate\)/);
  assert.match(appJs, /const SETTINGS_GATES = \['general', 'ai', 'security', 'backup', 'connect', 'family', 'advanced'\];/, 'الأبواب نفسها في app.js');
  // 4.3.1: حالات زر المزامنة، والأجهزة «تعمل الآن»، وكل أنواع ما ينتظر القرار
  for (const label of ['⏸️ المزامنة مطفأة', '⚠️ المزامنة غير جاهزة', '⚠️ المزامنة تنتظر قرارك', '⚠️ خطأ في المزامنة', '✅ متزامن']) assert.ok(appJs.includes(label), `حالة الزر «${label}»`);
  assert.match(appJs, /function isRecent\(iso\) \{\n {4}return Boolean\(iso\) && Date\.now\(\) - Date\.parse\(iso\) < 5 \* 60 \* 1000;/, '«يعمل الآن» = ظهر خلال 5 دقائق');
  for (const api of ["api('/api/bridge/state')", "api('/api/knowledge/status')"]) assert.ok(appJs.includes(api), `«بانتظار قرارك» يقرأ ${api}`);
  // 4.3.2: العناوين القديمة إلى «الذاكرة» تُحوَّل إلى تبويبها، والمراجعة أولاً حين ينتظر شيء، والاختيار الآلي لا يُحفظ تفضيلاً
  assert.match(appJs, /if \(view === 'memory'\) \{\n {6}kv\.pendingTab = 'memory';\n {6}view = 'knowledge';/, 'رابط «الذاكرة» القديم يفتح تبويبها');
  assert.match(appJs, /showKnowledgeTab\(kv\.pendingTab \|\| \(st\.pendingReview \? 'review' : store\.get\('knowledgeTab', 'graph'\)\), !kv\.pendingTab\)/, 'ما ينتظر المراجعة يظهر أولاً');
  assert.match(appJs, /if \(tab === 'graph' && kv\.graph\) \{\n {6}kv\.graph\.resize\(\);/, 'المخطط يُعاد قياسه حين يظهر تبويبه');
  assert.ok(!appJs.includes("setView('memory')"), 'لا رابط باقٍ إلى قسم «الذاكرة»');
  // 4.3.3: صفحة المشروع بأربعة تبويبات، والتبويب المختار آلياً لا يُحفظ، وتبويب القائد لا يُختار بلا جلسته
  assert.match(appJs, /\.\.\.panelTabs\('project', \[\n {8}\{ id: 'overview'[^\n]*\n {8}\{ id: 'run'[^\n]*\n {8}\{ id: 'decisions'[^\n]*\n {8}\{ id: 'conversations'/, 'صفحة المشروع: نظرة، والتشغيل و Git، والقرارات والذاكرة، والمحادثات');
  assert.match(appJs, /if \(btn && btn\.hasAttribute\('data-commander-only'\) && !isCommander\(\)\)/, 'تبويب القائد لا يُختار بلا جلسته');
  assert.match(appJs, /projectSection\('🗳️ سجل القرارات'/, 'سجل القرارات باقٍ في صفحة المشروع');
  assert.match(appJs, /s\.ready && s\.conflicts\) items\.push/, 'وتعارضات المزامنة');
  assert.match(appJs, /\$\$\('\[data-action="sync-now"\]'\)\.forEach/, 'كل أزرار «زامن الآن» لا الأول وحده');
  assert.ok(!appJs.includes("$('#decisionsCard').hidden ="), 'البطاقة لا تُضبط بـ hidden مباشرة (ISS-033)');
  passedChecks.push('اختبار منطق الواجهة (الحقول والحفظ من كل الأبواب، وكلمة المرور تخفيها كلها، والتنقل بالأسماء نفسها، وحالات زر المزامنة الخمس، و«يعمل الآن»، ومصادر «بانتظار قرارك») بنجاح.');

  // ===================== 4. الحفظ عبر HTTP بكل الأبواب =====================
  resetSessionStateForTests();
  const server = await startSecondBrainDesktopServer(0);
  const port = (server.address() as AddressInfo).port;
  try {
    const { masterPassword } = ensureTestVault();
    const cookie = String((await postJson(port, '/api/vault/unlock', { key: masterPassword })).headers['set-cookie'] ?? '').split(';')[0];
    assert.equal((await postJson(port, '/api/settings/auth', { password: masterPassword }, cookie)).status, 200);
    const current = JSON.parse((await rawRequest(port, { path: '/api/settings', headers: { Cookie: cookie } })).body) as Record<string, Record<string, unknown>>;
    // ما يرسله collectSettings: كل حقول الأبواب مجتمعة (identity و ai و connectors و watcher و notifications و security)
    const payload: Record<string, Record<string, unknown>> = { identity: {}, ai: {}, connectors: {}, watcher: {}, notifications: {}, security: {} };
    for (const n of names) {
      const [sec, key] = n.split('.');
      payload[sec][key] = (current[sec] ?? {})[key];
    }
    payload.security.autoLockMinutes = 17;
    payload.identity.commanderName = 'القائد التجريبي';
    payload.ai.providerOrder = (current.ai ?? {}).providerOrder ?? null;
    // 4.6.1: ساعات الهدوء تُرسل من الواجهة نصاً (قيمة select)، والخادم يقبلها عدداً صحيحاً
    payload.notifications.quietStart = '22';
    const saved = await postJson(port, '/api/settings', payload, cookie);
    assert.equal(saved.status, 200, saved.body);
    const after = JSON.parse((await rawRequest(port, { path: '/api/settings', headers: { Cookie: cookie } })).body) as { security: { autoLockMinutes: number }; identity: { commanderName: string } };
    assert.equal(after.security.autoLockMinutes, 17, 'حقل باب «الأمان» يُحفظ');
    assert.equal(after.identity.commanderName, 'القائد التجريبي', 'وحقل باب «عام» معه في الحفظ نفسه');
    assert.equal((after as unknown as { notifications: { quietStart: number } }).notifications.quietStart, 22, 'وساعات الهدوء من باب «الربط والوكلاء»');
    payload.notifications.quietStart = (current.notifications ?? {}).quietStart;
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
