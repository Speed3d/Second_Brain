/**
 * ============================================================================
 * الملف: tests/65-listener.test.ts
 * القسم: Tests (الاختبارات الدائمة الموثقة — القانون الثامن)
 * Hint بالعربي: مستمع «سندوسة» (6.0.0) بعامل وهمي وبلا ميكروفون: مطفأ حتى يشغّله القائد، والأحداث تصل للواجهة،
 *               والقفل (والخمول) يقتل العملية ويقطع الأحداث، والطلب لا يُكتب على القرص، ومنطق الحوار في Python.
 * ============================================================================
 */

import * as assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as http from 'node:http';
import type { AddressInfo } from 'node:net';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadSystemConfig } from '../src/core/config-manager.ts';
import { startSecondBrainDesktopServer } from '../src/features/dashboard-app/desktop-server.ts';
import { getAutoLockMs, getVaultSession, peekActiveVault, resetSessionStateForTests } from '../src/features/dashboard-app/session-manager.ts';
import { getListenStatus, setListenEnabled, type ListenStatus } from '../src/features/voice/listen-engine.ts';
import { resetTtsCache } from '../src/features/voice/tts-service.ts';
import { postJson, rawRequest } from './06-security.test.ts';
import { ensureTestVault, TEST_MASTER_PASSWORD, writeFixtureFile } from './test-environment.ts';

const SECRET_REQUEST = 'افتحي مشروع الياسمين السري';

/** عامل وهمي: يكتب رقم عمليته، ويقول ما يُكتب له في ملف الأوامر */
const FAKE_WORKER = `
import fs from 'node:fs';
const dir = process.env.FAKE_LISTEN_DIR;
fs.writeFileSync(dir + '/pid', String(process.pid));
const say = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
say({ state: 'ready' }); say({ state: 'listening' });
setInterval(() => {
  if (!fs.existsSync(dir + '/say')) return;
  const lines = fs.readFileSync(dir + '/say', 'utf8').split('\\n').filter(Boolean);
  fs.unlinkSync(dir + '/say');
  for (const l of lines) { if (l === 'crash') process.exit(3); process.stdout.write(l + '\\n'); }
}, 20);
process.stdin.on('end', () => process.exit(0)); process.stdin.resume();
`;

