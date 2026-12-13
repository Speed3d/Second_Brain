/**
 * ============================================================================
 * الملف: tests/60-device-join.test.ts
 * القسم: Tests (الاختبارات الدائمة الموثقة — القانون الثامن)
 * Hint بالعربي: اختبارات «🔗 اربط هذا الجهاز بأجهزتي» (الإصدار 5.6.2):
 *               - الفحص: لا مجلد، ومجلد بلا Second-Brain-Sync، وبلا نسخة كاملة، ونسخة موجودة، وجهاز عليه خزنة.
 *               - الربط: كلمة مرور خاطئة لا تكتب شيئاً، والصحيحة تكتب الخزنة وتنشئ هوية الجهاز وتفعّل المزامنة،
 *                 ولا ربط فوق خزنة موجودة، وخزنة الجهاز الجديد تُفتح بكلمة المرور نفسها وفيها أسرار الجهاز الأول.
 *               - المسارات: join-check و join (401 بكلمة خاطئة، ثم 200)، ثم الفتح العادي، والواجهة (البطاقة والتحذير).
 *               كله في البيئة المعزولة: خزنتها وهويتها تُنقلان جانباً وتعودان.
 * ============================================================================
 */

import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { AddressInfo } from 'node:net';
import { getSystemRootDir, loadSystemConfig, readRawSettings, updateSystemSettings } from '../src/core/config-manager.ts';
import { startSecondBrainDesktopServer } from '../src/features/dashboard-app/desktop-server.ts';
import { resetSessionStateForTests } from '../src/features/dashboard-app/session-manager.ts';
import { checkJoin, joinDevice } from '../src/features/sync/device-join.ts';
import { createSnapshotV2, listSnapshotsV2, runSyncCycle } from '../src/features/sync/multi-writer-sync.ts';
import { readSyncIndex } from '../src/features/sync/sync-store.ts';
import type { SyncContext } from '../src/features/sync/sync-context.ts';
import { createVault, unlockVault, upsertVaultSecret, vaultExists } from '../src/features/vault/vault-manager.ts';
import { postJson, rawRequest } from './06-security.test.ts';
import { writeFixtureFile } from './test-environment.ts';

const PASS = 'Join-Device-Test-Pass-2026';

/**
 * Hint بالعربي: دالة تشغيل اختبارات ربط جهاز جديد. المخرجات: قائمة الفحوص الناجحة.
 */
