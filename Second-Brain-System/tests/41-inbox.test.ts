/**
 * ============================================================================
 * الملف: tests/41-inbox.test.ts
 * القسم: Tests (الاختبارات الدائمة الموثقة — القانون الثامن)
 * Hint بالعربي: اختبارات صندوق الوارد الذكي (المرحلة 3.5، الإصدار 4.5.0، docs/12 القسم 3.5):
 *               - التصنيف المحلي: قرار، وفكرة مشروع، ومهمة (نيّة، أو موعد، أو فعل عمل)، وملاحظة، والرابط، والمشروع بحروفه المتصلة.
 *               - الإلقاء والتحقق (الرابط http/https وحده، والأسرار تُحذف)، والتعديل وإعادة التصنيف، والتجاهل والاسترجاع والحذف.
 *               - الاعتماد: مهمة (بالموعد والمشروع والنص في ملاحظاتها)، أو عقدة معرفة (قرار، أو مشروع، أو حقيقة)، ولا اعتماد مرتين.
 *               - التشفير والنسخ، والمزامنة بين جهازين، والمسارات للقائد وحده.
 * ============================================================================
 */

import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { AddressInfo } from 'node:net';
import { loadSystemConfig, registerWatchedProject } from '../src/core/config-manager.ts';
import { startSecondBrainDesktopServer } from '../src/features/dashboard-app/desktop-server.ts';
import { resetSessionStateForTests } from '../src/features/dashboard-app/session-manager.ts';
import { isExpectedBackupEntry } from '../src/features/family-emergency/backup-service.ts';
import { classifyInbox } from '../src/features/inbox/inbox-classify.ts';
import { captureInbox, deleteInbox, dismissInbox, fileInbox, inboxNewCount, restoreInbox, updateInboxText } from '../src/features/inbox/inbox-service.ts';
import { deriveKnowledgeKey, readKnowledgeGraph } from '../src/features/knowledge/knowledge-store.ts';
import { compareSemver, MIN_SYNC_APP_VERSION, runSyncCycle } from '../src/features/sync/multi-writer-sync.ts';
import type { SyncContext } from '../src/features/sync/sync-context.ts';
import { deriveTaskKey, listTaskFiles, readTasks, resolveTasksDir } from '../src/features/tasks/task-store.ts';
import { createVault, unlockVault } from '../src/features/vault/vault-manager.ts';
import { postJson, rawRequest } from './06-security.test.ts';
import { ensureTestVault, writeFixtureFile } from './test-environment.ts';

const PASS = 'Inbox-Sync-Test-Pass-01';
const TODAY = '2026-12-05'; // سبت
const P = [
  { id: 'shop', name: 'متجر الورد' },
  { id: 'sb', name: 'Second Brain' },
];
const at = (iso: string) => new Date(iso);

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
 * Hint بالعربي: دالة تشغيل اختبارات صندوق الوارد وإرجاع نتائج الفحص.
 */
