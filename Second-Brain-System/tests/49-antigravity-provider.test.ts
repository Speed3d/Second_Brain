/**
 * ============================================================================
 * الملف: tests/49-antigravity-provider.test.ts
 * القسم: Tests (الاختبارات الدائمة الموثقة — القانون الثامن)
 * Hint بالعربي: اختبارات مزوّد «Antigravity عبر الاشتراك» (الإصدار 4.9.0، docs/13 ISS-065) عبر محاكٍ وهمي لـ agy
 *               (بلا تشغيل البرنامج الحقيقي، بلا إنترنت، وبلا استهلاك للحصة): البحث عن البرنامج، ومعاملات العزل
 *               (منع كل الأفعال، و --print= والنص من stdin)، والمنزل المؤقت بلا مفاتيح API، والبثّ، والإيقاف عند أول
 *               خطوة أداة، ورفض الأفعال الممنوعة و MCP، والأخطاء بالعربية، والمجلد المؤقت يُحذف، والقوائم الثلاث
 *               تقبله، وخارج ترتيب المساعد الافتراضي، ومسارات الخادم.
 * ============================================================================
 */

import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { AddressInfo } from 'node:net';
import { loadSystemConfig, updateSystemSettings } from '../src/core/config-manager.ts';
import {
  ANTIGRAVITY_DENY_RULES,
  buildAntigravityCliArgs,
  buildAntigravityCliEnv,
  buildAntigravityPrompt,
  buildAntigravityStdin,
  createAntigravityCliProvider,
  describeAntigravityErrorAr,
  locateAntigravityCli,
  prepareAntigravityHome,
} from '../src/features/assistant/providers/antigravity-cli-provider.ts';
import { buildProviderById, resolveProviderOrder } from '../src/features/assistant/providers/provider-registry.ts';
import { startSecondBrainDesktopServer } from '../src/features/dashboard-app/desktop-server.ts';
import { resetSessionStateForTests } from '../src/features/dashboard-app/session-manager.ts';
import { getExtractionProviderChoice, PROVIDER_CHOICES, setExtractionProviderChoice } from '../src/features/knowledge/extraction-service.ts';
import { getInboxAiProvider, setInboxAiProvider } from '../src/features/inbox/inbox-ai.ts';
import { getReportsAiProvider, setReportsAiProvider } from '../src/features/reports/report-writer.ts';
import { removePathSync } from '../src/shared/file-helpers.ts';
import { postJson, rawRequest } from './06-security.test.ts';
import { ensureTestVault, writeFixtureFile } from './test-environment.ts';

/** محاكي agy: يقلّد بثّ stream-json (كما قيس على 1.5.25)، ويسجّل ما استلمه للتحقق منه */
const FAKE_AGY_SCRIPT = `
import fs from 'node:fs';
const args = process.argv.slice(2);
const mode = process.env.FAKE_AGY_MODE || 'ok';
const log = process.env.FAKE_AGY_LOG;
let stdin = '';
process.stdin.on('data', (d) => (stdin += d));
process.stdin.on('end', () => {
  if (log) fs.appendFileSync(log, JSON.stringify({
    args, cwd: process.cwd(), stdin, home: process.env.HOME, userprofile: process.env.USERPROFILE,
    hasGeminiKey: 'GEMINI_API_KEY' in process.env, hasGoogleKey: 'GOOGLE_API_KEY' in process.env,
    homeEntries: fs.readdirSync(process.env.HOME),
    keychainsIsLink: (() => { try { return fs.lstatSync(process.env.HOME + '/Library/Keychains').isSymbolicLink(); } catch { return false; } })(),
  }) + '\\n');
  const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
  const step = (o) => out({ event: 'step_update', step_update: { conversation_id: 'c1', ...o } });
  out({ event: 'init', conversation_id: 'c1', init: { cwd: process.cwd(), tools: mode === 'mcp' ? ['search_web', 'second_brain_search_memory'] : ['search_web', 'run_command', 'call_mcp_tool'], permission_mode: 'strict' } });
  step({ step_index: 0, state: 'DONE', step_type: 'user_input' });
  if (mode === 'tool') {
    step({ step_index: 1, state: 'ACTIVE', step_type: 'tool', tool_name: 'search_web', tool_info: { name: 'search_web', parameters: { query: 'x' } } });
    setTimeout(() => {}, 20000);
    return;
  }
  if (mode === 'auth' || mode === 'quota') {
    out({ event: 'result', result: { conversation_id: 'c1', status: 'ERROR', response: '', error: mode === 'auth' ? 'authentication required' : 'RESOURCE_EXHAUSTED: quota exceeded' } });
    process.exit(1);
  }
  if (mode === 'denied') {
    out({ event: 'result', result: { conversation_id: 'c1', status: 'SUCCESS', response: 'نص', denied_actions: [{ action: 'write_file' }] } });
    return;
  }
  for (const piece of ['أهلاً ', 'من ', 'Antigravity']) step({ step_index: 1, state: 'ACTIVE', step_type: 'agent_response', text_delta: piece });
  step({ step_index: 1, state: 'DONE', step_type: 'agent_response', text_delta: '\\n' });
  out({ event: 'result', result: { conversation_id: 'c1', status: 'SUCCESS', response: 'أهلاً من Antigravity\\n', num_turns: 1 } });
});
`;