async function until(what: string, ok: () => boolean): Promise<void> {
  for (let i = 0; i < 400; i++) {
    if (ok()) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  assert.fail(`لم يحدث: ${what} (الحالة ${JSON.stringify(getListenStatus())})`);
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** هل النص مكتوب في أي ملف تحت المجلد؟ */
function foundOnDisk(dir: string, text: string): string[] {
  return fs.readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => path.join(e.parentPath, e.name))
    .filter((f) => fs.readFileSync(f, 'utf8').includes(text));
}

/**
 * Hint بالعربي: الدالة الرئيسية لاختبارات المستمع.
 */
export async function runListenerTests(): Promise<string[]> {
  const passedChecks: string[] = [];
  const { emergencyKey } = ensureTestVault();
  const rootDir = loadSystemConfig().paths.rootDir;
  const dir = path.join(rootDir, 'fake-listen');
  const worker = path.join(dir, 'worker.mjs');
  writeFixtureFile(worker, FAKE_WORKER);
  const saved = { worker: process.env.SECOND_BRAIN_LISTEN_WORKER, vendor: process.env.SECOND_BRAIN_VENDOR_DIR, dir: process.env.FAKE_LISTEN_DIR };
  process.env.SECOND_BRAIN_VENDOR_DIR = path.join(rootDir, 'no-vendor');
  process.env.FAKE_LISTEN_DIR = dir;
  delete process.env.SECOND_BRAIN_LISTEN_WORKER;
  resetTtsCache();
  resetSessionStateForTests();
  const server = await startSecondBrainDesktopServer(0);
  const port = (server.address() as AddressInfo).port;
  const unlock = async (key: string) => String((await postJson(port, '/api/vault/unlock', { key })).headers['set-cookie'] ?? '').split(';')[0];
  const pid = () => Number(fs.readFileSync(path.join(dir, 'pid'), 'utf8'));
  const say = (...lines: Array<object | string>) => {
    fs.writeFileSync(path.join(dir, 'say.tmp'), lines.map((l) => (typeof l === 'string' ? l : JSON.stringify(l))).join('\n'));
    fs.renameSync(path.join(dir, 'say.tmp'), path.join(dir, 'say'));
  };
  try {
    // 1) الصلاحيات والبداية
    assert.equal((await postJson(port, '/api/voice/listen', { enabled: true })).status, 401);
    assert.equal((await rawRequest(port, { path: '/api/voice/events' })).status, 401);
    const family = await unlock(emergencyKey);
    assert.equal((await postJson(port, '/api/voice/listen', { enabled: true }, family)).status, 403);
    assert.equal((await rawRequest(port, { path: '/api/voice/events', headers: { Cookie: family } })).status, 403);
    let cookie = await unlock(TEST_MASTER_PASSWORD);
    assert.deepEqual([getListenStatus().state, getListenStatus().enabled, getListenStatus().available], ['off', false, false], 'مطفأ حتى يُشغَّل');
    assert.equal((await postJson(port, '/api/voice/listen', { enabled: true }, cookie)).status, 409, 'بلا أدوات ← رسالة واضحة');
    assert.equal(getListenStatus().enabled, false);
    process.env.SECOND_BRAIN_LISTEN_WORKER = worker;
    assert.equal((await postJson(port, '/api/voice/listen', { enabled: 'yes' }, cookie)).status, 400);
    passedChecks.push('اختبار بداية المستمع (مطفأ حتى يشغّله القائد، والعائلة ومن بلا جلسة يُرفضان، ورسالة واضحة بلا أدوات) بنجاح.');

    // 2) الأحداث تصل للواجهة، والطلب في الذاكرة وحدها
    const events: ListenStatus[] = [];
    let ended = false;
    http.get({ host: '127.0.0.1', port, path: '/api/voice/events', headers: { Cookie: cookie } }, (res) => {
      let buffer = '';
      res.setEncoding('utf8');
      res.on('data', (c: string) => {
        buffer += c;
        const parts = buffer.split('\n\n');
        buffer = parts.pop() ?? '';
        for (const p of parts) if (p.startsWith('data: ')) events.push(JSON.parse(p.slice(6)) as ListenStatus);
      });
      res.on('close', () => (ended = true));
    });
    await until('أول حدث', () => events.length === 1);
    assert.equal((await postJson(port, '/api/voice/listen', { enabled: true }, cookie)).status, 200);
    await until('يستمع', () => getListenStatus().state === 'listening');
    const first = pid();
    say({ state: 'greeting' }, { state: 'command' }, { state: 'thinking' }, 'ليس JSON', { state: 'evil' }, { text: SECRET_REQUEST }, { state: 'listening' });
    await until('وصل الطلب', () => events.some((e) => e.state === 'listening' && e.heard?.text === SECRET_REQUEST));
    assert.deepEqual(events.map((e) => e.state).filter((s, i, a) => s !== a[i - 1]), ['off', 'loading', 'listening', 'greeting', 'command', 'thinking', 'listening']);
    assert.deepEqual(foundOnDisk(rootDir, SECRET_REQUEST), [], 'الطلب لا يُكتب في أي ملف ولا سجل');
    passedChecks.push('اختبار أحداث المستمع (الحالات بترتيبها، والطلب يصل للواجهة ولا يُكتب على القرص، وما لا يُعرف من العامل يُتجاهل) بنجاح.');

    // 3) القفل يغلق الميكروفون، والفتح يعيده، والعائلة لا
    let p = pid();
    assert.equal(p, first);
    // ISS-085: نافذة بلا كوكي تقول «مقفلة»، فيجب أن تقول معها إن الميكروفون مفتوح، وأن تستطيع إغلاقه
    const anonymous = async () => JSON.parse((await rawRequest(port, { path: '/api/vault/status' })).body) as { unlocked: boolean; micOpen: boolean };
    let seen = await anonymous();
    assert.deepEqual([seen.unlocked, seen.micOpen], [false, true]);
    await postJson(port, '/api/vault/lock', {});
    seen = await anonymous();
    assert.equal(seen.micOpen, false);
    assert.deepEqual([getListenStatus().state, getListenStatus().heard, getListenStatus().enabled], ['off', null, true]);
    await until('ماتت العملية', () => !alive(p));
    await until('انقطعت الأحداث', () => ended);
    assert.deepEqual([events.at(-1)!.state, events.at(-1)!.heard], ['off', null], 'وآخر ما وصل الواجهة: متوقف');
    await unlock(emergencyKey);
    assert.equal(getListenStatus().state, 'off', 'وضع العائلة لا يفتح الميكروفون');
    cookie = await unlock(TEST_MASTER_PASSWORD);
    await until('عاد وحده', () => getListenStatus().state === 'listening');
    p = pid();
    getVaultSession(cookie.split('=')[1])!.lastActivityAt = Date.now() - getAutoLockMs() - 1000;
    assert.equal(peekActiveVault(), null);
    assert.equal(getListenStatus().state, 'off', 'القفل بالخمول يوقفه أيضاً');
    await until('ماتت بعد الخمول', () => !alive(p));
    passedChecks.push('اختبار القفل (نافذة بلا دخول تقول إن الميكروفون مفتوح وتغلقه، والقفل والخمول يقتلان العملية ويمسحان الطلب، وفتح القائد يعيدها، ووضع العائلة لا) بنجاح.');

    // 4) العطل يُقال، والإيقاف يُحفظ
    cookie = await unlock(TEST_MASTER_PASSWORD);
    await until('يستمع', () => getListenStatus().state === 'listening');
    say('crash');
    await until('العطل', () => getListenStatus().state === 'failed');
    assert.match(getListenStatus().errorAr, /فجأة/);
    setListenEnabled(true);
    await until('شُغّل من جديد', () => getListenStatus().state === 'listening');
    say({ error: 'no microphone' });
    await until('خطأ الميكروفون', () => /no microphone/.test(getListenStatus().errorAr));
    setListenEnabled(true);
    await until('يستمع ثانية', () => getListenStatus().state === 'listening');
    p = pid();
    const off = JSON.parse((await postJson(port, '/api/voice/listen', { enabled: false }, cookie)).body) as ListenStatus;
    assert.deepEqual([off.state, off.enabled, off.errorAr], ['off', false, '']);
    await until('أُوقفت', () => !alive(p));
    await postJson(port, '/api/vault/lock', {}, cookie);
    await unlock(TEST_MASTER_PASSWORD);
    assert.equal(getListenStatus().state, 'off', 'الإيقاف يبقى بعد الفتح');
    passedChecks.push('اختبار عطل المستمع وإيقافه (السبب يظهر، ويُشغَّل من جديد، والإيقاف محفوظ لهذا الجهاز) بنجاح.');
  } finally {
    setListenEnabled(false);
    resetSessionStateForTests();
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
    for (const [k, v] of [['SECOND_BRAIN_LISTEN_WORKER', saved.worker], ['SECOND_BRAIN_VENDOR_DIR', saved.vendor], ['FAKE_LISTEN_DIR', saved.dir]] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    resetTtsCache();
  }

  // 5) منطق الحوار في Python نفسه وبلا مكتبات
  const script = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'features', 'voice', 'listen-worker.py');
  const attempts: Array<[string, string[]]> = process.platform === 'win32' ? [['py', ['-3']], ['python', []]] : [['python3.12', []], ['python3', []]];
  const run = attempts.map(([c, a]) => spawnSync(c, [...a, '-I', script, '--self-check'], { encoding: 'utf8' })).find((r) => !r.error);
  if (run) {
    assert.equal(run.status, 0, run.stderr);
    passedChecks.push('اختبار الحوار (كلام البيت لا يُحوَّل إلى نص، والنداء وحده يُجاب، والطلب في الجملة نفسها يُفهم، والكلام الذي لا ينقطع له حد) بنجاح.');
  } else passedChecks.push('اختبار الحوار: لم يُشغَّل، لأن Python غير موجود على هذا الجهاز.');
  return passedChecks;
}
