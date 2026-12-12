/**
 * ============================================================================
 * الملف: tests/52-devices.test.ts
 * القسم: Tests (الاختبارات الدائمة الموثقة — القانون الثامن)
 * Hint بالعربي: اختبارات مركز الأجهزة (الإصدار 5.0.0، قرارات القائد 2026-12-12):
 *               - المقاييس: تحليل nvidia-smi (و [N/A])، ونسبة المعالج من عيّنتين، وحرارة ACPI، وقياس كامل
 *                 بسكربت nvidia-smi وهمي وخادم Ollama وهمي، ولا يرمي حين يغيب كل شيء.
 *               - ملف الحالة المختوم: لا نص مكشوف على Drive (لا الاسم ولا المشاريع)، والمفتاح الخاطئ «مقفل»،
 *                 وبلا مفتاح يُحدَّث آخر ظهور وحده، ولا يُكتب نص مكشوف أبداً، والملف المنقول من جهاز آخر يُرفض،
 *                 والملفات النصية القديمة تُقرأ.
 *               - المفتاح: من الخزنة، أو النسخة المحلية لمفتاح المعرفة (والخزنة مقفلة)، وفتح العائلة بلا مفتاح بيانات.
 *               - مركز الأجهزة: يعمل/مطفأ (6 دقائق)، وهذا الجهاز أولاً، وجدول المشاريع × الأجهزة (✓ ✗ ؟).
 *               - ملكية الوثائق المولّدة تقرأ الملفات المختومة، وجهاز لا نقرأ حالته يمنع الكتابة (ISS-026).
 *               - المسارات للقائد وحده.
 * ============================================================================
 */

import * as assert from 'node:assert/strict';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as http from 'node:http';
import type { AddressInfo } from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import { acpiTenthKelvinToC, collectDeviceMetrics, cpuUsageFromSamples, parseNvidiaSmi } from '../src/features/devices/device-metrics.ts';
import { buildDeviceCenter, ONLINE_WINDOW_MS } from '../src/features/devices/device-center.ts';
import { deriveDeviceStatusKey, deviceStatusFile, readDeviceStatuses, resolveDeviceStatusKey, writeDeviceStatus, type DeviceStatusPayload } from '../src/features/devices/device-status.ts';
import { syncKnowledgeDeviceKey } from '../src/features/knowledge/knowledge-access.ts';
import { deriveKnowledgeKey } from '../src/features/knowledge/knowledge-store.ts';
import { isGeneratedDocsOwner } from '../src/features/sync/code-ownership.ts';
import { getDeviceRoutes } from '../src/features/dashboard-app/routes/device-routes.ts';
import { getSystemRootDir } from '../src/core/config-manager.ts';

const payload = (over: Partial<DeviceStatusPayload> = {}): DeviceStatusPayload => ({
  deviceId: 'dev-asus',
  deviceName: 'Asus-Secret-Name',
  platform: 'win32',
  appVersion: '5.0.0',
  syncFormat: 2,
  lastSeenAt: '2026-12-12T10:00:00.000Z',
  vaultUnlocked: false,
  projectCodeChanges: { 'secret-project': '2026-12-12T09:00:00.000Z' },
  projects: [{ id: 'secret-project', name: 'مشروع سري', present: true }],
  metrics: null,
  ...over,
});

/**
 * Hint بالعربي: دالة تشغيل اختبارات مركز الأجهزة. المخرجات: قائمة الفحوص الناجحة.
 */
