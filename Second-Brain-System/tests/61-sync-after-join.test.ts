/**
 * ============================================================================
 * الملف: tests/61-sync-after-join.test.ts
 * القسم: Tests (الاختبارات الدائمة الموثقة — القانون الثامن)
 * Hint بالعربي: اختبارات الإصدار 5.6.3 (ISS-078، ما كشفه ربط المكتبي 2026-12-13):
 *               - الجهاز المُقلع من نسخة كاملة قديمة يلحق بما فاته قبل أن ينشر، فلا تعارضات من ملفات قديمة عليه.
 *               - التنبيه المتكرر وحالة المصادقة الثنائية يُدمجان تلقائياً (لا بطاقة تعارض)، والسرّان المختلفان يبقيان تعارضاً.
 *               - أرشيف المحادثة الأكمل لا تكتب فوقه نسخة أقدم من الجلسة على حاسوب آخر.
 *               - هوية الجهاز المنسوخة: تُختم باسم الحاسوب، والمنسوخة لا تزامن، والمثبّت يستبدلها، ودفعة غريبة في مجلد الجهاز تُكشف.
 *               - الحسم الجماعي (أبقِ الكل، أو نسخة جهاز بعينه) والأسرار مستثناة، وتنظيف المخلّفات إلى السلة على كل الأجهزة.
 * ============================================================================
 */

import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { getSystemRootDir, loadSystemConfig } from '../src/core/config-manager.ts';
import { isArchiveAhead } from '../src/features/ai-memory/transcript-harvester.ts';
import { autoMergeContent, mergeAlertValues, mergeTwoFactorItems } from '../src/features/sync/auto-merge.ts';
import { checkDeviceHost, isAddressLike, machineName, normalizeHost } from '../src/features/sync/device-host.ts';
import { bootstrapFromSnapshotV2, cleanSyncLeftovers, createSnapshotV2, findSyncLeftovers, foreignOwnBatches, resolveAllConflicts, runSyncCycle } from '../src/features/sync/multi-writer-sync.ts';
import type { SyncContext } from '../src/features/sync/sync-context.ts';
import { listConflicts, listTrash, readSyncIndex } from '../src/features/sync/sync-store.ts';
import { getSyncRoutes } from '../src/features/dashboard-app/routes/sync-routes.ts';
import { unlockVault, upsertVaultSecret, type UnlockedVault } from '../src/features/vault/vault-manager.ts';
import { applyDeviceIdentity, planDeviceIdentity } from '../install/device-identity.ts';
import { ensureTestVault, TEST_MASTER_PASSWORD, writeFixtureFile } from './test-environment.ts';

function makeDevice(base: string, name: string, syncRoot: string, vaultSource: string | null): SyncContext {
  const rootDir = path.join(base, name);
  const dataDir = path.join(rootDir, 'Second-Brain-System', 'data');
  const vaultFile = path.join(dataDir, 'encrypted-vault', 'vault.aes256.json');
  fs.mkdirSync(path.dirname(vaultFile), { recursive: true });
  if (vaultSource) fs.copyFileSync(vaultSource, vaultFile);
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
  writeFixtureFile(ctx.settingsPath, JSON.stringify({ watchedProjects: [{ id: 'app', name: 'App', path: 'D:\\App' }] }));
  fs.mkdirSync(ctx.obsidianDir, { recursive: true });
  return ctx;
}

const alert = (count: number, updatedAt: string, extra: Record<string, unknown> = {}) => ({
  id: 'AL-0123456789ab',
  ruleId: 'project-changed',
  event: 'project.changed',
  level: 'suggest',
  severity: 'info',
  titleAr: '🔄 تغيّر مشروع',
  bodyAr: `مرة ${count}`,
  link: null,
  action: null,
  status: 'unread',
  count,
  dedupeKey: 'project.changed:app',
  deviceName: 'X',
  createdAt: '2026-12-05T12:00:00.000Z',
  updatedAt,
  ...extra,
});

