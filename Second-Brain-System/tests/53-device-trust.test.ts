/**
 * ============================================================================
 * الملف: tests/53-device-trust.test.ts
 * القسم: Tests (الاختبارات الدائمة الموثقة — القانون الثامن)
 * Hint بالعربي: اختبارات اعتماد الأجهزة والأوامر الموقّعة وقناة الجسر (الإصدار 5.1.0، قرارات القائد 2026-12-12):
 *               - مخزن مفاتيح النظام (ملف بديل للاختبار، و DPAPI حقيقي على Windows)، والتوقيع على JSON قانوني.
 *               - سجل الجهاز الموثوق: التحقق (البصمة والمعرّف)، والدمج (الإلغاء يبقى، متماثل)، والاعتماد بجلسة القائد فقط،
 *                 ومفتاح جديد يلغي القديم، ويتزامن بين جهازين، والحد الأدنى 5.1.0.
 *               - الأوامر: تُنفّذ مرة واحدة، وتُرفض المكررة والمنتهية والموجّهة لغيرها ومن غير المعتمد والملغى والمزوّرة،
 *                 وما لا يُفك يبقى حتى يصل المفتاح، والسجل يظهر في الحالة.
 *               - قناة الجسر والخزنة مقفلة: النشر عند التغيّر فقط، والدمج بقواعد الجسر، ورفض غير المعتمد والملغى.
 *               - المسارات للقائد، والاعتماد والإلغاء بكلمة المرور.
 * ============================================================================
 */

import * as assert from 'node:assert/strict';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { getSystemRootDir, loadSystemConfig } from '../src/core/config-manager.ts';
import { listConflicts } from '../src/features/sync/sync-store.ts';
import { keystoreDelete, keystoreRead, keystoreSave } from '../src/core/os-keystore.ts';
import { deriveBridgeKey, readBridge } from '../src/features/agent-bridge/bridge-store.ts';
import { createThread, saveAgent } from '../src/features/agent-bridge/bridge-service.ts';
import { applyBridgeLive, publishBridgeLive } from '../src/features/devices/bridge-live.ts';
import { checkCommandFile, deriveCommandKey, sendDeviceCommand } from '../src/features/devices/device-commands.ts';
import { canonicalJson, createDeviceSigner, deleteDeviceSigner, publicKeyFingerprint, verifySignature } from '../src/features/devices/device-keys.ts';
import { commandLogOf, enrollThisDevice, processCommandsFor, readTrust, revokeDevice, runBridgeLive, sendCommandTo, thisDeviceSigner } from '../src/features/devices/device-service.ts';
import { mergeTrust, validateTrustValue, type TrustRecord } from '../src/features/devices/device-trust.ts';
import { deriveKnowledgeKey } from '../src/features/knowledge/knowledge-store.ts';
import { MIN_SYNC_APP_VERSION, runSyncCycle } from '../src/features/sync/multi-writer-sync.ts';
import type { SyncContext } from '../src/features/sync/sync-context.ts';
import { getDeviceRoutes } from '../src/features/dashboard-app/routes/device-routes.ts';
import { createVault, unlockVault } from '../src/features/vault/vault-manager.ts';
import { writeFixtureFile } from './test-environment.ts';

const PASS = 'Device-Trust-Test-Pass-2026';

