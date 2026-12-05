/**
 * ============================================================================
 * الملف: tests/42-inbox-attachments.test.ts
 * القسم: Tests (الاختبارات الدائمة الموثقة — القانون الثامن)
 * Hint بالعربي: اختبارات مرفقات الوارد والتسجيل الصوتي (المرحلة 3.5، الإصدار 4.5.1، docs/12 القسم 3.5):
 *               - الختم: AES-256-GCM بالمعرّف بيانات مصاحبة (لا يُبدَّل ملف بآخر)، وكشف التلاعب، والحد 25MB.
 *               - الإلقاء: ملف وتسجيل (الاسم بلا مسار، والنوع منقّى، والتسجيل صوت فقط)، والاقتراح، والحذف يحذف المرفق.
 *               - الاعتماد بمرفق، والنسخ، والمزامنة بين جهازين (البايتات نفسها)، وحماية العرض (الصور والصوت وحدها داخل الصفحة،
 *                 و sandbox و nosniff، وما سواها تنزيل)، وحدّ الجسم لمسار الرفع وحده.
 * ============================================================================
 */

import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { AddressInfo } from 'node:net';
import { loadSystemConfig } from '../src/core/config-manager.ts';
import { startSecondBrainDesktopServer } from '../src/features/dashboard-app/desktop-server.ts';
import { resetSessionStateForTests } from '../src/features/dashboard-app/session-manager.ts';
import { createEncryptedSystemBackup, isExpectedBackupEntry, openEncryptedBackup } from '../src/features/family-emergency/backup-service.ts';
import { MAX_ATTACHMENT_BYTES, listBlobFiles, openBlob, readBlob, sealBlob, writeBlob, writeSealedBlob } from '../src/features/inbox/inbox-blobs.ts';
import { captureAttachment, deleteInbox, fileInbox, updateInboxText } from '../src/features/inbox/inbox-service.ts';
import { validateInbox } from '../src/features/inbox/inbox-types.ts';
import { deriveKnowledgeKey } from '../src/features/knowledge/knowledge-store.ts';
import { compareSemver, MIN_SYNC_APP_VERSION, runSyncCycle } from '../src/features/sync/multi-writer-sync.ts';
import type { SyncContext } from '../src/features/sync/sync-context.ts';
import { deriveTaskKey, readTasks, resolveTasksDir } from '../src/features/tasks/task-store.ts';
import { createVault, unlockVault } from '../src/features/vault/vault-manager.ts';
import { postJson, rawRequest } from './06-security.test.ts';
import { ensureTestVault, writeFixtureFile } from './test-environment.ts';

const PASS = 'Inbox-Blob-Test-Pass-01';
const TODAY = '2026-12-05';
const P = [{ id: 'shop', name: 'متجر الورد' }];
const PNG = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex');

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
  fs.mkdirSync(ctx.obsidianDir, { recursive: true });
  return ctx;
}

/**
 * Hint بالعربي: دالة تشغيل اختبارات مرفقات الوارد وإرجاع نتائج الفحص.
 */
