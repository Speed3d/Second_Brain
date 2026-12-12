/**
 * ============================================================================
 * الملف: tests/54-model-sources.test.ts
 * القسم: Tests (الاختبارات الدائمة الموثقة — القانون الثامن)
 * Hint بالعربي: اختبارات مصادر النماذج وقائمة المحادثة (الإصدار 5.2.0، قرارات القائد 2026-12-12: Ollama ومعه Unsloth Studio):
 *               - العناوين: هذا الجهاز والشبكة المنزلية الخاصة وأسماء ‎.local فقط، ورفض العامة والمسارات وكلمات المرور في الرابط.
 *               - الإعدادات: تنقية المصادر وإسقاط غير الصالح، و Ollama على هذا الجهاز أولاً، والمفتاح من الخزنة.
 *               - الفحص الحي: Ollama وهمي، و Unsloth Studio وهمي (المفتاح مطلوب، والمحمّل متاح وغير المحمّل باهت).
 *               - مزوّد Unsloth بالبثّ (SSE) والأخطاء، والنموذج المثبّت يجيب باسم مصدره، وغير المتاح يُكمل مع تنبيه.
 *               - المسارات: للقائد، والحفظ بكلمة المرور، والمفتاح في الخزنة لا في الإعدادات، والحذف يحذفه.
 * ============================================================================
 */

import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as http from 'node:http';
import type { AddressInfo } from 'node:net';
import { isLocalOrPrivateUrl, loadSystemConfig, normalizeModelSources, readRawSettings, resolveSettingsPath, updateSystemSettings } from '../src/core/config-manager.ts';
import { buildSourceProvider, createUnslothProvider, listModelSources, probeSource, sourceKeySecretId } from '../src/features/assistant/model-sources.ts';
import { askSecondBrainAssistant } from '../src/features/assistant/assistant-engine.ts';
import { appendConversationTurn, getConversation } from '../src/features/conversations/conversation-store.ts';
import { getAssistantRoutes } from '../src/features/dashboard-app/routes/assistant-routes.ts';
import { ensureTestVault } from './test-environment.ts';
import { deleteVaultSecret, upsertVaultSecret } from '../src/features/vault/vault-manager.ts';

const KEY = 'sk-unsloth-test-0123456789';

function fakeServer(handler: http.RequestListener): Promise<{ url: string; close: () => Promise<void> }> {
  const server = http.createServer(handler);
  return new Promise((resolve) =>
    server.listen(0, '127.0.0.1', () =>
      resolve({ url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, close: () => new Promise<void>((r) => server.close(() => r())) })
    )
  );
}

/** استدعاء مسار مباشرة بجلسة وهمية، وقراءة رده */
async function callRoute(path: string, body: Record<string, unknown>, session: unknown): Promise<{ status: number; json: Record<string, unknown> }> {
  const route = getAssistantRoutes().find((r) => r.path === path)!;
  let status = 0;
  let text = '';
  const res = { writeHead: (s: number) => (status = s), end: (t: string) => (text = t), setHeader: () => undefined } as unknown as http.ServerResponse;
  try {
    await route.handler({ req: {} as http.IncomingMessage, res, method: route.method, pathname: path, query: new URLSearchParams(), body, session: session as never, params: [] });
  } catch (err) {
    return { status: (err as { status?: number }).status ?? 500, json: { error: (err as Error).message, ...((err as { extra?: object }).extra ?? {}) } };
  }
  return { status, json: JSON.parse(text || '{}') };
}

/**
 * Hint بالعربي: دالة تشغيل اختبارات مصادر النماذج. المخرجات: قائمة الفحوص الناجحة.
 */