export async function runInboxTests(): Promise<string[]> {
  const passedChecks: string[] = [];
  const base = path.join(loadSystemConfig().paths.rootDir, 'inbox-sim');
  fs.mkdirSync(base, { recursive: true });
  resetSessionStateForTests();
  try {
    // ===================== 1. التصنيف المحلي =====================
    const C = (text: string, url: string | null = null) => classifyInbox({ text, url, today: TODAY, projects: P });
    assert.deepEqual([C('قررنا نعتمد Postgres لمتجر الورد').type, C('قررنا نعتمد Postgres لمتجر الورد').projectId], ['decision', 'shop'], 'قرار بمشروعه («لمتجر» بحرفها المتصل)');
    assert.equal(C('القرار: لا خوادم خارجية').title, 'لا خوادم خارجية');
    assert.deepEqual([C('فكرة مشروع: تطبيق لحجز المواعيد').type, C('فكرة مشروع: تطبيق لحجز المواعيد').title], ['project', 'تطبيق لحجز المواعيد']);
    assert.deepEqual([C('ذكّرني بدفع الفاتورة غداً').type, C('ذكّرني بدفع الفاتورة غداً').title, C('ذكّرني بدفع الفاتورة غداً').due], ['task', 'دفع الفاتورة', '2026-12-06'], 'نيّة صريحة');
    assert.deepEqual([C('تجديد النطاق الأحد').type, C('تجديد النطاق الأحد').due, C('تجديد النطاق الأحد').title], ['task', '2026-12-06', 'تجديد النطاق'], 'موعد');
    assert.equal(C('اتصل بأحمد بخصوص العقد').type, 'task', 'فعل عمل');
    assert.equal(C('الناس تحب الألوان الهادئة').type, 'note');
    assert.equal(C('كيف أربط Drive؟').type, 'note', 'السؤال ليس مهمة');
    assert.deepEqual([C('مقال عن التصميم https://example.com/post/1').type, C('مقال عن التصميم https://example.com/post/1').title], ['note', 'مقال عن التصميم'], 'الرابط بوصف ملاحظة، والرابط خارج العنوان');
    assert.equal(C('', 'https://www.github.com/x/y/').title, 'github.com/x/y', 'رابط بلا نص: عنوانه النطاق والمسار');
    assert.equal(C('ذكرني بمراجعة عقد متجر الورد https://example.com/c').type, 'task', 'النيّة تغلب الرابط');
    passedChecks.push('اختبار تصنيف الوارد المحلي (قرار بصيغته و«القرار:»، وفكرة مشروع، ومهمة بالنيّة أو الموعد أو فعل العمل، وملاحظة لما لا علامة فيه وللسؤال، والرابط بوصف أو بلا نص، والنيّة تغلب الرابط، والمشروع بحرفه المتصل) بنجاح.');

    // ===================== 2. الإلقاء والتعديل والتجاهل =====================
    const real = ensureTestVault();
    const kk = deriveKnowledgeKey(unlockVault(real.masterPassword).dataKey);
    const tk = deriveTaskKey(kk);
    const dir = path.join(base, 'i1');
    const kdir = path.join(base, 'k1');
    const dirs = { tasks: dir, knowledge: kdir };
    const now = at('2026-12-05T10:00:00.000Z');
    const cap = (text: string, url?: string) => captureInbox(tk, { text, url }, P, dir, now, TODAY);
    assert.throws(() => cap('   '), /اكتب فكرة/);
    assert.throws(() => cap('', 'javascript:alert(1)'), /http/);
    assert.throws(() => cap('', 'file:///C:/x'), /http/);
    const link = cap('https://example.com/a');
    assert.deepEqual([link.kind, link.text, link.url], ['link', '', 'https://example.com/a'], 'النص كله رابط ← عنصر رابط');
    const secret = 'sk-ant-' + 'a1B2c3D4e5F6g7H8i9J0kLmN';
    assert.ok(!cap('مفتاحي ' + secret).text.includes(secret), 'الأسرار تُحذف');
    const note = cap('الناس تحب الألوان الهادئة');
    assert.equal(note.suggestion.type, 'note');
    const edited = updateInboxText(tk, note.id, 'ذكّرني بشراء ألوان غداً', P, dir, now, TODAY);
    assert.deepEqual([edited.suggestion.type, edited.suggestion.due], ['task', '2026-12-06'], 'التعديل يعيد التصنيف');
    assert.equal(inboxNewCount(tk, dir), 3);
    dismissInbox(tk, link.id, dir, now);
    assert.equal(inboxNewCount(tk, dir), 2, 'المتجاهَل خارج العدد');
    assert.throws(() => dismissInbox(tk, link.id, dir, now), /الجديد وحده/);
    assert.throws(() => updateInboxText(tk, link.id, 'x', P, dir, now, TODAY), /الجديد وحده/);
    restoreInbox(tk, link.id, dir, now);
    assert.equal(inboxNewCount(tk, dir), 3, 'الاسترجاع يعيده');
    assert.throws(() => captureInbox(tk, { text: 'x'.repeat(5001) }, P, dir, now, TODAY), /أطول/);
    passedChecks.push('اختبار الإلقاء في الوارد (الفارغ مرفوض، والرابط http/https وحده، والنص الرابط عنصر رابط، والأسرار تُحذف، والتعديل يعيد التصنيف، والتجاهل والاسترجاع للجديد والمتجاهَل وحدهما، والعدد، وحد الطول) بنجاح.');

    // ===================== 3. الاعتماد =====================
    const t = fileInbox(tk, kk, edited.id, {}, dirs, now, TODAY);
    assert.equal(t.type, 'task', 'الافتراضي اقتراح التصنيف');
    const task = readTasks(tk, dir).tasks.get(t.ref)!;
    assert.deepEqual([task.title, task.due], ['شراء ألوان', '2026-12-06']);
    assert.match(task.notes, /ذكّرني بشراء ألوان غداً/, 'النص الأصلي في ملاحظات المهمة');
    assert.throws(() => fileInbox(tk, kk, edited.id, {}, dirs, now, TODAY), /من قبل/, 'لا اعتماد مرتين');
    const dec = cap('قررنا نعتمد Postgres لمتجر الورد');
    const d = fileInbox(tk, kk, dec.id, {}, dirs, now, TODAY);
    const graph = readKnowledgeGraph(kk, kdir);
    const node = graph.nodes.get(d.ref)!;
    assert.deepEqual([node.type, node.projectId, node.source, node.origin?.sourceRef], ['decision', 'shop', 'manual', `inbox:${dec.id}`], 'قرار في المعرفة بمشروعه ومصدره');
    const other = fileInbox(tk, kk, link.id, { type: 'project', title: 'فكرة: أداة روابط', projectId: null }, dirs, now, TODAY);
    const pnode = readKnowledgeGraph(kk, kdir).nodes.get(other.ref)!;
    assert.deepEqual([pnode.type, pnode.title], ['project', 'فكرة: أداة روابط'], 'القائد يغيّر النوع والعنوان');
    assert.match(pnode.body, /https:\/\/example\.com\/a/, 'والرابط في نصها');
    const asNote = cap('ملاحظة عابرة');
    const noteRef = fileInbox(tk, kk, asNote.id, {}, dirs, now, TODAY).ref;
    assert.equal(readKnowledgeGraph(kk, kdir).nodes.get(noteRef)!.type, 'fact', 'الملاحظة حقيقة في المعرفة');
    assert.throws(() => fileInbox(tk, kk, cap('x y z').id, { type: 'invoice' }, dirs, now, TODAY), /النوع/);
    const dis = cap('شيء يُتجاهل');
    dismissInbox(tk, dis.id, dir, now);
    assert.throws(() => fileInbox(tk, kk, dis.id, {}, dirs, now, TODAY), /استرجعه/);
    const filed = readTasks(tk, dir).inbox.get(dec.id)!;
    assert.deepEqual([filed.status, filed.filedAs?.ref, Boolean(filed.filedAt)], ['filed', d.ref, true]);
    assert.equal(deleteInbox(tk, dec.id, dir), true);
    assert.ok(readKnowledgeGraph(kk, kdir).nodes.has(d.ref), 'حذف العنصر لا يحذف ما صار إليه');
    passedChecks.push('اختبار اعتماد الوارد (مهمة بعنوانها وموعدها والنص الأصلي في ملاحظاتها، وقرار وفكرة مشروع وملاحظة عُقدَ معرفة بمشروعها ومصدرها وإشارتها، وتغيير النوع والعنوان، ولا اعتماد مرتين ولا لمتجاهَل ولا لنوع مجهول، والحذف يُبقي ما صار إليه) بنجاح.');

    // ===================== 4. التشفير والنسخ =====================
    const realDir = resolveTasksDir();
    captureInbox(tk, { text: 'فكرة سرية جداً للوارد' }, P, realDir, now, TODAY);
    const files = listTaskFiles(realDir).filter((f) => f.kind === 'inbox');
    assert.equal(files.length, 1);
    assert.match(path.relative(realDir, files[0].file).replace(/\\/g, '/'), /^inbox\/IN-[a-f0-9]{12}\.enc\.json$/);
    assert.ok(!fs.readFileSync(files[0].file, 'utf8').includes('فكرة سرية جداً'), 'لا نص مقروء');
    assert.ok(readTasks(kk, realDir).unreadable >= 1, 'ولا يفتحه مفتاح المعرفة');
    assert.ok(isExpectedBackupEntry('Second-Brain-System/data/tasks/inbox/IN-0123456789ab.enc.json'), 'الوارد في النسخة');
    assert.equal(isExpectedBackupEntry('Second-Brain-System/data/tasks/inbox/evil.cmd'), false);
    fs.rmSync(realDir, { recursive: true, force: true });
    passedChecks.push('اختبار تشفير الوارد ونسخه (ملف مختوم في tasks/inbox بلا نص مقروء ولا يفتحه مفتاح المعرفة، ومساره مسموح في النسخة وحده) بنجاح.');

    // ===================== 5. المزامنة بين جهازين =====================
    assert.ok(compareSemver(MIN_SYNC_APP_VERSION, '4.5.0') >= 0, 'الحد الأدنى للمزامنة 4.5.0 (نوع فرعي جديد task:inbox)');
    const syncRoot = path.join(base, 'Drive', 'Second-Brain-Sync');
    fs.mkdirSync(syncRoot, { recursive: true });
    const seed = path.join(base, 'seed', 'vault.aes256.json');
    fs.mkdirSync(path.dirname(seed), { recursive: true });
    createVault(PASS, seed);
    const A = makeSyncDevice(base, 'Asus', syncRoot, seed);
    const B = makeSyncDevice(base, 'Mac', syncRoot, seed);
    const vA = unlockVault(PASS, A.vaultFile);
    const vB = unlockVault(PASS, B.vaultFile);
    const kkS = deriveKnowledgeKey(vA.dataKey);
    const tkS = deriveTaskKey(kkS);
    let clock = Date.parse('2026-12-05T12:00:00.000Z');
    const cycle = (ctx: SyncContext, v: typeof vA) => runSyncCycle(ctx, v, { now: (clock += 1000) });
    cycle(A, vA);
    cycle(B, vB);
    const dA = path.join(A.dataDir, 'tasks');
    const dB = path.join(B.dataDir, 'tasks');
    const fromLaptop = captureInbox(tkS, { text: 'ذكّرني بتجديد النطاق غداً' }, P, dA, now, TODAY);
    cycle(A, vA);
    cycle(B, vB);
    assert.equal(readTasks(tkS, dB).inbox.get(fromLaptop.id)?.suggestion.type, 'task', 'ما أُلقي على اللابتوب وصل إلى الماك');
    const fr = fileInbox(tkS, kkS, fromLaptop.id, {}, { tasks: dB, knowledge: path.join(B.dataDir, 'knowledge') }, now, TODAY);
    cycle(B, vB);
    cycle(A, vA);
    const onA = readTasks(tkS, dA);
    assert.equal(onA.inbox.get(fromLaptop.id)?.status, 'filed', 'الاعتماد على الماك وصل');
    assert.equal(onA.tasks.get(fr.ref)?.title, 'تجديد النطاق', 'والمهمة التي صار إليها');
    passedChecks.push('اختبار مزامنة الوارد بين جهازين (الحد الأدنى 4.5.0، والإلقاء على جهاز يصل إلى الآخر، والاعتماد على الآخر يصل بمهمته) بنجاح.');

    // ===================== 6. المسارات =====================
    registerWatchedProject({ id: 'proj-in', name: 'مشروع الوارد', path: base, descriptionAr: '', wifeSummaryAr: '', monthlyIncome: '0', billingNotes: '' });
    const server = await startSecondBrainDesktopServer(0);
    const port = (server.address() as AddressInfo).port;
    try {
      const get = async (p: string, cookie?: string) => {
        const r = await rawRequest(port, { path: p, headers: cookie ? { Cookie: cookie } : {} });
        return { status: r.status, body: r.body ? JSON.parse(r.body) : null };
      };
      assert.equal((await get('/api/inbox/state')).status, 401);
      assert.equal((await postJson(port, '/api/inbox/capture', { text: 'x' })).status, 401);
      const famCookie = String((await postJson(port, '/api/vault/unlock', { key: real.emergencyKey })).headers['set-cookie'] ?? '').split(';')[0];
      assert.equal((await get('/api/inbox/state', famCookie)).status, 403, 'العائلة لا ترى الوارد');
      assert.equal((await postJson(port, '/api/inbox/capture', { text: 'x' }, famCookie)).status, 403);
      resetSessionStateForTests();
      const cookie = String((await postJson(port, '/api/vault/unlock', { key: real.masterPassword })).headers['set-cookie'] ?? '').split(';')[0];
      const c1 = await postJson(port, '/api/inbox/capture', { text: 'قررنا نعتمد العقد الجديد لمشروع الوارد' }, cookie);
      assert.equal(c1.status, 200, c1.body);
      assert.match(JSON.parse(c1.body).messageAr, /قرار/);
      const id = JSON.parse(c1.body).item.id as string;
      const st = (await get('/api/inbox/state', cookie)).body as { items: Array<{ id: string; projectName: string; typeAr: string }>; counts: { new: number }; types: unknown[] };
      const it = st.items.find((x) => x.id === id)!;
      assert.equal(it.projectName, 'مشروع الوارد');
      assert.equal(st.types.length, 4);
      assert.equal((await get('/api/inbox/count', cookie)).body.new, st.counts.new);
      assert.equal((await postJson(port, '/api/inbox/file', { id, projectId: 'nope' }, cookie)).status, 400, 'مشروع خارج الرادار');
      assert.equal((await postJson(port, '/api/inbox/file', { id, type: 'task', due: '2026-13-01' }, cookie)).status, 400, 'موعد غير صالح');
      const f = await postJson(port, '/api/inbox/file', { id, type: 'task', title: 'توقيع العقد', due: '2026-12-09', projectId: 'proj-in' }, cookie);
      assert.equal(f.status, 200, f.body);
      assert.match(JSON.parse(f.body).messageAr, /المهام/);
      const tasks = (await get('/api/tasks/state', cookie)).body as { groups: Array<{ tasks: Array<{ title: string; projectName: string }> }> };
      assert.ok(tasks.groups.flatMap((g) => g.tasks).some((x) => x.title === 'توقيع العقد' && x.projectName === 'مشروع الوارد'), 'المهمة في القسم');
      assert.equal((await postJson(port, '/api/inbox/file', { id }, cookie)).status, 400, 'لا اعتماد مرتين');
      assert.equal((await postJson(port, '/api/inbox/delete', { id: '../x' }, cookie)).status, 400);
      assert.equal((await postJson(port, '/api/inbox/delete', { id }, cookie)).status, 200);
      assert.equal((await postJson(port, '/api/inbox/delete', { id }, cookie)).status, 400, 'غير موجود');
    } finally {
      resetSessionStateForTests();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
    passedChecks.push('اختبار مسارات الوارد (بلا جلسة 401 والعائلة 403، والإلقاء برسالة الاقتراح، والحالة بالمشروع والأنواع، والعدد، ورفض مشروع خارج الرادار وموعد غير صالح، والاعتماد إلى مهمة بمشروعها تظهر في المهام، ولا اعتماد مرتين، والحذف ورفض المعرّف غير الصالح) بنجاح.');
  } finally {
    resetSessionStateForTests();
    fs.rmSync(base, { recursive: true, force: true });
    fs.rmSync(resolveTasksDir(), { recursive: true, force: true });
  }
  return passedChecks;
}