function agyTempDirs(): string[] {
  return fs.readdirSync(os.tmpdir()).filter((n) => n.startsWith('second-brain-agy-'));
}

/**
 * Hint بالعربي: دالة تشغيل اختبارات مزوّد Antigravity وإرجاع نتائج الفحص.
 */
export async function runAntigravityProviderTests(): Promise<string[]> {
  const passedChecks: string[] = [];
  const config = loadSystemConfig();
  const fakeDir = path.join(config.paths.rootDir, 'fake-agy-cli');
  const fakeScript = path.join(fakeDir, 'agy-fake.mjs');
  const logFile = path.join(fakeDir, 'calls.ndjson');
  writeFixtureFile(fakeScript, FAKE_AGY_SCRIPT);
  const saved = { cli: process.env.SECOND_BRAIN_ANTIGRAVITY_CLI, gemini: process.env.GEMINI_API_KEY };
  const originalAi = { ...config.aiConfig };
  const setMode = (m: string): void => {
    process.env.FAKE_AGY_MODE = m;
  };
  const request = (content = 'مرحبا') => ({ system: 'تعليمات اختبار', messages: [{ role: 'user' as const, content }], question: content, mode: 'commander' as const, signal: AbortSignal.timeout(15000) });
  const server = await startSecondBrainDesktopServer(0);
  const port = (server.address() as AddressInfo).port;

  try {
    // 1. البحث عن البرنامج
    process.env.SECOND_BRAIN_ANTIGRAVITY_CLI = 'none';
    assert.equal(locateAntigravityCli(), null, 'none يعطّل المزوّد');
    assert.equal(buildProviderById('antigravity-cli', loadSystemConfig(), {}, { assistantNameAr: 'x', familyTitle: 'y', projects: [], projectReports: [], memoryCount: 0 }).isConfigured(), false);
    process.env.SECOND_BRAIN_ANTIGRAVITY_CLI = fakeScript;
    const launch = locateAntigravityCli();
    assert.ok(launch && launch.source === 'env' && launch.prefixArgs[0] === path.resolve(fakeScript));
    assert.equal(locateAntigravityCli({ SECOND_BRAIN_ANTIGRAVITY_CLI: path.join(fakeDir, 'missing.mjs') }), null, 'المسار غير الموجود لا يُقبل');
    passedChecks.push('اختبار البحث عن Antigravity CLI (none يعطّله، والمحاكي من متغير البيئة، والمسار غير الموجود مرفوض) بنجاح.');

    // 2. معاملات العزل والبيئة والإدخال
    const args = buildAntigravityCliArgs('', 120000);
    assert.equal(args[args.length - 1], '--print=', '--print= فارغ وأخيراً: النص من stdin لا من سطر الأوامر');
    for (const flag of ['--sandbox', '--disable-slash-commands']) assert.ok(args.includes(flag), flag);
    assert.deepEqual([args[args.indexOf('--input-format') + 1], args[args.indexOf('--output-format') + 1]], ['stream-json', 'stream-json']);
    assert.equal(args[args.indexOf('--print-timeout') + 1], '120s');
    assert.ok(!args.includes('--model'), 'بلا نموذج = الافتراضي');
    assert.ok(!args.includes('--dangerously-skip-permissions'));
    const settings = JSON.parse(args[args.indexOf('--settings') + 1]);
    assert.equal(settings.toolPermission, 'strict');
    assert.equal(settings.enableTerminalSandbox, true);
    assert.deepEqual(settings.permissions.deny, ANTIGRAVITY_DENY_RULES);
    for (const action of ['command', 'write_file', 'read_file', 'read_url', 'execute_url', 'mcp']) assert.ok(ANTIGRAVITY_DENY_RULES.includes(`${action}(*)`), action);
    const withModel = buildAntigravityCliArgs('gemini-4-neon-medium', 5000);
    assert.equal(withModel[withModel.indexOf('--model') + 1], 'gemini-4-neon-medium');
    assert.equal(withModel[withModel.indexOf('--print-timeout') + 1], '10s', 'المهلة لا تقل عن 10 ثوانٍ');
    const env = buildAntigravityCliEnv('/tmp/home-x', { GEMINI_API_KEY: 'k', GOOGLE_API_KEY: 'k', PATH: 'p', HOME: '/real' });
    assert.deepEqual([env.HOME, env.USERPROFILE, env.GEMINI_API_KEY, env.GOOGLE_API_KEY, env.PATH], ['/tmp/home-x', '/tmp/home-x', undefined, undefined, 'p']);
    const prompt = buildAntigravityPrompt('نظام', [{ role: 'user', content: 'أ' }, { role: 'assistant', content: 'ب' }, { role: 'user', content: 'ج' }]);
    assert.match(prompt, /\[تعليمات النظام\]\nنظام/);
    assert.match(prompt, /لا تستعمل أي أداة/);
    assert.match(prompt, /الرسالة الحالية:\nج/);
    const line = buildAntigravityStdin('s', [{ role: 'user', content: 'x'.repeat(50000) }]);
    assert.ok(line.endsWith('\n') && line.split('\n').length === 2, 'سطر NDJSON واحد');
    const parsed = JSON.parse(line);
    assert.equal(parsed.event, 'user');
    assert.ok(parsed.message.content.length > 50000, 'النص الطويل كاملاً (حد سطر أوامر Windows لا يعنيه)');
    passedChecks.push('اختبار معاملات العزل (منع الأفعال السبعة وصارم وطرفية معزولة، و --print= أخيراً والنص الطويل من stdin، والنموذج اختياري، والمهلة) والبيئة (منزل مؤقت بلا مفاتيح Gemini) والرسالة المدمجة بنجاح.');

    // 3. البثّ عبر المحاكي
    process.env.GEMINI_API_KEY = 'should-not-pass';
    process.env.FAKE_AGY_LOG = logFile;
    setMode('ok');
    const provider = createAntigravityCliProvider({ launch, model: '', timeoutMs: 15000 });
    assert.equal(provider.id, 'antigravity-cli');
    assert.equal((await provider.checkAvailability()).ok, true);
    const pieces: string[] = [];
    const before = agyTempDirs().length;
    const r = await provider.chat(request('سؤال الاختبار'), (p) => pieces.push(p));
    assert.equal(r.text.trim(), 'أهلاً من Antigravity');
    assert.deepEqual(pieces.slice(0, 3), ['أهلاً ', 'من ', 'Antigravity']);
    const call = JSON.parse(fs.readFileSync(logFile, 'utf8').trim().split('\n').pop()!);
    assert.equal(call.hasGeminiKey, false, 'مفتاح Gemini لا يصل (الفوترة بالاشتراك)');
    assert.equal(call.home, call.userprofile);
    // على الماك temp (/var/...) وصلة إلى /private/var/...، و process.cwd() يعيد المسار المحلول؛ فيُقارن الاسم والأب بلا الوصلة
    const realParent = (p: string): string => path.join(fs.realpathSync.native(path.dirname(path.dirname(p))), path.basename(path.dirname(p)));
    assert.ok(path.basename(call.home) === 'home' && path.basename(call.cwd) === 'work' && realParent(call.home) === realParent(call.cwd), 'منزل ومكان عمل مؤقتان');
    assert.ok(path.basename(path.dirname(call.home)).startsWith('second-brain-agy-'));
    assert.match(JSON.parse(call.stdin).message.content, /سؤال الاختبار/);
    assert.equal(fs.existsSync(path.dirname(call.home)), false, 'المجلد المؤقت حُذف');
    assert.equal(agyTempDirs().length, before);
    // على الماك وحده: المنزل المؤقت فيه وصلة Keychains فقط (ISS-067)، وعلى غيره فارغ
    if (process.platform === 'darwin' && fs.existsSync(path.join(os.homedir(), 'Library', 'Keychains'))) {
      assert.equal(call.keychainsIsLink, true, 'وصلة Keychains في المنزل المؤقت على الماك');
    } else {
      assert.equal(call.keychainsIsLink, false);
    }
    assert.ok(call.homeEntries.every((n: string) => n === 'Library' || n === '.gemini'), `المنزل المؤقت لا يحوي شيئاً من المنزل الحقيقي: ${call.homeEntries}`);
    passedChecks.push('اختبار البثّ عبر المحاكي (القطع بالترتيب، والسؤال عبر stdin، والمنزل ومكان العمل المؤقتان، ومفتاح Gemini لا يصل، والمجلد المؤقت يُحذف) بنجاح.');

    // 3ب. منزل الماك المؤقت (4.9.2، ISS-067): وصلة Keychains وحدها، وحذفها لا يمسّ الأصل. «منزل حقيقي» وهمي معزول
    const fakeReal = path.join(fakeDir, 'real-home');
    const fakeKeychains = path.join(fakeReal, 'Library', 'Keychains');
    fs.mkdirSync(fakeKeychains, { recursive: true });
    fs.writeFileSync(path.join(fakeKeychains, 'login.keychain-db'), 'sentinel');
    fs.mkdirSync(path.join(fakeReal, '.gemini', 'config'), { recursive: true });
    fs.writeFileSync(path.join(fakeReal, '.gemini', 'config', 'mcp_config.json'), '{"mcpServers":{"second-brain":{}}}');
    for (const platform of ['win32', 'linux'] as const) {
      const h = path.join(fakeDir, `home-${platform}`);
      fs.mkdirSync(h);
      assert.equal(prepareAntigravityHome(h, platform, fakeReal), null, `${platform}: لا يتغيّر شيء`);
      assert.deepEqual(fs.readdirSync(h), [], `${platform}: المنزل المؤقت يبقى فارغاً`);
    }
    const noKc = path.join(fakeDir, 'home-darwin-nokc');
    fs.mkdirSync(noKc);
    assert.equal(prepareAntigravityHome(noKc, 'darwin', path.join(fakeDir, 'no-such-home')), null, 'بلا Keychains حقيقي لا وصلة');
    const macRoot = path.join(fakeDir, 'mac-root');
    const macHome = path.join(macRoot, 'home');
    fs.mkdirSync(macHome, { recursive: true });
    const link = prepareAntigravityHome(macHome, 'darwin', fakeReal);
    assert.equal(link, path.join(macHome, 'Library', 'Keychains'));
    assert.ok(fs.lstatSync(link!).isSymbolicLink());
    assert.equal(fs.readlinkSync(link!), fakeKeychains);
    assert.equal(fs.readFileSync(path.join(link!, 'login.keychain-db'), 'utf8'), 'sentinel', 'الوصلة تصل إلى سلسلة المفاتيح');
    assert.deepEqual(fs.readdirSync(macHome), ['Library'], 'لا ~/.gemini ولا إعداد MCP في المنزل المؤقت');
    assert.deepEqual(fs.readdirSync(path.join(macHome, 'Library')), ['Keychains'], 'Keychains وحدها من Library');
    removePathSync(macRoot, { recursive: true, force: true });
    assert.equal(fs.existsSync(macRoot), false, 'المجلد المؤقت حُذف');
    assert.equal(fs.readFileSync(path.join(fakeKeychains, 'login.keychain-db'), 'utf8'), 'sentinel', 'حذف المؤقت لا يتبع الوصلة: سلسلة المفاتيح الأصلية سليمة');
    passedChecks.push('اختبار منزل الماك المؤقت (وصلة Keychains وحدها على darwin، ولا شيء على Windows و Linux، ولا وصلة بلا Keychains، ولا ~/.gemini، والحذف يزيل الوصلة ولا يمسّ الأصل) بنجاح.');

    // 4. الحمايات: خطوة أداة، وأفعال ممنوعة، و MCP
    setMode('tool');
    const t0 = Date.now();
    await assert.rejects(provider.chat(request()), /بدأ استعمال أداة \(search_web\).*رُفض الرد/);
    assert.ok(Date.now() - t0 < 10000, 'يُوقف فوراً ولا ينتظر انتهاء البرنامج');
    setMode('denied');
    await assert.rejects(provider.chat(request()), /حاول استعمال أداة ممنوعة/);
    setMode('mcp');
    await assert.rejects(provider.chat(request()), /حمّل خوادم MCP/);
    assert.equal(agyTempDirs().length, before, 'لا مجلد مؤقت باقٍ بعد الرفض');
    passedChecks.push('اختبار الحمايات (أول خطوة أداة توقف البرنامج فوراً ويُرفض الرد، والأفعال الممنوعة ترفض الرد، وأدوات second-brain في رسالة البدء توقفه، ولا مجلد مؤقت باقٍ) بنجاح.');

    // 5. الأخطاء بالعربية
    setMode('auth');
    await assert.rejects(provider.chat(request()), /غير مسجّل الدخول.*agy/);
    setMode('quota');
    await assert.rejects(provider.chat(request()), /حد استخدام اشتراك Antigravity/);
    assert.match(describeAntigravityErrorAr('Error: unknown model "x"'), /agy models/);
    const missing = createAntigravityCliProvider({ launch: null, model: '', timeoutMs: 1000 });
    assert.equal(missing.isConfigured(), false);
    await assert.rejects(missing.chat(request()), /غير مثبّت/);
    passedChecks.push('اختبار رسائل الأخطاء بالعربية (تسجيل الدخول، وحد الاستخدام، والنموذج الخاطئ، وغير المثبّت) بنجاح.');

    // 6. القوائم الثلاث وترتيب المساعد (قرار القائد: في كل القوائم، وخارج الترتيب الافتراضي)
    assert.ok(PROVIDER_CHOICES.includes('antigravity-cli'));
    assert.equal(setReportsAiProvider('antigravity-cli'), 'antigravity-cli');
    assert.equal(getReportsAiProvider(), 'antigravity-cli');
    assert.equal(setInboxAiProvider('antigravity-cli'), 'antigravity-cli');
    assert.equal(getInboxAiProvider(), 'antigravity-cli');
    assert.equal(setExtractionProviderChoice('antigravity-cli'), 'antigravity-cli');
    assert.equal(getExtractionProviderChoice(), 'antigravity-cli');
    const ai = loadSystemConfig().aiConfig;
    assert.ok(!resolveProviderOrder({ ...ai, providerOrder: undefined, defaultMode: 'hybrid' }).includes('antigravity-cli'), 'لا يدخل الترتيب الافتراضي');
    assert.deepEqual(resolveProviderOrder({ ...ai, providerOrder: ['antigravity-cli', 'ollama'] }), ['antigravity-cli', 'ollama', 'local']);
    updateSystemSettings({ aiConfig: { ...originalAi, providerOrder: ['antigravity-cli'], antigravityCliModel: 'gemini-4-neon-low' } });
    assert.deepEqual(loadSystemConfig().aiConfig.providerOrder, ['antigravity-cli'], 'الإعدادات تقبله في الترتيب');
    assert.equal(loadSystemConfig().aiConfig.antigravityCliModel, 'gemini-4-neon-low');
    updateSystemSettings({ aiConfig: { ...originalAi, antigravityCliModel: 'bad name;rm' } });
    assert.equal(loadSystemConfig().aiConfig.antigravityCliModel, '', 'اسم نموذج غير صالح = الافتراضي');
    updateSystemSettings({ aiConfig: originalAi });
    passedChecks.push('اختبار القوائم الثلاث (التقارير والتحليل الشامل، والوارد، والاستخراج تقبل antigravity-cli)، وخارج ترتيب المساعد الافتراضي ويُقبل إن أُضيف، ونموذجه يُتحقق منه بنجاح.');

    // 7. عبر الخادم
    setMode('ok');
    const unlocked = await postJson(port, '/api/vault/unlock', { key: ensureTestVault().masterPassword });
    assert.equal(unlocked.status, 200, unlocked.body);
    const cookie = String(unlocked.headers['set-cookie'] ?? '').split(';')[0];
    const get = async (p: string) => {
      const res = await rawRequest(port, { path: p, headers: { Cookie: cookie } });
      return { status: res.status, body: JSON.parse(res.body) };
    };
    const provs = await get('/api/assistant/providers');
    const agy = provs.body.providers.find((p: { id: string }) => p.id === 'antigravity-cli');
    assert.ok(agy && agy.inOrder === false && agy.configured === true, 'بطاقته تعرف أنه مثبّت وخارج الترتيب');
    assert.ok(provs.body.providers.filter((p: { inOrder: boolean }) => p.inOrder).every((p: { id: string }) => p.id !== 'antigravity-cli'));
    const viaServer = JSON.parse((await postJson(port, '/api/assistant/test', { provider: 'antigravity-cli' }, cookie)).body);
    assert.equal(viaServer.ok, true, viaServer.reasonAr);
    assert.equal(viaServer.replyPreview, 'أهلاً من Antigravity');
    const reports = await get('/api/reports/state');
    const opt = reports.body.ai.providers.find((p: { id: string }) => p.id === 'antigravity-cli');
    assert.ok(opt && opt.configured === true && /Antigravity/.test(opt.labelAr), 'في قائمة التقارير والتحليل الشامل');
    const saveRes = await postJson(port, '/api/reports/ai-provider', { choice: 'antigravity-cli' }, cookie);
    assert.equal(saveRes.status, 200, saveRes.body);
    const inbox = await get('/api/inbox/state');
    assert.ok(JSON.stringify(inbox.body).includes('antigravity-cli'), 'في قائمة الوارد');
    const extract = await get('/api/knowledge/extract');
    assert.ok(extract.body.providers.some((p: { id: string }) => p.id === 'antigravity-cli'), 'في قائمة الاستخراج');
    passedChecks.push('اختبار مسارات الخادم (حالة البطاقة مثبّت وخارج الترتيب، واختبار الاتصال عبر المحاكي، وظهوره في قوائم التقارير والوارد والاستخراج وحفظ اختياره) بنجاح.');
  } finally {
    process.env.SECOND_BRAIN_ANTIGRAVITY_CLI = saved.cli ?? 'none';
    if (saved.gemini === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = saved.gemini;
    delete process.env.FAKE_AGY_MODE;
    delete process.env.FAKE_AGY_LOG;
    try {
      updateSystemSettings({ aiConfig: originalAi });
      setReportsAiProvider('auto');
      setInboxAiProvider('auto');
      setExtractionProviderChoice('auto');
    } catch {
      // الإعدادات المعزولة قد حُذفت
    }
    resetSessionStateForTests();
    await new Promise<void>((res) => server.close(() => res()));
    fs.rmSync(fakeDir, { recursive: true, force: true });
  }
  return passedChecks;
}