export async function runInboxAttachmentTests(): Promise<string[]> {
  const passedChecks: string[] = [];
  const base = path.join(loadSystemConfig().paths.rootDir, 'inbox-blob-sim');
  fs.mkdirSync(base, { recursive: true });
  resetSessionStateForTests();
  try {
    const real = ensureTestVault();
    const kk = deriveKnowledgeKey(unlockVault(real.masterPassword).dataKey);
    const tk = deriveTaskKey(kk);
    const now = new Date('2026-12-05T10:00:00.000Z');

    // ===================== 1. الختم =====================
    const dir = path.join(base, 'b1');
    const plain = Buffer.from('محتوى مرفق سري جداً', 'utf8');
    const id = writeBlob(tk, plain, dir);
    const file = listBlobFiles(dir)[0];
    assert.equal(file.id, id);
    assert.ok(!fs.readFileSync(file.file).includes(Buffer.from('محتوى مرفق')), 'لا نص مقروء في الملف');
    assert.deepEqual(readBlob(tk, id, dir), plain);
    const sealed = fs.readFileSync(file.file);
    assert.throws(() => openBlob(tk, 'AT-0000000000000000', sealed), 'المعرّف بيانات مصاحبة: لا يُفتح تحت معرّف آخر');
    const tampered = Buffer.from(sealed);
    tampered[tampered.length - 1] ^= 1;
    assert.throws(() => openBlob(tk, id, tampered), 'التلاعب يُكشف');
    assert.throws(() => openBlob(kk, id, sealed), 'ومفتاح المعرفة لا يفتحه');
    assert.throws(() => writeSealedBlob(tk, 'AT-1111111111111111', sealed, dir), 'ولا يُكتب بالمزامنة تحت معرّف آخر');
    assert.throws(() => writeBlob(tk, Buffer.alloc(MAX_ATTACHMENT_BYTES + 1), dir), /25MB/);
    assert.throws(() => writeBlob(tk, Buffer.alloc(0), dir), /فارغ/);
    assert.notDeepEqual(sealBlob(tk, id, plain), sealBlob(tk, id, plain), 'IV عشوائي');
    passedChecks.push('اختبار ختم المرفقات (لا نص مقروء، والفتح بالمعرّف نفسه وحده، وكشف التلاعب، ولا يفتحه مفتاح المعرفة، والمزامنة لا تكتبه تحت معرّف آخر، والحد 25MB، والفارغ مرفوض، و IV عشوائي) بنجاح.');

    // ===================== 2. الإلقاء =====================
    const cap = (input: Parameters<typeof captureAttachment>[1]) => captureAttachment(tk, input, P, dir, now, TODAY);
    const f1 = cap({ kind: 'file', name: String.raw`C:\Users\x\عقد<1>.pdf`, mime: 'Application/PDF', data: Buffer.from('%PDF-1.4 test') });
    assert.deepEqual([f1.kind, f1.attachment?.name, f1.attachment?.mime, f1.suggestion.type, f1.suggestion.title], ['file', 'عقد_1_.pdf', 'application/pdf', 'note', 'عقد_1_'], 'الاسم بلا مسار ورموز، والنوع منقّى، والاقتراح ملاحظة باسمه');
    const v1 = cap({ kind: 'voice', mime: 'audio/webm;codecs=opus', data: Buffer.from('OggS-fake'), durationSec: 75 });
    assert.deepEqual([v1.kind, v1.attachment?.mime, v1.attachment?.durationSec, v1.suggestion.title], ['voice', 'audio/webm', 75, '🎙️ تسجيل صوتي (1:15 د)']);
    assert.match(v1.attachment!.name, /^تسجيل-.+\.webm$/);
    assert.match(cap({ kind: 'voice', mime: 'audio/mp4', data: Buffer.from('m4a') }).attachment!.name, /\.m4a$/, 'تسجيل Safari بامتداده');
    assert.match(v1.suggestion.reasonAr, /التحويل إلى نص/);
    assert.throws(() => cap({ kind: 'voice', mime: 'text/html', data: Buffer.from('<b>') }), /صوتاً/);
    assert.throws(() => cap({ kind: 'link', data: Buffer.from('x') }), /ملف أو تسجيل/);
    assert.equal(cap({ kind: 'file', name: 'x.bin', mime: '<script>', data: Buffer.from('x') }).attachment!.mime, 'application/octet-stream', 'نوع غير صالح يصير تنزيلاً عاماً');
    const withText = cap({ kind: 'file', name: 'فاتورة.pdf', mime: 'application/pdf', data: Buffer.from('x'), text: 'ذكّرني بدفع هذه الفاتورة غداً' });
    assert.deepEqual([withText.suggestion.type, withText.suggestion.due], ['task', '2026-12-06'], 'النص المرافق يُصنَّف');
    const edited = updateInboxText(tk, v1.id, 'لازم أراجع عقد متجر الورد', P, dir, now, TODAY);
    assert.deepEqual([edited.kind, edited.suggestion.type, edited.suggestion.projectId], ['voice', 'task', 'shop'], 'كتابة ما في التسجيل تعيد التصنيف ويبقى تسجيلاً');
    assert.throws(() => validateInbox({ ...f1, kind: 'text' }), /وحدهما بمرفق/);
    assert.throws(() => validateInbox({ ...f1, attachment: null }), /وحدهما بمرفق/);
    const blobId = f1.attachment!.id;
    assert.equal(deleteInbox(tk, f1.id, dir), true);
    assert.ok(!listBlobFiles(dir).some((b) => b.id === blobId), 'حذف العنصر يحذف مرفقه');
    passedChecks.push('اختبار إلقاء المرفقات (الاسم بلا مسار ولا رموز، والنوع منقّى، والتسجيل بمدته وامتداد نوعه وسبب «التحويل إلى نص»، والتسجيل صوت فقط، والنص المرافق يُصنَّف، والتعديل يبقيه تسجيلاً، والعنصر بمرفق ملف أو تسجيل وحدهما، والحذف يحذف المرفق) بنجاح.');

    // ===================== 3. الاعتماد والنسخ =====================
    const kdir = path.join(base, 'k1');
    const filed = fileInbox(tk, kk, withText.id, {}, { tasks: dir, knowledge: kdir }, now, TODAY);
    assert.match(readTasks(tk, dir).tasks.get(filed.ref)!.notes, /📎 مرفق في الوارد: فاتورة\.pdf/, 'المهمة تذكر المرفق');
    assert.ok(readBlob(tk, withText.attachment!.id, dir).length, 'والمرفق باقٍ في الوارد بعد الاعتماد');
    const realDir = resolveTasksDir();
    captureAttachment(tk, { kind: 'file', name: 'نسخة.txt', mime: 'text/plain', data: Buffer.from('backup me') }, P, realDir, now, TODAY);
    assert.ok(isExpectedBackupEntry('Second-Brain-System/data/tasks/blobs/AT-0123456789abcdef.bin'), 'المرفقات في النسخة');
    assert.equal(isExpectedBackupEntry('Second-Brain-System/data/tasks/blobs/evil.exe'), false);
    const full = openEncryptedBackup(createEncryptedSystemBackup(unlockVault(real.masterPassword), { outputDir: path.join(base, 'backups'), extraOutputDir: '' }).backupFilePath, real.masterPassword);
    assert.equal(Object.keys(full.filesMap).filter((k) => k.includes('/data/tasks/blobs/')).length, 1, 'المرفق في النسخة الكاملة');
    const fam = openEncryptedBackup(createEncryptedSystemBackup(unlockVault(real.masterPassword), { outputDir: path.join(base, 'backups2'), extraOutputDir: '' }).backupFilePath, real.emergencyKey);
    assert.ok(!Object.keys(fam.filesMap).some((k) => k.includes('/data/tasks/')), 'ولا شيء منه في الجزء العائلي');
    fs.rmSync(realDir, { recursive: true, force: true });
    passedChecks.push('اختبار اعتماد المرفقات ونسخها (المهمة تذكر المرفق، والمرفق يبقى في الوارد، والنسخة الكاملة تحمله والعائلية لا، ومسار الاستعادة المسموح وحده) بنجاح.');

    // ===================== 4. المزامنة بين جهازين =====================
    assert.ok(compareSemver(MIN_SYNC_APP_VERSION, '4.5.1') >= 0, 'الحد الأدنى للمزامنة 4.5.1 (task:blob وعنصرا الملف والتسجيل)');
    const syncRoot = path.join(base, 'Drive', 'Second-Brain-Sync');
    fs.mkdirSync(syncRoot, { recursive: true });
    const seed = path.join(base, 'seed', 'vault.aes256.json');
    fs.mkdirSync(path.dirname(seed), { recursive: true });
    createVault(PASS, seed);
    const A = makeSyncDevice(base, 'Asus', syncRoot, seed);
    const B = makeSyncDevice(base, 'Mac', syncRoot, seed);
    const vA = unlockVault(PASS, A.vaultFile);
    const vB = unlockVault(PASS, B.vaultFile);
    const tkS = deriveTaskKey(deriveKnowledgeKey(vA.dataKey));
    let clock = Date.parse('2026-12-05T12:00:00.000Z');
    const cycle = (ctx: SyncContext, v: typeof vA) => runSyncCycle(ctx, v, { now: (clock += 1000) });
    cycle(A, vA);
    cycle(B, vB);
    const dA = path.join(A.dataDir, 'tasks');
    const dB = path.join(B.dataDir, 'tasks');
    const big = Buffer.alloc(300 * 1024, 7);
    const shared = captureAttachment(tkS, { kind: 'voice', mime: 'audio/webm', data: big, durationSec: 12 }, P, dA, now, TODAY);
    cycle(A, vA);
    cycle(B, vB);
    const onB = readTasks(tkS, dB).inbox.get(shared.id);
    assert.equal(onB?.kind, 'voice', 'التسجيل وصل إلى الماك');
    assert.deepEqual(readBlob(tkS, shared.attachment!.id, dB), big, 'وبايتاته كاملة');
    assert.deepEqual(fs.readFileSync(listBlobFiles(dB)[0].file), fs.readFileSync(listBlobFiles(dA)[0].file), 'والملف المختوم نفسه حرفياً (لا إعادة ختم)');
    deleteInbox(tkS, shared.id, dB);
    cycle(B, vB);
    cycle(A, vA);
    assert.equal(readTasks(tkS, dA).inbox.has(shared.id), false, 'الحذف على الماك وصل');
    assert.equal(listBlobFiles(dA).length, 0, 'ومرفقه حُذف على اللابتوب');
    passedChecks.push('اختبار مزامنة المرفقات بين جهازين (الحد الأدنى 4.5.1، والتسجيل يصل ببايتاته كاملة والملف المختوم نفسه حرفياً، والحذف يصل ويحذف المرفق) بنجاح.');

    // ===================== 5. المسارات وحماية العرض =====================
    const server = await startSecondBrainDesktopServer(0);
    const port = (server.address() as AddressInfo).port;
    try {
      const famCookie = String((await postJson(port, '/api/vault/unlock', { key: real.emergencyKey })).headers['set-cookie'] ?? '').split(';')[0];
      assert.equal((await postJson(port, '/api/inbox/upload', { kind: 'file', name: 'a.txt', mime: 'text/plain', dataBase64: 'YQ==' }, famCookie)).status, 403, 'العائلة لا ترفع');
      resetSessionStateForTests();
      assert.equal((await postJson(port, '/api/inbox/upload', { kind: 'file', name: 'a.txt', mime: 'text/plain', dataBase64: 'YQ==' })).status, 401);
      const cookie = String((await postJson(port, '/api/vault/unlock', { key: real.masterPassword })).headers['set-cookie'] ?? '').split(';')[0];
      const up = async (name: string, mime: string, data: Buffer, kind = 'file') => postJson(port, '/api/inbox/upload', { kind, name, mime, dataBase64: data.toString('base64') }, cookie);
      assert.equal((await postJson(port, '/api/inbox/upload', { kind: 'file', name: 'a', mime: 'text/plain', dataBase64: 'not base64!' }, cookie)).status, 400);
      const png = await up('صورة.png', 'image/png', PNG);
      assert.equal(png.status, 200, png.body);
      assert.match(JSON.parse(png.body).messageAr, /صورة\.png/);
      const pngId = JSON.parse(png.body).item.id as string;
      const get = (q: string) => rawRequest(port, { path: '/api/inbox/attachment?' + q, headers: { Cookie: cookie } });
      const img = await get('id=' + pngId);
      assert.equal(img.status, 200);
      assert.equal(img.headers['content-type'], 'image/png', 'الصورة تُعرض داخل الصفحة');
      assert.match(String(img.headers['content-disposition']), /^inline; filename="____\.png"; filename\*=UTF-8''%D8%B5%D9%88%D8%B1%D8%A9\.png$/, 'والاسم العربي مرمّز');
      assert.match(String(img.headers['content-security-policy']), /sandbox/, 'بسياسة sandbox');
      assert.equal(img.headers['x-content-type-options'], 'nosniff');
      const dl = await get('id=' + pngId + '&download=1');
      assert.match(String(dl.headers['content-disposition']), /^attachment;/, '«تنزيل» يجبر التنزيل');
      const html = await up('x.html', 'text/html', Buffer.from('<script>alert(1)</script>'));
      const h1 = await get('id=' + (JSON.parse(html.body).item.id as string));
      assert.equal(h1.headers['content-type'], 'application/octet-stream', 'HTML المرفوع لا يُعرض أبداً');
      assert.match(String(h1.headers['content-disposition']), /^attachment;/);
      const svg = await up('x.svg', 'image/svg+xml', Buffer.from('<svg onload="alert(1)"/>'));
      assert.equal((await get('id=' + (JSON.parse(svg.body).item.id as string))).headers['content-type'], 'application/octet-stream', 'ولا SVG');
      assert.equal((await get('id=../x')).status, 400);
      assert.equal((await rawRequest(port, { path: '/api/inbox/attachment?id=' + pngId })).status, 401, 'بلا جلسة لا مرفق');
      const voice = await up('', 'audio/webm', Buffer.from('fake-webm'), 'voice');
      assert.match(JSON.parse(voice.body).messageAr, /التحويل إلى نص/);
      const state = JSON.parse((await rawRequest(port, { path: '/api/inbox/state', headers: { Cookie: cookie } })).body) as { attachments: { count: number; bytes: number }; maxAttachmentBytes: number };
      assert.equal(state.attachments.count, 4);
      assert.equal(state.maxAttachmentBytes, MAX_ATTACHMENT_BYTES);
      // حدّ الجسم الأكبر لمسار الرفع وحده: المسارات الأخرى باقية على 1MB
      assert.equal((await postJson(port, '/api/inbox/capture', { text: 'x'.repeat(1_200_000) }, cookie)).status, 413, 'الإلقاء النصي على حد 1MB');
      const twoMb = await up('two.bin', 'application/octet-stream', Buffer.alloc(2 * 1024 * 1024, 1));
      assert.equal(twoMb.status, 200, 'والرفع يقبل ما فوق 1MB');
    } finally {
      resetSessionStateForTests();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
    passedChecks.push('اختبار مسارات المرفقات وحماية العرض (العائلة 403 وبلا جلسة 401، و base64 غير صالح مرفوض، والصورة داخل الصفحة بسياسة sandbox و nosniff واسم عربي مرمّز، و«تنزيل» يجبر التنزيل، و HTML و SVG المرفوعان تنزيل فقط، والتسجيل برسالته، وعدد المرفقات وحدّها في الحالة، وحد الجسم الأكبر للرفع وحده) بنجاح.');
  } finally {
    resetSessionStateForTests();
    fs.rmSync(base, { recursive: true, force: true });
    fs.rmSync(resolveTasksDir(), { recursive: true, force: true });
  }
  return passedChecks;
}