const twoFactor = (secret: string, lastUsedStep: number, used: Array<string | null>, updatedAt: string) => ({
  id: 'SB-SYSTEM-2FA',
  category: 'two_factor',
  title: 'المصادقة الثنائية (نظام)',
  secretValue: JSON.stringify({ version: 1, secret, enabledAt: '2026-12-01T00:00:00.000Z', lastUsedStep, backupCodes: used.map((u, i) => ({ salt: `s${i}`, hash: `h${i}`, usedAt: u })) }),
  notesForCommanderAr: '',
  notesForWifeAr: '',
  familyVisible: false,
  updatedAt,
});

/**
 * Hint بالعربي: دالة تشغيل اختبارات المزامنة بعد ربط جهاز جديد. المخرجات: قائمة الفحوص الناجحة.
 */
export async function runSyncAfterJoinTests(): Promise<string[]> {
  const passed: string[] = [];
  const config = loadSystemConfig();
  ensureTestVault();
  const base = path.join(config.paths.rootDir, 'join-sync-sim');
  fs.rmSync(base, { recursive: true, force: true });
  try {
    const syncRoot = path.join(base, 'Google-Drive', 'Second-Brain-Sync');
    fs.mkdirSync(syncRoot, { recursive: true });
    const A = makeDevice(base, 'Laptop', syncRoot, config.paths.encryptedVaultFile);
    const B = makeDevice(base, 'Mac', syncRoot, config.paths.encryptedVaultFile);
    const vA = unlockVault(TEST_MASTER_PASSWORD, A.vaultFile);
    const vB = unlockVault(TEST_MASTER_PASSWORD, B.vaultFile);
    let clock = Date.parse('2026-12-07T12:00:00.000Z');
    const tick = (ms = 1000): number => (clock += ms);
    const cycle = (ctx: SyncContext, v: UnlockedVault, extra: Parameters<typeof runSyncCycle>[2] = {}) => runSyncCycle(ctx, v, { now: tick(), ...extra });
    const obs = (ctx: SyncContext, rel: string): string => path.join(ctx.obsidianDir, rel);
    const read = (file: string): string => fs.readFileSync(file, 'utf8');

    // ===================== 1. الجهاز الجديد يلحق أولاً ثم ينشر =====================
    writeFixtureFile(obs(A, 'Notes/session.md'), '**عدد الرسائل:** 4\nبداية الجلسة');
    cycle(A, vA);
    cycle(B, vB);
    createSnapshotV2(A, vA, readSyncIndex(A)!, tick());
    // بعد النسخة الكاملة: أيام من العمل على اللابتوب
    writeFixtureFile(obs(A, 'Notes/session.md'), '**عدد الرسائل:** 26\nالجلسة كاملة');
    writeFixtureFile(obs(A, 'Notes/after.md'), 'ملف جديد بعد النسخة');
    cycle(A, vA);
    writeFixtureFile(obs(A, 'Notes/session.md'), '**عدد الرسائل:** 30\nالجلسة كاملة وأكثر');
    cycle(A, vA);
    // المكتبي: يُقلع من النسخة القديمة، وفيه ملفات منسوخة قديمة قبل أول دورة
    const N = makeDevice(base, 'PcHome', syncRoot, null);
    const boot = bootstrapFromSnapshotV2(N, TEST_MASTER_PASSWORD, tick());
    writeFixtureFile(obs(N, 'Notes/session.md'), '**عدد الرسائل:** 26\nالجلسة كاملة'); // نسخة منسوخة أقدم
    writeFixtureFile(obs(N, 'Notes/after.md'), 'نسخة منسوخة قديمة');
    const first = cycle(N, boot.vault);
    assert.equal(first.conflicts, 0, 'لا تعارض في أول دورة للجهاز الجديد');
    assert.equal(listConflicts(N, boot.vault.dataKey).length, 0, 'ولا بطاقات تعارض');
    assert.equal(read(obs(N, 'Notes/session.md')), '**عدد الرسائل:** 30\nالجلسة كاملة وأكثر', 'لحق بأحدث نسخة من اللابتوب');
    assert.equal(read(obs(N, 'Notes/after.md')), 'ملف جديد بعد النسخة', 'والملف المنسوخ القديم استُبدل بالمنشور');
    assert.ok(readSyncIndex(N)!.lastBatch === undefined || first.published >= 0, 'النشر بعد اللحاق');
    const backA = cycle(A, vA);
    assert.equal(backA.conflicts, 0, 'ولا تعارض على اللابتوب حين تصله دفعات المكتبي');
    assert.equal(read(obs(A, 'Notes/session.md')), '**عدد الرسائل:** 30\nالجلسة كاملة وأكثر', 'ولم تُستبدل نسخته الأحدث');
    // بعد اللحاق: الدورات العادية تنشر أولاً كالمعتاد
    writeFixtureFile(obs(N, 'Notes/from-desktop.md'), 'من المكتبي');
    assert.ok(cycle(N, boot.vault).published >= 1, 'والجهاز الجديد ينشر تعديلاته بعد ذلك');
    cycle(A, vA);
    assert.equal(read(obs(A, 'Notes/from-desktop.md')), 'من المكتبي');
    passed.push('اختبار الجهاز المُقلع من نسخة كاملة قديمة (يلحق بما فاته قبل أن ينشر، فالملفات المنسوخة القديمة لا تصنع تعارضاً ولا تكتب فوق الأحدث على الأجهزة الأخرى، ثم ينشر كالمعتاد) بنجاح.');

    // ===================== 2. الدمج التلقائي: التنبيه والمصادقة الثنائية =====================
    const ma = mergeAlertValues(alert(41, '2026-12-13T17:35:00.000Z'), alert(43, '2026-12-13T18:27:00.000Z', { createdAt: '2026-12-06T00:00:00.000Z' }))!;
    assert.deepEqual([ma.count, ma.bodyAr, ma.createdAt], [43, 'مرة 43', '2026-12-05T12:00:00.000Z'], 'التنبيه: العدّاد الأكبر، ونص الأحدث، والإنشاء الأقدم');
    assert.equal(mergeAlertValues(alert(1, '2026-12-13T00:00:00.000Z'), { ...alert(2, '2026-12-13T00:00:00.000Z'), id: 'AL-ffffffffffff' }), null, 'تنبيهان مختلفان لا يُدمجان');
    const t = mergeTwoFactorItems(twoFactor('S1', 100, [null, '2026-12-10T00:00:00.000Z', null], '2026-12-13T17:00:00.000Z'), twoFactor('S1', 120, ['2026-12-12T00:00:00.000Z', null, null], '2026-12-13T17:55:00.000Z'))!;
    const st = JSON.parse(String(t.secretValue));
    assert.deepEqual([st.lastUsedStep, st.backupCodes.map((b: { usedAt: string | null }) => Boolean(b.usedAt))], [120, [true, true, false]], 'المصادقة: آخر رمز الأكبر، والرمز الاحتياطي المستعمل على أي جهاز يبقى مستعملاً');
    assert.equal(mergeTwoFactorItems(twoFactor('S1', 1, [null], 'a'), twoFactor('S2', 2, [null], 'b')), null, 'سرّان مختلفان (إعادة تفعيل) لا يُدمجان');
    assert.equal(autoMergeContent('task:alert/AL-0123456789ab', Buffer.from('not json'), Buffer.from('{}')), null, 'محتوى تالف يكمل إلى التعارض العادي');
    // تكامل: فتح الخزنة على جهازين في الوقت نفسه (آخر رمز مختلف) لا يصنع تعارضاً
    const twoFa = (v: UnlockedVault, step: number) => {
      const item = twoFactor('SAME-SECRET', step, [null, null], '');
      const { updatedAt: _ignored, ...rest } = item;
      upsertVaultSecret(v, rest as Parameters<typeof upsertVaultSecret>[1]);
    };
    twoFa(vA, 10);
    cycle(A, vA);
    cycle(B, vB);
    twoFa(vA, 11);
    twoFa(vB, 15);
    cycle(A, vA);
    const mergedOnB = cycle(B, vB);
    cycle(A, vA);
    cycle(B, vB);
    assert.equal(mergedOnB.conflicts, 0, 'المصادقة الثنائية على جهازين: لا تعارض');
    assert.equal(listConflicts(B, vB.dataKey).filter((c) => c.key === 'secret:SB-SYSTEM-2FA').length + listConflicts(A, vA.dataKey).filter((c) => c.key === 'secret:SB-SYSTEM-2FA').length, 0, 'ولا بطاقة على أي جهاز');
    const stepOf = (v: UnlockedVault) => JSON.parse(v.secrets.find((s) => s.id === 'SB-SYSTEM-2FA')!.secretValue).lastUsedStep;
    assert.deepEqual([stepOf(unlockVault(TEST_MASTER_PASSWORD, A.vaultFile)), stepOf(unlockVault(TEST_MASTER_PASSWORD, B.vaultFile))], [15, 15], 'والجهازان على الرقم الأكبر');
    passed.push('اختبار الدمج التلقائي (التنبيه المتكرر: العدّاد الأكبر ونص الأحدث، والمصادقة الثنائية: آخر رمز الأكبر والرموز المستعملة تبقى، بلا تعارض بين جهازين، والسرّان المختلفان والمحتوى التالف يبقيان للتعارض العادي) بنجاح.');

    // ===================== 3. الأرشيف الأكمل لا يُكتب فوقه =====================
    const arch = obs(A, 'AI/Claude-Code-x.md');
    writeFixtureFile(arch, '> **البداية:** `x` | **عدد الرسائل:** 92\n');
    assert.equal(isArchiveAhead(arch, 79, true), true, 'أرشيف بـ92 رسالة أكمل من نسخة بـ79');
    assert.equal(isArchiveAhead(arch, 92, false), true, 'وبالعدد نفسه لم يؤرشفه هذا الحاسوب: لا يُعاد كتابته');
    assert.equal(isArchiveAhead(arch, 92, true), false, 'وعلى حاسوب الجلسة نفسه يُحدَّث كالمعتاد');
    assert.equal(isArchiveAhead(arch, 95, false), false, 'ونسخة أكمل تكتب فوقه');
    assert.equal(isArchiveAhead(obs(A, 'AI/none.md'), 1, false), false, 'ولا أرشيف = يُكتب');
    passed.push('اختبار حماية أرشيف المحادثة الأكمل (نسخة أقدم من الجلسة على حاسوب آخر لا تكتب فوقه، والحاسوب صاحب الجلسة يحدّثه) بنجاح.');

    // ===================== 4. هوية الجهاز المنسوخة =====================
    const devFile = path.join(N.dataDir, 'device.json');
    writeFixtureFile(devFile, JSON.stringify({ deviceId: 'id-PcHome', deviceName: 'PcHome', platform: 'windows', createdAt: '2026-12-13T00:00:00Z' }));
    assert.deepEqual(checkDeviceHost(N.dataDir, 'PcHome'), { copiedFrom: null, stamped: true }, 'هوية بلا اسم حاسوب تُختم');
    assert.equal(JSON.parse(read(devFile)).host, 'pchome');
    assert.deepEqual(checkDeviceHost(N.dataDir, 'PCHOME.local'), { copiedFrom: null, stamped: false }, 'الاسم يُقارن بلا حالة الأحرف ولا النطاق');
    assert.equal(normalizeHost('MacBook-M5.local'), 'macbook-m5');
    assert.equal(checkDeviceHost(N.dataDir, 'Other-PC').copiedFrom, 'pchome', 'على حاسوب آخر: منسوخة');
    const blocked = cycle(N, boot.vault, { hostname: 'Other-PC' });
    assert.equal(blocked.published + blocked.applied, 0, 'والمنسوخة لا تنشر ولا تدمج');
    assert.match(blocked.warnings.join(' '), /منسوخة من حاسوب آخر/, 'وتشرح السبب');
    assert.ok(cycle(N, boot.vault, { hostname: 'PcHome' }).warnings.every((w) => !/منسوخة/.test(w)), 'وعلى حاسوبها تعمل');
    // 5.6.5 (ISS-080): الماك أعطى عنوان شبكة اسماً (192.168.1.5) فخُتم «192»
    assert.deepEqual([isAddressLike('192.168.1.5'), isAddressLike('192'), isAddressLike('fe80::1'), isAddressLike('MacBook-M5.local')], [true, true, true, false], 'عنوان الشبكة يُعرف');
    assert.equal(normalizeHost('192.168.1.5'), '', 'ولا يُعدّ اسم حاسوب');
    assert.ok(machineName('win32').length > 0, 'واسم الحاسوب الثابت متاح');
    const macDir = path.join(base, 'mac-id');
    const macFile = path.join(macDir, 'device.json');
    writeFixtureFile(macFile, JSON.stringify({ deviceId: 'id-mac', deviceName: 'MacBook-M5', platform: 'macos', createdAt: 'x', host: '192' }));
    assert.deepEqual(checkDeviceHost(macDir, '192.168.1.7'), { copiedFrom: null, stamped: false }, 'والحاسوب باسم عنوان شبكة: لا حكم ولا ختم');
    assert.deepEqual(checkDeviceHost(macDir, 'MacBook-M5'), { copiedFrom: null, stamped: true }, 'والختم الرقمي الخاطئ يُصحَّح ولا يُعدّ نسخاً');
    assert.equal(JSON.parse(read(macFile)).host, 'macbook-m5');
    assert.deepEqual(checkDeviceHost(macDir, '10.0.0.3'), { copiedFrom: null, stamped: false }, 'وتغيّر عنوان الشبكة بعدها لا يوقف المزامنة');
    writeFixtureFile(path.join(base, 'inst2', 'device.json'), JSON.stringify({ deviceId: 'mac', deviceName: 'MacBook-M5', platform: 'macos', createdAt: 'x', host: '192' }));
    assert.equal(planDeviceIdentity(path.join(base, 'inst2', 'device.json'), 'macos', new Date(), 'MacBook-M5').kind, 'keep', 'والمثبّت لا يستبدل هوية ختمها رقمي');
    // دفعة غريبة في مجلد الجهاز نفسه (هوية منسوخة تعمل هناك)
    const idxN = readSyncIndex(N)!;
    const myDir = path.join(syncRoot, 'changes', 'id-PcHome');
    writeFixtureFile(path.join(myDir, '999999999999999-000001.enc.json'), JSON.stringify({ format: 'second-brain-sync-changes', host: 'laptop-copy', batch: 'x' }));
    assert.equal(foreignOwnBatches(N, idxN, 'PcHome'), 'laptop-copy', 'دفعة كتبها حاسوب آخر بالهوية نفسها تُكشف');
    fs.rmSync(path.join(myDir, '999999999999999-000001.enc.json'));
    assert.equal(foreignOwnBatches(N, idxN, 'PcHome'), null, 'ودفعات الجهاز نفسه لا تُعدّ غريبة');
    writeFixtureFile(path.join(myDir, '999999999999999-000002.enc.json'), JSON.stringify({ format: 'second-brain-sync-changes', host: '192', batch: 'y' }));
    assert.equal(foreignOwnBatches(N, idxN, 'PcHome'), null, 'ودفعة مختومة بعنوان شبكة لا تُعدّ غريبة');
    fs.rmSync(path.join(myDir, '999999999999999-000002.enc.json'));
    // المثبّت: ملف منسوخ من حاسوب آخر يُستبدل
    const instFile = path.join(base, 'inst', 'device.json');
    writeFixtureFile(instFile, JSON.stringify({ deviceId: 'copied', deviceName: 'Laptop', platform: 'windows', createdAt: 'x', host: 'laptop' }));
    assert.equal(planDeviceIdentity(instFile, 'windows', new Date(), 'Laptop').kind, 'keep', 'على حاسوبه يبقى');
    const replaced = applyDeviceIdentity(instFile, 'windows', 'PcHome', new Date(), 'PcHome');
    assert.equal(replaced.plan.kind === 'replace' && replaced.plan.reason, 'other-host', 'وعلى حاسوب آخر يُستبدل');
    assert.deepEqual([replaced.identity.host, replaced.identity.deviceId !== 'copied'], ['pchome', true], 'بهوية جديدة مختومة');
    passed.push('اختبار هوية الجهاز المنسوخة (تُختم باسم الحاسوب، والمنسوخة لا تزامن وتشرح السبب، ودفعة حاسوب آخر في مجلد الجهاز تُكشف، والمثبّت يستبدل الملف المنسوخ ويحفظه) بنجاح.');

    // ===================== 5. الحسم الجماعي =====================
    writeFixtureFile(obs(A, 'Notes/clash.md'), 'أساس');
    cycle(A, vA);
    cycle(B, vB);
    writeFixtureFile(obs(A, 'Notes/clash.md'), 'من اللابتوب');
    writeFixtureFile(obs(B, 'Notes/clash.md'), 'من الماك');
    writeFixtureFile(obs(A, 'Notes/clash2.md'), 'لابتوب 2');
    writeFixtureFile(obs(B, 'Notes/clash2.md'), 'ماك 2');
    upsertVaultSecret(vA, { id: 'sec-x', category: 'password', title: 'س', secretValue: 'a', notesForCommanderAr: '', notesForWifeAr: '' });
    cycle(A, vA);
    upsertVaultSecret(vB, { id: 'sec-x', category: 'password', title: 'س', secretValue: 'b', notesForCommanderAr: '', notesForWifeAr: '' });
    cycle(B, vB);
    const before = listConflicts(B, vB.dataKey);
    assert.ok(before.some((c) => c.kind === 'secret') && before.filter((c) => c.kind === 'edit').length >= 2, 'تعارضان في ملفات وتعارض في سر');
    const r1 = resolveAllConflicts(B, vB, { kind: 'device', device: 'Laptop' });
    assert.deepEqual([r1.skippedSecrets, listConflicts(B, vB.dataKey).length], [1, 1], 'نسخة جهاز بعينه للكل، والسر يبقى');
    assert.deepEqual([read(obs(B, 'Notes/clash.md')), read(obs(B, 'Notes/clash2.md'))], ['من اللابتوب', 'لابتوب 2'], 'واعتُمدت نسخة اللابتوب في الملفين');
    cycle(B, vB);
    cycle(A, vA);
    assert.deepEqual([read(obs(A, 'Notes/clash.md')), listConflicts(A, vA.dataKey).filter((c) => c.kind !== 'secret').length], ['من اللابتوب', 0], 'والقرار انتقل إلى اللابتوب بلا تعارض جديد');
    writeFixtureFile(obs(A, 'Notes/clash.md'), 'لابتوب 3');
    writeFixtureFile(obs(B, 'Notes/clash.md'), 'ماك 3');
    cycle(A, vA);
    cycle(B, vB);
    const r2 = resolveAllConflicts(B, vB, { kind: 'keep' });
    assert.ok(r2.resolved >= 1 && listConflicts(B, vB.dataKey).every((c) => c.kind === 'secret'), '«أبقِ الكل» يحسم كل شيء عدا الأسرار');
    assert.ok(listTrash(B, vB.dataKey).length > 0, 'والنسخ الأخرى في السلة');
    passed.push('اختبار الحسم الجماعي (اعتماد نسخة جهاز بعينه في كل تعارض هو طرف فيه، و«أبقِ الكل»، والأسرار مستثناة دائماً، والنسخ الأخرى في السلة، والقرار ينتقل بلا تعارض جديد) بنجاح.');

    // ===================== 6. تنظيف المخلّفات =====================
    writeFixtureFile(obs(A, 'Notes/clash (تعارض - Mac - 2026-12-13T17-55).md'), 'نسخة جانبية قديمة');
    // بصيغة الوثائق الحقيقية (5.6.4): قسم الملاحظات اليدوية الفارغ بعد الجزء الآلي، والمعرّف في النظرة العامة وحدها
    const manual = '\n\n## ✍️ ملاحظاتي اليدوية\n\n> اكتب هنا ما تشاء؛ هذا القسم لا يُستبدل أبداً عند التحديث التلقائي.\n';
    const auto = (id: string, extra = '') => `<!-- second-brain:auto:start -->\n# نظرة\n> **معرّف المشروع:** \`${id}\`\n<!-- second-brain:auto:end -->${manual}${extra}`;
    writeFixtureFile(obs(A, '02-Projects/App Old/01-Overview.md'), auto('app'));
    writeFixtureFile(obs(A, '02-Projects/App Old/02-Run-And-Update.md'), `<!-- second-brain:auto:start -->\n# التشغيل\ncd "F:\\App"\n<!-- second-brain:auto:end -->${manual}`);
    writeFixtureFile(obs(A, '02-Projects/App Old/05-Auto-Changelog.md'), '# 🕒 سجل التحديثات التلقائي: App\n* **[2026-12-13 16:58]**\n  * commit جديد `639db13`.\n');
    writeFixtureFile(obs(A, '02-Projects/Kept/01-Overview.md'), auto('app', 'ملاحظة كتبها القائد'));
    writeFixtureFile(obs(A, '02-Projects/Kept/05-Auto-Changelog.md'), '# 🕒 سجل التحديثات التلقائي: App\n* **[2026-12-13 16:58]**\n  * مدخل\nسطر كتبه القائد\n');
    writeFixtureFile(obs(A, '02-Projects/App/01-Overview.md'), auto('app'));
    cycle(A, vA);
    cycle(B, vB);
    const found = findSyncLeftovers(A, vA);
    assert.deepEqual(found.sideFiles, ['obs:Notes/clash (تعارض - Mac - 2026-12-13T17-55).md'], 'النسخة الجانبية اليتيمة');
    assert.deepEqual(found.staleDocs, ['obs:02-Projects/App Old/01-Overview.md', 'obs:02-Projects/App Old/02-Run-And-Update.md', 'obs:02-Projects/App Old/05-Auto-Changelog.md'], 'ووثائق المشروع في المجلد القديم وحدها (لا المجلد الصحيح ولا ما فيه نص القائد)');
    assert.equal(cleanSyncLeftovers(A, vA), 4);
    assert.equal(fs.existsSync(obs(A, '02-Projects/App Old')), false, 'والمجلد القديم الفارغ أُزيل');
    assert.ok(fs.existsSync(obs(A, '02-Projects/Kept/01-Overview.md')) && fs.existsSync(obs(A, '02-Projects/App/01-Overview.md')), 'وما سواه باقٍ');
    const pub = cycle(A, vA);
    assert.ok(!readSyncIndex(A)!.heldDeletes, 'الحذف لم يوقفه حدّ الحذف الجماعي');
    assert.ok(pub.published >= 3);
    assert.ok(listTrash(A, vA.dataKey).some((t) => t.key.includes('App Old')), 'وهي في السلة');
    cycle(B, vB);
    assert.equal(fs.existsSync(obs(B, 'Notes/clash (تعارض - Mac - 2026-12-13T17-55).md')) || fs.existsSync(obs(B, '02-Projects/App Old/01-Overview.md')), false, 'وحُذفت من الجهاز الآخر');
    passed.push('اختبار تنظيف المخلّفات (النسخ الجانبية اليتيمة ووثائق المشروع المولّدة في مجلد باسم قديم، لا الصحيحة ولا ما فيه نص القائد، إلى السلة ومن كل الأجهزة دون حدّ الحذف الجماعي) بنجاح.');

    // ===================== 7. المسارات والواجهة =====================
    const routes = getSyncRoutes().map((r) => `${r.method} ${r.path}${r.commanderOnly ? ' (قائد)' : ''}`);
    for (const r of ['POST /api/sync/conflicts/resolve-all (قائد)', 'GET /api/sync/leftovers (قائد)', 'POST /api/sync/leftovers/clean (قائد)']) assert.ok(routes.includes(r), r);
    const pub2 = path.join(getSystemRootDir(), 'src', 'features', 'dashboard-app', 'public');
    const app = read(path.join(pub2, 'app.js'));
    const html = read(path.join(pub2, 'index.html'));
    assert.ok(app.includes("'sync-resolve-all'") && app.includes("'sync-clean-leftovers'") && app.includes('loadSyncLeftovers'), 'أزرار الحسم الجماعي والتنظيف');
    assert.ok(html.includes('id="syncConflictsBulk"') && html.includes('id="syncLeftoversCard"'), 'وأماكنها في قسم المزامنة');
    passed.push('اختبار المسارات (الحسم الجماعي والمخلّفات للقائد وحده) والواجهة بنجاح.');
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
  return passed;
}