export async function runDeviceJoinTests(): Promise<string[]> {
  const passedChecks: string[] = [];
  const config = loadSystemConfig();
  const base = path.join(config.paths.rootDir, 'join-sim');
  const dataDir = path.join(config.paths.rootDir, 'Second-Brain-System', 'data');
  const vaultFile = config.paths.encryptedVaultFile;
  const deviceFile = path.join(dataDir, 'device.json');
  const aside = path.join(base, 'aside');
  const savedSync = readRawSettings().sync;
  fs.rmSync(base, { recursive: true, force: true });
  fs.mkdirSync(aside, { recursive: true });
  const moveAside = (file: string) => fs.existsSync(file) && fs.renameSync(file, path.join(aside, path.basename(file)));
  const restore = (file: string) => {
    const kept = path.join(aside, path.basename(file));
    fs.rmSync(file, { force: true });
    if (fs.existsSync(kept)) fs.renameSync(kept, file);
  };
  moveAside(vaultFile);
  moveAside(deviceFile);
  try {
    // ===================== 1. الجهاز الأول وخزنته على Drive =====================
    const drive = path.join(base, 'My Drive', 'Second Brain');
    const rootA = path.join(base, 'DeviceA');
    const A: SyncContext = {
      device: { deviceId: 'id-laptop', deviceName: 'Asus', platform: 'test' },
      syncRoot: path.join(drive, 'Second-Brain-Sync'),
      rootDir: rootA,
      dataDir: path.join(rootA, 'Second-Brain-System', 'data'),
      vaultFile: path.join(rootA, 'Second-Brain-System', 'data', 'encrypted-vault', 'vault.aes256.json'),
      obsidianDir: path.join(rootA, 'Obsidian-Vault'),
      brandingPath: path.join(rootA, 'config', 'branding.json'),
      settingsPath: path.join(rootA, 'config', 'settings.json'),
    };
    writeFixtureFile(A.brandingPath, JSON.stringify({ appName: 'Second Brain' }));
    writeFixtureFile(A.settingsPath, JSON.stringify({ watchedProjects: [] }));
    fs.mkdirSync(A.obsidianDir, { recursive: true });
    fs.mkdirSync(path.dirname(A.vaultFile), { recursive: true });
    createVault(PASS, A.vaultFile);
    const vA = unlockVault(PASS, A.vaultFile);
    upsertVaultSecret(vA, { id: 'SEC-JOIN-1', category: 'api_key', title: 'مفتاح من اللابتوب', secretValue: 'test-only-value-123' } as Parameters<typeof upsertVaultSecret>[1]);
    runSyncCycle(A, unlockVault(PASS, A.vaultFile), { now: Date.parse('2026-12-13T18:00:00.000Z') });
    if (!listSnapshotsV2(A).length) createSnapshotV2(A, vA, readSyncIndex(A)!, Date.parse('2026-12-13T18:00:01.000Z'));
    assert.ok(listSnapshotsV2(A).length >= 1, 'على Drive نسخة كاملة');

    // ===================== 2. الفحص =====================
    assert.match(checkJoin('').problemAr ?? '', /اختر مجلد Google Drive/);
    assert.match(checkJoin(path.join(base, 'nowhere')).problemAr ?? '', /المجلد غير موجود/);
    assert.match(checkJoin(path.join(base, 'My Drive')).problemAr ?? '', /لا يوجد مجلد «Second-Brain-Sync»/);
    const emptyDrive = path.join(base, 'Empty Drive');
    fs.mkdirSync(path.join(emptyDrive, 'Second-Brain-Sync'), { recursive: true });
    assert.match(checkJoin(emptyDrive).problemAr ?? '', /لا نسخة كاملة/);
    const ok = checkJoin(drive);
    assert.deepEqual([ok.problemAr, ok.vaultExists, ok.folderOk, ok.snapshots >= 1, ok.device.ready], [undefined, false, true, true, false], 'جاهز للربط، وهويته تُنشأ عند الربط');
    assert.match(ok.newestAt, /^\d{4}-\d{2}-\d{2}T/, 'وقت أحدث نسخة من اسمها (لا اسم الملف الخام)');
    passedChecks.push('اختبار الفحص (بلا مجلد، والمجلد غير الموجود، وبلا Second-Brain-Sync، وبلا نسخة كاملة، ثم جاهز بالنسخة، والهوية تُنشأ عند الربط) بنجاح.');

    // ===================== 3. المسارات والربط =====================
    resetSessionStateForTests();
    const server = await startSecondBrainDesktopServer(0);
    const port = (server.address() as AddressInfo).port;
    try {
      const check = await rawRequest(port, { path: `/api/vault/join-check?folder=${encodeURIComponent(drive)}` });
      assert.equal(check.status, 200);
      assert.equal((JSON.parse(check.body) as { snapshots: number }).snapshots >= 1, true);
      const wrong = await postJson(port, '/api/vault/join', { folder: drive, masterPassword: 'Wrong-Password-12345' });
      assert.equal(wrong.status, 401, 'كلمة مرور خاطئة');
      assert.equal(vaultExists(), false, 'ولم يُكتب شيء');
      resetSessionStateForTests();
      const joined = await postJson(port, '/api/vault/join', { folder: drive, masterPassword: PASS });
      assert.equal(joined.status, 200, joined.body);
      assert.match((JSON.parse(joined.body) as { messageAr: string }).messageAr, /رُبط .* بأجهزتك[\s\S]*افتح الخزنة الآن/);
      assert.equal(vaultExists(), true);
      assert.ok(fs.existsSync(deviceFile), 'هوية الجهاز أُنشئت');
      const sync = readRawSettings().sync as { enabled: boolean; folder: string };
      assert.deepEqual([sync.enabled, sync.folder], [true, drive], 'المزامنة مفعّلة على المجلد');
      assert.equal((await postJson(port, '/api/vault/join', { folder: drive, masterPassword: PASS })).status, 409, 'لا ربط فوق خزنة موجودة');
      assert.deepEqual(JSON.parse((await rawRequest(port, { path: '/api/vault/join-check' })).body), { vaultExists: true }, 'جهاز عليه خزنة: لا شيء غير ذلك');
      const unlock = await postJson(port, '/api/vault/unlock', { key: PASS });
      assert.equal(unlock.status, 200, unlock.body);
      const joinedVault = unlockVault(PASS);
      assert.equal(joinedVault.secrets.find((s) => s.id === 'SEC-JOIN-1')?.secretValue, 'test-only-value-123', 'أسرار الجهاز الأول وصلت');
    } finally {
      resetSessionStateForTests();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
    passedChecks.push('اختبار الربط عبر المسارات (الفحص، وكلمة مرور خاطئة 401 بلا كتابة، ثم الربط بهوية جديدة ومزامنة مفعّلة، ولا ربط فوق خزنة موجودة، ثم الفتح العادي، وأسرار الجهاز الأول وصلت) بنجاح.');

    // ===================== 4. الواجهة =====================
    const pub = path.join(getSystemRootDir(), 'src', 'features', 'dashboard-app', 'public');
    const html = fs.readFileSync(path.join(pub, 'index.html'), 'utf-8');
    assert.ok(html.indexOf('id="vaultJoin"') > 0 && html.indexOf('id="vaultJoin"') < html.indexOf('id="vaultSetup"'), '«🔗 اربط» قبل «إنشاء الخزنة»');
    assert.match(html, /⚠️ أنشئ خزنة جديدة فقط إن لم تكن لك خزنة على أي جهاز/);
    const app = fs.readFileSync(path.join(pub, 'app.js'), 'utf-8');
    assert.match(app, /joinUi\.snapshots > 0 && !window\.confirm\(/, 'تأكيد قبل خزنة منفصلة إن وُجدت نسخة على Drive');
    // ISS-077: دليل الاستعادة ينسخ src وحده، فلا يستورد كود البرنامج من install/
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, e.name);
        if (e.isDirectory()) walk(full);
        else if (/\.ts$/.test(e.name) && /from '(\.\.\/)+install\//.test(fs.readFileSync(full, 'utf-8'))) offenders.push(path.relative(getSystemRootDir(), full));
      }
    };
    walk(path.join(getSystemRootDir(), 'src'));
    assert.deepEqual(offenders, [], 'لا استيراد من install/ في src (الخادم المستعاد يعمل)');
    passedChecks.push('اختبار الواجهة (بطاقة «🔗 اربط هذا الجهاز» قبل الإنشاء، وتحذير الخزنة المنفصلة، وتأكيد إن وُجدت نسخة على Drive، ولا استيراد من install/ في src) بنجاح.');
  } finally {
    restore(vaultFile);
    restore(deviceFile);
    updateSystemSettings({ sync: savedSync ?? { enabled: false, folder: '' } });
    fs.rmSync(base, { recursive: true, force: true });
  }
  return passedChecks;
}