function makeDevice(base: string, name: string, syncRoot: string, vaultSource: string): SyncContext {
  const rootDir = path.join(base, name);
  const dataDir = path.join(rootDir, 'Second-Brain-System', 'data');
  const vaultFile = path.join(dataDir, 'encrypted-vault', 'vault.aes256.json');
  fs.mkdirSync(path.dirname(vaultFile), { recursive: true });
  fs.copyFileSync(vaultSource, vaultFile);
  const ctx: SyncContext = {
    device: { deviceId: `id-${name.toLowerCase()}`, deviceName: name, platform: 'test' },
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
 * Hint بالعربي: دالة تشغيل اختبارات اعتماد الأجهزة. المخرجات: قائمة الفحوص الناجحة.
 */
export async function runDeviceTrustTests(): Promise<string[]> {
  const passedChecks: string[] = [];
  const prevBackend = process.env.SECOND_BRAIN_KEYSTORE;
  // الاختبارات لا تلمس Keychain الحقيقي على الماك: ملف بديل في المجلد المؤقت
  process.env.SECOND_BRAIN_KEYSTORE = 'file';
  const base = path.join(loadSystemConfig().paths.rootDir, 'device-trust-sim');
  fs.rmSync(base, { recursive: true, force: true });
  try {
    // ===================== 1. المخزن والتوقيع =====================
    const ks = path.join(base, 'ks');
    keystoreSave('probe-key', Buffer.from('abc123'), ks);
    assert.equal(keystoreRead('probe-key', ks)?.toString(), 'abc123');
    keystoreDelete('probe-key', ks);
    assert.equal(keystoreRead('probe-key', ks), null);
    assert.throws(() => keystoreSave('bad name; rm', Buffer.from('x'), ks), /اسم غير صالح/);
    if (process.platform === 'win32') {
      delete process.env.SECOND_BRAIN_KEYSTORE;
      keystoreSave('probe-dpapi', Buffer.from('dpapi-secret'), ks);
      const onDisk = fs.readFileSync(path.join(ks, 'probe-dpapi.dpapi'), 'utf-8');
      assert.ok(!onDisk.includes('dpapi-secret') && !Buffer.from(onDisk, 'base64').toString('latin1').includes('dpapi-secret'), 'DPAPI: السر غير مقروء على القرص');
      assert.equal(keystoreRead('probe-dpapi', ks)?.toString(), 'dpapi-secret', 'DPAPI: يُفك لصاحبه');
      keystoreDelete('probe-dpapi', ks);
      process.env.SECOND_BRAIN_KEYSTORE = 'file';
    }
    assert.equal(canonicalJson({ b: 1, a: { d: [2, { y: 1, x: 2 }], c: undefined } }), '{"a":{"d":[2,{"x":2,"y":1}]},"b":1}', 'JSON قانوني: المفاتيح مرتبة، و undefined يسقط');
    const s1 = createDeviceSigner('id-probe', ks);
    const sig = s1.sign({ b: 2, a: 1 });
    assert.ok(verifySignature({ a: 1, b: 2 }, sig, s1.publicKey), 'الترتيب لا يغيّر التوقيع');
    assert.ok(!verifySignature({ a: 1, b: 3 }, sig, s1.publicKey), 'تعديل حقل يُبطله');
    assert.ok(!verifySignature({ a: 1, b: 2 }, sig, createDeviceSigner('id-other', ks).publicKey), 'مفتاح آخر يُبطله');
    assert.ok(!verifySignature({ a: 1 }, 'not-base64!!', s1.publicKey), 'توقيع تالف ← false بلا رمي');
    assert.equal(Buffer.from(sig, 'base64').length, 64, 'ECDSA P-256 بصيغة r||s (64 بايت)');
    deleteDeviceSigner('id-probe', ks);
    deleteDeviceSigner('id-other', ks);
    passedChecks.push(`اختبار مخزن المفاتيح (الملف البديل${process.platform === 'win32' ? '، و DPAPI حقيقي: السر غير مقروء على القرص ويُفك لصاحبه' : ''}، ورفض الاسم الغريب) والتوقيع (JSON قانوني، و ECDSA P-256 بـ r||s، والتعديل والمفتاح الآخر والتالف تُرفض) بنجاح.`);

    // ===================== 2. سجل الجهاز الموثوق =====================
    const rec: TrustRecord = { id: `id-a--${s1.fingerprint}`, deviceId: 'id-a', deviceName: 'Asus', platform: 'win32', publicKey: s1.publicKey, keyFingerprint: s1.fingerprint, approvedAt: '2026-12-12T10:00:00.000Z' };
    assert.equal(validateTrustValue(rec).id, rec.id);
    assert.throws(() => validateTrustValue({ ...rec, keyFingerprint: '0'.repeat(16), id: 'id-a--' + '0'.repeat(16) }), /بصمة/, 'بصمة لا تطابق المفتاح');
    assert.throws(() => validateTrustValue({ ...rec, id: `id-b--${s1.fingerprint}` }), /معرّف/, 'معرّف لجهاز آخر');
    assert.equal(publicKeyFingerprint(rec.publicKey), rec.keyFingerprint);
    const r1 = { ...rec, revokedAt: '2026-12-12T11:00:00.000Z', revokedFrom: 'Mac' };
    const r2 = { ...rec, revokedAt: '2026-12-12T10:30:00.000Z', revokedFrom: 'Desk' };
    assert.deepEqual(mergeTrust(rec, r1), mergeTrust(r1, rec), 'متماثل');
    assert.equal(mergeTrust(rec, r1)?.revokedAt, r1.revokedAt, 'الإلغاء يبقى');
    assert.deepEqual([mergeTrust(r1, r2)?.revokedAt, mergeTrust(r1, r2)?.revokedFrom], [r2.revokedAt, 'Desk'], 'الأقدم إلغاءً');
    assert.equal(mergeTrust(rec, { ...rec, publicKey: createDeviceSigner('id-x', ks).publicKey }), null, 'مفتاحان للمعرّف نفسه ← لا دمج');
    passedChecks.push('اختبار سجل الجهاز الموثوق (البصمة والمعرّف يُتحقق منهما، والدمج متماثل والإلغاء يبقى بأقدم وقت، ومفتاحان مختلفان لا يُدمجان) بنجاح.');

    // ===================== 3. الاعتماد بين جهازين عبر المزامنة =====================
    assert.ok(MIN_SYNC_APP_VERSION >= '5.1.0', 'الحد الأدنى 5.1.0 على الأقل: نوع device: يرفضه كود 5.0.x');
    const syncRoot = path.join(base, 'Drive', 'Second-Brain-Sync');
    fs.mkdirSync(syncRoot, { recursive: true });
    const seed = path.join(base, 'seed', 'vault.aes256.json');
    fs.mkdirSync(path.dirname(seed), { recursive: true });
    createVault(PASS, seed);
    const A = makeDevice(base, 'Asus', syncRoot, seed);
    const B = makeDevice(base, 'Mac', syncRoot, seed);
    const vA = unlockVault(PASS, A.vaultFile);
    const vB = unlockVault(PASS, B.vaultFile);
    let clock = Date.parse('2026-12-12T12:00:00.000Z');
    const cycle = (c: SyncContext, v: typeof vA) => runSyncCycle(c, v, { now: (clock += 1000) });
    cycle(A, vA);
    cycle(B, vB);
    assert.throws(() => enrollThisDevice(A, null), /كلمة المرور الرئيسية/, 'بلا جلسة ← مرفوض');
    assert.throws(() => enrollThisDevice(A, { dataKey: Buffer.alloc(0), unlockedBy: 'wife_emergency' }), /كلمة المرور الرئيسية/, 'فتح العائلة ← مرفوض');
    const eA = enrollThisDevice(A, vA);
    assert.ok(eA.created && thisDeviceSigner(A), 'اعتُمد Asus ومفتاحه في المخزن');
    assert.equal(enrollThisDevice(A, vA).created, false, 'مرة ثانية ← لا شيء');
    const eB = enrollThisDevice(B, vB);
    cycle(A, vA);
    cycle(B, vB);
    cycle(A, vA);
    assert.deepEqual(readTrust(A).map((t) => t.deviceId).sort(), ['id-asus', 'id-mac'], 'Asus يعرف الماك');
    assert.deepEqual(readTrust(B).map((t) => t.deviceId).sort(), ['id-asus', 'id-mac'], 'والماك يعرف Asus');
    // مفتاح ضاع (تغيّر حساب Windows مثلاً) ← اعتماد جديد يلغي القديم
    deleteDeviceSigner(B.device.deviceId, path.join(B.dataDir, 'keystore'));
    assert.equal(thisDeviceSigner(B), null, 'بلا مفتاح ← غير قادر على التوقيع');
    const eB2 = enrollThisDevice(B, vB);
    assert.ok(eB2.created && eB2.record.id !== eB.record.id, 'سجل جديد بمفتاح جديد');
    assert.ok(readTrust(B).find((t) => t.id === eB.record.id)?.revokedAt, 'والقديم أُلغي');
    cycle(B, vB);
    cycle(A, vA);
    assert.ok(readTrust(A).find((t) => t.id === eB.record.id)?.revokedAt, 'الإلغاء وصل إلى Asus');
    passedChecks.push('اختبار الاعتماد (بجلسة القائد وحدها لا العائلة، ومرة ثانية لا شيء، ويتزامن إلى الجهاز الآخر، ومفتاح ضائع يُستبدل بسجل جديد ويُلغى القديم على الجهازين) بنجاح.');

    // ===================== 4. الأوامر الموقّعة =====================
    const ran: string[] = [];
    const handlers = {
      measure: async () => (ran.push('measure'), { ok: true, messageAr: 'قيس' }),
      sync: async () => (ran.push('sync'), { ok: true, messageAr: 'زومن' }),
    };
    const cmd = sendCommandTo(A, vA, B.device.deviceId, 'measure');
    const cmdFile = path.join(syncRoot, 'commands', B.device.deviceId, `${cmd.id}.json`);
    const copy = fs.readFileSync(cmdFile, 'utf-8');
    assert.ok(!copy.includes('measure') && !copy.includes('id-asus'), 'الأمر مختوم: نوعه ومرسِله غير مقروءين على Drive');
    // الماك والخزنة مقفلة: يعمل بالنسخة المحلية لمفتاح المعرفة؟ لا نسخة هنا ← لا يُفك ويبقى
    let done = await processCommandsFor(B, null, handlers);
    assert.deepEqual([done.length, fs.existsSync(cmdFile)], [0, true], 'بلا مفتاح ← لا يُنفّذ ويبقى حتى يتوفر المفتاح');
    done = await processCommandsFor(B, vB, handlers);
    assert.deepEqual([done.length, done[0].ok, done[0].fromName, ran.join()], [1, true, 'Asus', 'measure'], 'نُفّذ مرة واحدة باسم مرسِله');
    assert.ok(!fs.existsSync(cmdFile), 'وحُذف ملفه');
    fs.writeFileSync(cmdFile, copy);
    done = await processCommandsFor(B, vB, handlers);
    assert.deepEqual([done[0].ok, /مكرر/.test(done[0].messageAr), ran.length], [false, true, 1], 'إعادة الملف نفسه ← مكرر مرفوض');
    assert.equal(commandLogOf(B)[0].ok, false, 'والسجل يحفظ الرفض');
    const ck = deriveCommandKey(deriveKnowledgeKey(vA.dataKey));
    const signerA = thisDeviceSigner(A)!;
    const trustB = readTrust(B);
    const old = sendDeviceCommand(syncRoot, signerA, ck, B.device.deviceId, 'sync', Date.now() - 6 * 60 * 1000);
    const read = (id: string) => JSON.parse(fs.readFileSync(path.join(syncRoot, 'commands', B.device.deviceId, `${id}.json`), 'utf-8'));
    assert.equal((checkCommandFile(read(old.id), ck, B.device.deviceId, trustB, {}, Date.now()) as { reason: string }).reason, 'expired', 'أقدم من 5 دقائق ← منتهٍ');
    const fut = sendDeviceCommand(syncRoot, signerA, ck, B.device.deviceId, 'sync', Date.now() + 10 * 60 * 1000);
    assert.equal((checkCommandFile(read(fut.id), ck, B.device.deviceId, trustB, {}, Date.now()) as { reason: string }).reason, 'future', 'من المستقبل ← مرفوض');
    const fresh = sendDeviceCommand(syncRoot, signerA, ck, B.device.deviceId, 'sync');
    assert.equal((checkCommandFile(read(fresh.id), ck, 'id-desk', trustB, {}, Date.now()) as { reason: string }).reason, 'wrong-target', 'موجّه لغيري');
    assert.equal((checkCommandFile(read(fresh.id), deriveCommandKey(crypto.randomBytes(32)), B.device.deviceId, trustB, {}, Date.now()) as { reason: string }).reason, 'unreadable', 'مفتاح آخر ← لا يُفك');
    // مزوّر: جهاز يعرف مفتاح المعرفة لكنه غير معتمد
    const rogue = createDeviceSigner('id-rogue', ks);
    const forged = sendDeviceCommand(syncRoot, rogue, ck, B.device.deviceId, 'sync');
    assert.equal((checkCommandFile(read(forged.id), ck, B.device.deviceId, trustB, {}, Date.now()) as { reason: string }).reason, 'untrusted', 'غير معتمد ← مرفوض');
    // توقيع Asus على أمر عُدّل نوعه
    const imp = { ...rogue, deviceId: signerA.deviceId, sign: rogue.sign };
    const tampered = sendDeviceCommand(syncRoot, imp, ck, B.device.deviceId, 'sync');
    assert.equal((checkCommandFile(read(tampered.id), ck, B.device.deviceId, trustB, {}, Date.now()) as { reason: string }).reason, 'bad-signature', 'انتحال معرّف جهاز معتمد بمفتاح آخر ← توقيع خاطئ');
    done = await processCommandsFor(B, vB, handlers);
    assert.deepEqual([done.filter((d) => d.ok).length, ran.join()], [1, 'measure,sync'], 'من الخمسة المكتوبة نُفّذ الصالح وحده');
    assert.equal(fs.readdirSync(path.join(syncRoot, 'commands', B.device.deviceId)).length, 0, 'وكل الملفات عولجت');
    // الإلغاء: Asus يلغي... بل الماك يلغي Asus ← أوامر Asus مرفوضة
    revokeDevice(B, eA.record.id);
    sendDeviceCommand(syncRoot, signerA, ck, B.device.deviceId, 'measure');
    done = await processCommandsFor(B, vB, handlers);
    assert.deepEqual([done[0].ok, /غير معتمد/.test(done[0].messageAr)], [false, true], 'جهاز أُلغي اعتماده ← أوامره مرفوضة');
    assert.throws(() => sendCommandTo(B, vB, A.device.deviceId, 'measure'), /غير معتمد/, 'ولا تُرسل إليه أوامر');
    passedChecks.push('اختبار الأوامر الموقّعة (مختومة على Drive، وبلا مفتاح تبقى، وتُنفّذ مرة واحدة، وتُرفض المكررة والمنتهية والمستقبلية والموجّهة لغيرها والمختومة بمفتاح آخر وغير المعتمدة والمنتحلة والملغاة، والسجل يحفظ النتيجة) بنجاح.');

    // ===================== 5. قناة الجسر والخزنة مقفلة =====================
    const bk = deriveBridgeKey(deriveKnowledgeKey(vA.dataKey));
    const bdir = (c: SyncContext) => path.join(c.dataDir, 'agent-bridge');
    const sdir = (c: SyncContext) => path.join(c.dataDir, 'devices');
    // إلغاء الماك لـ Asus (في 4) يصل إلى Asus، فيُعتمد من جديد بمفتاح جديد، ويصل ذلك إلى الماك
    cycle(B, vB);
    cycle(A, vA);
    assert.equal(thisDeviceSigner(A), null, 'الإلغاء وصل إلى Asus: لم يعد يوقّع');
    const eA2 = enrollThisDevice(A, vA);
    assert.ok(eA2.created, 'اعتماد جديد');
    cycle(A, vA);
    cycle(B, vB);
    assert.ok(readTrust(B).some((t) => t.id === eA2.record.id && !t.revokedAt), 'الاعتماد الجديد وصل');
    saveAgent(bk, { id: 'claude-laptop', nameAr: 'Claude', harness: 'claude-code', capability: 'write', expectedClient: 'claude-code' }, bdir(A), new Date());
    saveAgent(bk, { id: 'antigravity', nameAr: 'Antigravity', harness: 'antigravity', capability: 'write', expectedClient: 'antigravity-client' }, bdir(A), new Date());
    const t = createThread(bk, { projectId: 'p1', title: 'خيط والخزنة مقفلة', lead: 'claude-laptop', supervisor: null, executors: ['antigravity'], mode: 'A', charter: 'ضوابط' }, bdir(A), new Date());
    // الخزنة مقفلة على الجهازين: القناة تعمل بالخزنة (هنا نمرر الخزنة لأن لا نسخة محلية في المحاكاة)
    const lockedA = { dataKey: vA.dataKey, unlockedBy: 'commander' };
    assert.equal(runBridgeLive(A, lockedA).published, true, 'نُشر جسر Asus');
    assert.equal(publishBridgeLive(syncRoot, thisDeviceSigner(A)!, bk, bdir(A), sdir(A)), false, 'بلا تغيير ← لا نشر');
    const liveRaw = fs.readFileSync(path.join(syncRoot, 'bridge-live', `${A.device.deviceId}.json`), 'utf-8');
    assert.ok(!liveRaw.includes('خيط') && !liveRaw.includes('claude-laptop'), 'القناة مختومة');
    const appliedB = runBridgeLive(B, { dataKey: vB.dataKey, unlockedBy: 'commander' }).applied!;
    assert.ok(appliedB.devices === 1 && appliedB.written >= 2, 'الماك دمج الوكيل والخيط وضوابطه');
    assert.ok(readBridge(bk, bdir(B)).threads.has(t.id), 'الخيط على الماك قبل أي مزامنة عادية');
    assert.equal(applyBridgeLive(syncRoot, B.device.deviceId, bk, readTrust(B), bdir(B), sdir(B)).devices, 0, 'الملف نفسه ← يُتخطى');
    // جهاز ملغى ← قناته مرفوضة
    revokeDevice(B, eA2.record.id);
    fs.writeFileSync(path.join(sdir(B), 'bridge-live-seen.json'), '{}');
    const rej = applyBridgeLive(syncRoot, B.device.deviceId, bk, readTrust(B), bdir(B), sdir(B));
    assert.deepEqual([rej.devices, rej.rejected.length], [0, 1], 'جهاز أُلغي اعتماده ← قناته مرفوضة');
    // المزامنة العادية بعدها بلا تعارض
    cycle(B, vB);
    cycle(A, vA);
    cycle(B, vB);
    assert.equal(listConflicts(A, vA.dataKey).length + listConflicts(B, vB.dataKey).length, 0, 'المزامنة العادية بعد القناة بلا تعارض');
    passedChecks.push('اختبار قناة الجسر والخزنة مقفلة (مختومة على Drive، وتُنشر عند التغيّر فقط، والماك يدمج الوكيل والخيط والضوابط قبل أي مزامنة عادية، والملف نفسه يُتخطى، والجهاز الملغى مرفوض، والمزامنة العادية بعدها بلا تعارض) بنجاح.');

    // ===================== 6. المسارات =====================
    const routes = getDeviceRoutes();
    assert.deepEqual(
      routes.map((r) => `${r.method} ${r.path}`),
      ['GET /api/devices', 'POST /api/devices/measure', 'POST /api/devices/enroll', 'POST /api/devices/revoke', 'POST /api/devices/command']
    );
    assert.ok(routes.every((r) => r.requiresSession && r.commanderOnly), 'كلها بجلسة القائد');
    const src = fs.readFileSync(path.join(getSystemRootDir(), 'src', 'features', 'dashboard-app', 'routes', 'device-routes.ts'), 'utf-8');
    for (const p of ['enroll', 'revoke']) {
      const i = src.indexOf(`'/api/devices/${p}'`);
      const next = src.indexOf("path: '", i + 10);
      const block = src.slice(i, next < 0 ? undefined : next);
      assert.match(block, /assertSettingsAuth\(session\)/, `«${p}» يطلب كلمة المرور الرئيسية`);
    }
    passedChecks.push('اختبار مسارات الاعتماد (خمسة بجلسة القائد، والاعتماد والإلغاء بكلمة المرور الرئيسية) بنجاح.');
  } finally {
    if (prevBackend === undefined) delete process.env.SECOND_BRAIN_KEYSTORE;
    else process.env.SECOND_BRAIN_KEYSTORE = prevBackend;
    fs.rmSync(base, { recursive: true, force: true });
  }
  return passedChecks;
}