export async function runDevicesTests(): Promise<string[]> {
  const passedChecks: string[] = [];
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-devices-'));
  try {
    // ===================== 1. المقاييس: التحليل =====================
    const gpus = parseNvidiaSmi('NVIDIA GeForce RTX 3050 Laptop GPU, 52, 14.20, 60.00, 512, 4096, 7\nNVIDIA GeForce RTX 3090, [N/A], [Not Supported], 350.00, 100, 24576, 0\n\nسطر, ناقص\n');
    assert.equal(gpus.length, 2, 'كرتان، والسطر الناقص يُتجاهل');
    assert.deepEqual(gpus[0], { name: 'NVIDIA GeForce RTX 3050 Laptop GPU', temperatureC: 52, powerDrawW: 14.2, powerLimitW: 60, memoryUsedMiB: 512, memoryTotalMiB: 4096, utilizationPct: 7 });
    assert.equal(gpus[1].temperatureC, null, '[N/A] ← null');
    assert.equal(gpus[1].powerDrawW, null, '[Not Supported] ← null');
    const t = (user: number, idle: number) => ({ model: 'x', speed: 1, times: { user, nice: 0, sys: 0, idle, irq: 0 } });
    assert.equal(cpuUsageFromSamples([t(100, 100), t(100, 100)], [t(175, 125), t(150, 150)]), 63, '125 انشغالاً من 200 = 63%');
    assert.equal(cpuUsageFromSamples([t(1, 1)], [t(1, 1)]), null, 'لا تغيّر ← null');
    assert.equal(acpiTenthKelvinToC(3132), 40, '3132 عُشر كلفن = 40 مئوية');
    assert.equal(acpiTenthKelvinToC(0), null);
    assert.equal(acpiTenthKelvinToC(99999), null, 'قيمة غير معقولة ← null');
    passedChecks.push('اختبار تحليل المقاييس (nvidia-smi بكرتين و [N/A] و [Not Supported] والسطر الناقص، ونسبة المعالج من عيّنتين، وحرارة ACPI بأعشار الكلفن) بنجاح.');

    // ===================== 2. قياس كامل بسكربت nvidia-smi وهمي وخادم Ollama وهمي =====================
    const fakeSmi = path.join(base, 'fake-nvidia-smi.mjs');
    fs.writeFileSync(fakeSmi, "process.stdout.write('NVIDIA GeForce RTX 3050 Laptop GPU, 48, 9.50, 60.00, 300, 4096, 3\\n');");
    const ollama = http.createServer((req, res) => {
      res.setHeader('Content-Type', 'application/json');
      res.end(req.url === '/api/tags' ? JSON.stringify({ models: [{ name: 'qwen3:4b' }, { model: 'hf.co/unsloth/Qwen3-4B-GGUF:Q4_K_M' }] }) : '{}');
    });
    await new Promise<void>((r) => ollama.listen(0, '127.0.0.1', () => r()));
    try {
      const endpoint = `http://127.0.0.1:${(ollama.address() as AddressInfo).port}`;
      const m = await collectDeviceMetrics({ gpuCommand: { cmd: process.execPath, args: [fakeSmi] }, ollamaEndpoint: endpoint, diskPath: base, cpuSampleMs: 30, cpuTemperature: false, voice: async () => ({ engine: 'piper' }) });
      assert.equal(m.gpus.length, 1);
      assert.equal(m.gpus[0].temperatureC, 48);
      assert.ok(m.cpu.cores > 0 && m.memory.totalBytes > 0, 'المعالج والذاكرة');
      assert.ok(m.disk && m.disk.totalBytes > 0 && m.disk.usedPct >= 0 && m.disk.usedPct <= 100, 'التخزين');
      assert.deepEqual(m.ollama, { reachable: true, models: ['qwen3:4b', 'hf.co/unsloth/Qwen3-4B-GGUF:Q4_K_M'] }, 'Ollama ونماذجه (ومنها نسخة Unsloth)');
      assert.equal(m.voice?.engine, 'piper');
      assert.equal(m.cpu.temperatureC, null, 'الحرارة معطّلة ← null');
    } finally {
      await new Promise<void>((r) => ollama.close(() => r()));
    }
    const none = await collectDeviceMetrics({ gpuCommand: { cmd: path.join(base, 'no-such-command'), args: [] }, ollamaEndpoint: 'http://127.0.0.1:9', diskPath: path.join(base, 'missing'), cpuSampleMs: 10, cpuTemperature: false });
    assert.deepEqual(none.gpus, [], 'لا nvidia-smi ← []');
    assert.deepEqual(none.ollama, { reachable: false, models: [] }, 'Ollama لا يستجيب');
    assert.equal(none.disk, null, 'مسار غير موجود ← null');
    passedChecks.push('اختبار القياس الكامل (سكربت nvidia-smi وهمي، وخادم Ollama وهمي بنماذجه، والتخزين، والصوت)، ولا يرمي حين يغيب الكرت و Ollama والمسار بنجاح.');

    // ===================== 3. ملف الحالة المختوم =====================
    const syncRoot = path.join(base, 'Second-Brain-Sync');
    const kk = crypto.randomBytes(32);
    const dsk = deriveDeviceStatusKey(kk);
    assert.equal(writeDeviceStatus(syncRoot, payload(), dsk), 'sealed');
    const onDrive = fs.readFileSync(deviceStatusFile(syncRoot, 'dev-asus'), 'utf-8');
    for (const secret of ['Asus-Secret-Name', 'secret-project', 'مشروع سري', 'win32']) assert.ok(!onDrive.includes(secret), `لا «${secret}» مكشوفاً على Drive`);
    assert.deepEqual(Object.keys(JSON.parse(onDrive)).sort(), ['deviceId', 'format', 'lastSeenAt', 'sealed', 'syncFormat', 'version'], 'خارج الختم: المعرّف وآخر ظهور والصيغة فقط');
    let reads = readDeviceStatuses(syncRoot, dsk);
    assert.equal(reads[0].source, 'sealed');
    assert.equal(reads[0].status?.deviceName, 'Asus-Secret-Name', 'يُفك بالمفتاح');
    assert.equal(readDeviceStatuses(syncRoot, deriveDeviceStatusKey(crypto.randomBytes(32)))[0].source, 'locked', 'مفتاح آخر ← مقفل');
    assert.equal(readDeviceStatuses(syncRoot, null)[0].source, 'locked', 'بلا مفتاح ← مقفل');
    // بلا مفتاح: آخر ظهور وحده، والمختوم كما هو
    assert.equal(writeDeviceStatus(syncRoot, payload({ lastSeenAt: '2026-12-12T10:02:00.000Z', deviceName: 'تغيّر' }), null), 'heartbeat');
    reads = readDeviceStatuses(syncRoot, dsk);
    assert.equal(reads[0].lastSeenAt, '2026-12-12T10:02:00.000Z', 'إشارة الحياة تعمل بلا مفتاح');
    assert.equal(reads[0].status?.deviceName, 'Asus-Secret-Name', 'والمختوم السابق باقٍ');
    // جهاز جديد بلا مفتاح ولا ملف: لا شيء مكشوف
    assert.equal(writeDeviceStatus(syncRoot, payload({ deviceId: 'dev-new' }), null), 'skipped');
    assert.ok(!fs.existsSync(deviceStatusFile(syncRoot, 'dev-new')), 'لا ملف نصي أبداً');
    // ملف منقول: ختم جهاز في ملف جهاز آخر
    const forged = JSON.parse(onDrive);
    forged.deviceId = 'dev-mac';
    fs.writeFileSync(deviceStatusFile(syncRoot, 'dev-mac'), JSON.stringify(forged));
    assert.equal(readDeviceStatuses(syncRoot, dsk).find((d) => d.deviceId === 'dev-mac')?.source, 'locked', 'الختم لجهاز آخر ← مرفوض');
    fs.rmSync(deviceStatusFile(syncRoot, 'dev-mac'));
    // ملف نصي قديم (4.11.x) وقفل الأجهزة القديمة
    fs.writeFileSync(deviceStatusFile(syncRoot, 'dev-old'), JSON.stringify({ deviceId: 'dev-old', deviceName: 'Mac', platform: 'darwin', appVersion: '4.11.2', lastSeenAt: '2026-12-12T09:59:00.000Z', syncFormat: 2 }));
    const old = readDeviceStatuses(syncRoot, dsk).find((d) => d.deviceId === 'dev-old');
    assert.equal(old?.source, 'legacy');
    assert.equal(old?.status?.deviceName, 'Mac', 'النص القديم يُقرأ');
    passedChecks.push('اختبار ملف الحالة المختوم (لا اسم ولا منصة ولا مشاريع مكشوفة على Drive، والمفتاح الخاطئ مقفل، وبلا مفتاح يُحدَّث آخر ظهور وحده والمختوم باقٍ، ولا ملف نصي أبداً، والختم المنقول مرفوض، والملف القديم يُقرأ) بنجاح.');

    // ===================== 4. المفتاح: الخزنة، أو النسخة المحلية والخزنة مقفلة =====================
    const dataKey = crypto.randomBytes(32);
    const expected = deriveDeviceStatusKey(deriveKnowledgeKey(dataKey));
    assert.ok(resolveDeviceStatusKey({ dataKey })?.equals(expected), 'من الخزنة المفتوحة');
    const kdir = path.join(base, 'knowledge');
    assert.equal(resolveDeviceStatusKey(null, kdir), null, 'لا نسخة محلية ← null');
    syncKnowledgeDeviceKey(deriveKnowledgeKey(dataKey), kdir);
    assert.ok(resolveDeviceStatusKey(null, kdir)?.equals(expected), 'الخزنة مقفلة ← النسخة المحلية، والمفتاح نفسه');
    assert.ok(resolveDeviceStatusKey({ dataKey: Buffer.alloc(0) }, kdir)?.equals(expected), 'فتح العائلة بلا مفتاح بيانات ← النسخة المحلية');
    passedChecks.push('اختبار مفتاح حالة الأجهزة (من الخزنة، ومن النسخة المحلية لمفتاح المعرفة والخزنة مقفلة بالمفتاح نفسه، وفتح العائلة بلا مفتاح بيانات) بنجاح.');

    // ===================== 5. مركز الأجهزة والجدول =====================
    const now = Date.parse('2026-12-12T10:05:00.000Z');
    const root2 = path.join(base, 'center');
    writeDeviceStatus(root2, payload({ deviceId: 'dev-mac', deviceName: 'MacBook', platform: 'darwin', lastSeenAt: new Date(now - 60_000).toISOString(), projects: [{ id: 'p1', name: 'الموقع', present: true }, { id: 'p2', name: 'التطبيق', present: false }] }), dsk);
    writeDeviceStatus(root2, payload({ deviceId: 'dev-desk', deviceName: 'المكتبي', lastSeenAt: new Date(now - ONLINE_WINDOW_MS - 1000).toISOString(), projects: [{ id: 'p2', name: 'التطبيق', present: true }] }), dsk);
    fs.writeFileSync(deviceStatusFile(root2, 'second-brain-2-multi-writer'), JSON.stringify({ deviceId: 'second-brain-2-multi-writer', deviceName: 'قفل', lastSeenAt: '2999-01-01T00:00:00.000Z' }));
    fs.writeFileSync(deviceStatusFile(root2, 'dev-locked'), fs.readFileSync(deviceStatusFile(syncRoot, 'dev-asus'), 'utf-8').replace('"dev-asus"', '"dev-locked"'));
    const self = payload({ deviceId: 'dev-asus', deviceName: 'Asus', lastSeenAt: new Date(now).toISOString(), projects: [{ id: 'p1', name: 'الموقع', present: true }] });
    const view = buildDeviceCenter(readDeviceStatuses(root2, dsk), self, now);
    assert.deepEqual(view.devices.map((d) => d.deviceId), ['dev-asus', 'dev-mac', 'dev-locked', 'dev-desk'], 'هذا الجهاز أولاً، ثم العاملة الأحدث ظهوراً، ثم المطفأ، والقفل القديم مستبعد');
    const card = (id: string) => view.devices.find((d) => d.deviceId === id)!;
    assert.equal(card('dev-asus').isThisDevice && card('dev-asus').online, true);
    assert.equal(card('dev-mac').online, true, 'ظهر قبل دقيقة ← يعمل');
    assert.equal(card('dev-desk').online, false, 'أقدم من 6 دقائق ← مطفأ');
    assert.equal(card('dev-locked').detail, 'locked', 'مختوم لا يُفك (المعرّف لا يطابق) ← مقفل');
    assert.equal(card('dev-locked').metrics, undefined, 'ولا مقاييس له');
    const p1 = view.projects.find((p) => p.id === 'p1')!;
    const p2 = view.projects.find((p) => p.id === 'p2')!;
    assert.deepEqual(p1.onDevices, { 'dev-asus': true, 'dev-mac': true, 'dev-desk': false, 'dev-locked': null }, 'الموقع: ✓ ✓ ✗ ؟');
    assert.deepEqual(p2.onDevices, { 'dev-asus': false, 'dev-mac': false, 'dev-desk': true, 'dev-locked': null }, 'التطبيق: ✗ ✗ ✓ ؟');
    passedChecks.push('اختبار مركز الأجهزة (هذا الجهاز أولاً، ويعمل خلال 6 دقائق ومطفأ بعدها، وقفل الأجهزة القديمة مستبعد، والمقفل ظاهر، وجدول المشاريع × الأجهزة ✓ ✗ ؟) بنجاح.');

    // ===================== 6. ملكية الوثائق المولّدة من الملفات المختومة =====================
    const own = path.join(base, 'owner');
    writeDeviceStatus(own, payload({ deviceId: 'dev-a', projectCodeChanges: { app: '2026-12-12T11:00:00.000Z' } }), dsk);
    assert.equal(isGeneratedDocsOwner('app', Date.parse('2026-12-12T10:00:00Z'), { syncRoot: own, myDeviceId: 'dev-b', dsk }), false, 'تغيير أحدث على جهاز آخر ← لا أكتب');
    assert.equal(isGeneratedDocsOwner('app', Date.parse('2026-12-12T12:00:00Z'), { syncRoot: own, myDeviceId: 'dev-b', dsk }), true, 'صاحب آخر تغيير ← أكتب');
    assert.equal(isGeneratedDocsOwner('app', Date.parse('2026-12-12T12:00:00Z'), { syncRoot: own, myDeviceId: 'dev-b', dsk: null }), false, 'حالة جهاز آخر لا تُقرأ ← لا أكتب (لا تعارض ISS-026)');
    assert.equal(isGeneratedDocsOwner('app', 1, { syncRoot: own, myDeviceId: 'dev-a', dsk: null }), true, 'ملفي وحدي ← أكتب');
    passedChecks.push('اختبار ملكية الوثائق المولّدة من الملفات المختومة (الأحدث يكتب، وجهاز لا تُقرأ حالته يمنع الكتابة حتى لا يعود تعارض ISS-026) بنجاح.');

    // ===================== 7. المسارات للقائد وحده =====================
    const routes = getDeviceRoutes();
    assert.deepEqual(routes.map((r) => `${r.method} ${r.path}`).slice(0, 2), ['GET /api/devices', 'POST /api/devices/measure'], 'ومسارات 5.1.0 بعدها (tests/53)');
    assert.ok(routes.every((r) => r.requiresSession && r.commanderOnly), 'كلها بجلسة القائد');
    // ISS-070: المخطط يُرسم من اليسار (start/end في SVG منطقية، والصفحة RTL)
    const css = fs.readFileSync(path.join(getSystemRootDir(), 'src', 'features', 'dashboard-app', 'public', 'styles.css'), 'utf-8');
    assert.match(css, /\.device-map \{[^}]*direction: ltr;/, 'ISS-070: اتجاه المخطط صريح');
    passedChecks.push('اختبار مسارات مركز الأجهزة (GET /api/devices و POST /api/devices/measure بجلسة القائد وحده)، واتجاه المخطط الصريح (ISS-070) بنجاح.');
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
  return passedChecks;
}