export async function runModelSourcesTests(): Promise<string[]> {
  const passedChecks: string[] = [];
  const settingsFile = resolveSettingsPath();
  const settingsBefore = fs.existsSync(settingsFile) ? fs.readFileSync(settingsFile, 'utf-8') : null;

  // ===================== 1. العناوين والتنقية =====================
  for (const ok of ['http://127.0.0.1:11434', 'http://localhost:8888', 'http://192.168.1.20:11434', 'http://10.0.0.5:8000', 'http://172.20.1.1:11434', 'http://MacBook.local:11434', 'https://192.168.0.2']) {
    assert.ok(isLocalOrPrivateUrl(ok), `مقبول: ${ok}`);
  }
  for (const bad of ['http://8.8.8.8:11434', 'https://example.com', 'http://172.32.0.1', 'http://192.168.1.2:1/v1', 'http://u:p@127.0.0.1', 'file:///etc', 'http://127.0.0.1?x=1', 'http://300.1.1.1', 'http://evil.local.example.com']) {
    assert.ok(!isLocalOrPrivateUrl(bad), `مرفوض: ${bad}`);
  }
  const warnings: string[] = [];
  const norm = normalizeModelSources(
    [
      { id: 'mac-ollama', label: 'MacBook', kind: 'ollama', url: 'http://192.168.1.20:11434/' },
      { id: 'studio', label: 'Studio', kind: 'unsloth', url: 'http://127.0.0.1:8888', keySecretId: 'MODEL-KEY-studio' },
      { id: 'public', label: 'x', kind: 'ollama', url: 'http://8.8.8.8' },
      { id: 'BAD ID', label: 'x', kind: 'ollama', url: 'http://127.0.0.1' },
      { id: 'mac-ollama', label: 'مكرر', kind: 'ollama', url: 'http://127.0.0.1' },
      { id: 'other', label: 'y', kind: 'vllm', url: 'http://127.0.0.1' },
      { id: 'leak', label: 'z', kind: 'unsloth', url: 'http://127.0.0.1', keySecretId: 'sk-real-key-in-settings' },
    ],
    warnings
  );
  assert.deepEqual(norm.map((s) => s.id), ['mac-ollama', 'studio', 'leak'], 'غير الصالح والمكرر والنوع الغريب تُسقط');
  assert.equal(norm[0].url, 'http://192.168.1.20:11434', 'الشرطة الأخيرة تُحذف');
  assert.equal(norm[2].keySecretId, undefined, 'معرّف سرّ بغير صيغة MODEL-KEY- لا يُقبل (لا مفتاح حقيقي في الإعدادات)');
  assert.equal(warnings.length, 4);
  passedChecks.push('اختبار العناوين (هذا الجهاز والشبكة المنزلية الخاصة و ‎.local فقط، ورفض العامة والمسار والاستعلام وكلمة المرور في الرابط) وتنقية المصادر (الغريب والمكرر يُسقطان، ولا مفتاح في الإعدادات) بنجاح.');

  // ===================== 2. Ollama و Unsloth Studio وهميان =====================
  const ollama = await fakeServer((req, res) => {
    res.setHeader('Content-Type', req.url === '/api/chat' ? 'application/x-ndjson' : 'application/json');
    if (req.url === '/api/tags') return res.end(JSON.stringify({ models: [{ name: 'qwen3:4b' }, { name: 'hf.co/unsloth/Qwen3-8B-GGUF:Q4_K_M' }] }));
    if (req.url === '/api/chat') return res.end(JSON.stringify({ message: { content: 'رد من ' } }) + '\n' + JSON.stringify({ message: { content: 'Ollama الماك' }, done: true }) + '\n');
    res.statusCode = 404;
    res.end('{}');
  });
  let lastAuth = '';
  const studio = await fakeServer((req, res) => {
    lastAuth = String(req.headers.authorization ?? '');
    if (lastAuth !== `Bearer ${KEY}`) {
      res.statusCode = 401;
      return res.end('{"error":"bad key"}');
    }
    if (req.url === '/v1/models') {
      res.setHeader('Content-Type', 'application/json');
      return res.end(JSON.stringify({ object: 'list', data: [{ id: 'unsloth/Qwen3-14B-GGUF', loaded: true }, { id: 'unsloth/gemma-4-12b', loaded: false }] }));
    }
    if (req.url === '/v1/chat/completions') {
      let raw = '';
      req.on('data', (c) => (raw += c));
      req.on('end', () => {
        const body = JSON.parse(raw) as { model: string; stream: boolean };
        res.setHeader('Content-Type', 'text/event-stream');
        if (body.model === 'empty') return res.end('data: [DONE]\n\n');
        res.end(`data: ${JSON.stringify({ choices: [{ delta: { content: 'مرحباً ' } }] })}\n\ndata: ${JSON.stringify({ choices: [{ delta: { content: 'من Unsloth' } }] })}\n\ndata: [DONE]\n\n`);
      });
      return;
    }
    res.statusCode = 404;
    res.end('{}');
  });
  try {
    const probeO = await probeSource({ id: 'mac-ollama', label: 'MacBook', kind: 'ollama', url: ollama.url });
    assert.deepEqual([probeO.reachable, probeO.models.map((m) => m.name)], [true, ['qwen3:4b', 'hf.co/unsloth/Qwen3-8B-GGUF:Q4_K_M']], 'Ollama ونماذجه (ومنها نسخة Unsloth)');
    const studioSrc = { id: 'studio', label: 'Studio', kind: 'unsloth' as const, url: studio.url, apiKey: KEY };
    const probeU = await probeSource(studioSrc);
    assert.equal(lastAuth, `Bearer ${KEY}`, 'المفتاح في ترويسة Bearer');
    assert.deepEqual(probeU.models, [{ name: 'unsloth/Qwen3-14B-GGUF', available: true }, { name: 'unsloth/gemma-4-12b', available: false, noteAr: 'غير محمّل: حمّله من Unsloth Studio' }], 'المحمّل متاح، وغير المحمّل باهت بملاحظة');
    assert.match((await probeSource({ ...studioSrc, apiKey: 'wrong-key-123' })).reasonAr ?? '', /رفض المفتاح/, 'مفتاح خاطئ ← سبب واضح');
    assert.match((await probeSource({ ...studioSrc, apiKey: undefined })).reasonAr ?? '', /افتح الخزنة/, 'بلا مفتاح ← افتح الخزنة');
    assert.equal((await probeSource({ id: 'x', label: 'x', kind: 'ollama', url: 'http://127.0.0.1:9' })).reachable, false, 'لا يستجيب ← غير متاح بلا رمي');
    passedChecks.push('اختبار الفحص الحي (Ollama وهمي بنماذجه، و Unsloth Studio وهمي: المفتاح في Bearer، والمحمّل متاح وغير المحمّل باهت، والمفتاح الخاطئ والغائب وغير المستجيب بأسباب واضحة) بنجاح.');

    // ===================== 3. مزوّد Unsloth والنموذج المثبّت =====================
    const pieces: string[] = [];
    const u = createUnslothProvider(studioSrc, 'unsloth/Qwen3-14B-GGUF', 10000);
    assert.equal((await u.checkAvailability()).ok, true);
    assert.match((await createUnslothProvider(studioSrc, 'unsloth/gemma-4-12b', 10000).checkAvailability()).reasonAr ?? '', /غير محمّل/);
    const out = await u.chat({ system: 's', messages: [{ role: 'user', content: 'سؤال' }], question: 'سؤال', mode: 'commander' }, (p) => pieces.push(p));
    assert.deepEqual([out.text, pieces.length, out.model], ['مرحباً من Unsloth', 2, 'unsloth/Qwen3-14B-GGUF'], 'البثّ قطعة قطعة');
    await assert.rejects(createUnslothProvider(studioSrc, 'empty', 10000).chat({ system: 's', messages: [], question: 'q', mode: 'commander' }), /فارغاً/);
    assert.match(buildSourceProvider({ id: 'mac-ollama', label: 'MacBook', kind: 'ollama', url: ollama.url }, 'qwen3:4b', 1000).labelAr, /Ollama · MacBook \(qwen3:4b\)/);

    // الإعدادات المعزولة: ترتيب محلي فقط (Ollama هذا الجهاز متوقف) ومصدران
    const { vault } = ensureTestVault();
    const raw = readRawSettings() as { aiConfig?: Record<string, unknown> };
    updateSystemSettings({ aiConfig: { ...(raw.aiConfig ?? {}), defaultMode: 'local', ollamaEndpoint: 'http://127.0.0.1:9', modelSources: [{ id: 'mac-ollama', label: 'MacBook', kind: 'ollama', url: ollama.url }, { id: 'studio', label: 'Studio', kind: 'unsloth', url: studio.url, keySecretId: sourceKeySecretId('studio') }] } });
    const srcs = listModelSources(loadSystemConfig(), [{ id: sourceKeySecretId('studio'), secretValue: KEY }]);
    assert.deepEqual(srcs.map((s) => s.id), ['this-ollama', 'mac-ollama', 'studio'], 'Ollama على هذا الجهاز أولاً');
    assert.equal(srcs[2].apiKey, KEY, 'مفتاح Unsloth من الخزنة');
    const pinned = await askSecondBrainAssistant('سؤال تجريبي', 'commander', { vault, modelChoice: { sourceId: 'mac-ollama', model: 'qwen3:4b' } });
    assert.deepEqual([pinned.answerAr, pinned.providerUsed, pinned.sourceLabel, pinned.pinnedNoticeAr], ['رد من Ollama الماك', 'ollama', 'Ollama · MacBook (qwen3:4b)', undefined], 'المثبّت يجيب باسم مصدره');
    upsertVaultSecret(vault, { id: sourceKeySecretId('studio'), category: 'api_key', title: 'مفتاح Unsloth (اختبار)', secretValue: KEY, notesForCommanderAr: '', notesForWifeAr: '' });
    const missing = await askSecondBrainAssistant('سؤال تجريبي', 'commander', { vault, modelChoice: { sourceId: 'studio', model: 'unsloth/gemma-4-12b' } });
    assert.equal(missing.providerUsed, 'local', 'غير المحمّل ← الترتيب العادي');
    assert.match(missing.pinnedNoticeAr ?? '', /غير متاح الآن.*غير محمّل/, 'مع تنبيه بالسبب');
    deleteVaultSecret(vault, sourceKeySecretId('studio'));
    const nokey = await askSecondBrainAssistant('سؤال تجريبي', 'commander', { vault, modelChoice: { sourceId: 'studio', model: 'unsloth/Qwen3-14B-GGUF' } });
    assert.match(nokey.pinnedNoticeAr ?? '', /افتح الخزنة/, 'بلا مفتاح ← التنبيه يقول السبب');
    const auto = await askSecondBrainAssistant('سؤال تجريبي', 'commander', { vault });
    assert.equal(auto.sourceLabel, undefined, 'التلقائي بلا مصدر مثبّت');
    const convId = appendConversationTurn(vault, { mode: 'commander', question: 'س', answer: pinned.answerAr, providerUsed: pinned.providerUsed, model: pinned.model, source: pinned.sourceLabel });
    assert.equal(getConversation(vault, convId)?.messages[1].source, 'Ollama · MacBook (qwen3:4b)', 'اسم المصدر محفوظ في المحادثة المشفّرة');
    passedChecks.push('اختبار مزوّد Unsloth (البثّ، والمحمّل وغير المحمّل، والرد الفارغ) والنموذج المثبّت (يجيب باسم مصدره، وغير المتاح يُكمل الترتيب مع تنبيه بالسبب، والتلقائي بلا مصدر، واسم المصدر يُحفظ في المحادثة المشفّرة) بنجاح.');

    // ===================== 4. المسارات =====================
    const routes = getAssistantRoutes();
    for (const p of ['/api/assistant/models', '/api/assistant/sources/save', '/api/assistant/sources/delete']) {
      const r = routes.find((x) => x.path === p)!;
      assert.ok(r.requiresSession && r.commanderOnly, `${p} للقائد`);
    }
    const noAuth = { token: 't', vault, createdAt: Date.now(), lastActivityAt: Date.now() };
    const withAuth = { ...noAuth, settingsAuthUntil: Date.now() + 60_000 };
    const denied = await callRoute('/api/assistant/sources/save', { kind: 'ollama', label: 'X', url: 'http://192.168.1.9:11434' }, noAuth);
    assert.deepEqual([denied.status, denied.json.needsSettingsAuth], [401, true], 'الحفظ بلا كلمة المرور ← يُطلب');
    assert.equal((await callRoute('/api/assistant/sources/save', { kind: 'ollama', label: 'X', url: 'http://8.8.8.8:11434' }, withAuth)).status, 400, 'عنوان عام ← مرفوض');
    assert.equal((await callRoute('/api/assistant/sources/save', { kind: 'unsloth', label: 'Studio2', url: studio.url }, withAuth)).status, 400, 'Unsloth بلا مفتاح ← مرفوض');
    const saved = await callRoute('/api/assistant/sources/save', { kind: 'unsloth', label: 'Studio2', url: studio.url, apiKey: KEY }, withAuth);
    assert.equal(saved.status, 200);
    const id = String(saved.json.id);
    assert.ok(vault.secrets.some((s) => s.id === sourceKeySecretId(id) && s.secretValue === KEY), 'المفتاح في الخزنة');
    assert.ok(!fs.readFileSync(resolveSettingsPath(), 'utf-8').includes(KEY), 'ولا أثر له في ملف الإعدادات');
    const list = await callRoute('/api/assistant/models', {}, noAuth);
    assert.ok((list.json.sources as Array<{ id: string; reachable: boolean }>).some((s) => s.id === id && s.reachable), 'المصدر الجديد في القائمة ويستجيب');
    assert.equal((await callRoute('/api/assistant/sources/delete', { id }, withAuth)).status, 200);
    assert.ok(!vault.secrets.some((s) => s.id === sourceKeySecretId(id)), 'الحذف يحذف مفتاحه من الخزنة');
    passedChecks.push('اختبار المسارات (للقائد، والحفظ بكلمة المرور الرئيسية، ورفض العنوان العام و Unsloth بلا مفتاح، والمفتاح في الخزنة لا في الإعدادات، والقائمة تعرض المصدر، والحذف يحذف مفتاحه) بنجاح.');
  } finally {
    if (settingsBefore === null) fs.rmSync(settingsFile, { force: true });
    else fs.writeFileSync(settingsFile, settingsBefore);
    await ollama.close();
    await studio.close();
  }
  return passedChecks;
}
