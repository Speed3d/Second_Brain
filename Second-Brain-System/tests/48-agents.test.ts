/**
 * ============================================================================
 * الملف: tests/48-agents.test.ts
 * القسم: Tests (الاختبارات الدائمة الموثقة — القانون الثامن)
 * Hint بالعربي: اختبارات الوكلاء و«🧠 تحليل شامل» (المرحلة 4.3، الإصدار 4.8.0، docs/12 القسم 4.3):
 *               - الأدوار السبعة والمساعد الرئيسي: أدوات قراءة فقط، وملفا الأدوار والمنسّق بلا أي دالة كتابة، ولقطة البيانات مجمّدة.
 *               - الأدوار الثلاثة بالقواعد: الراكد وغير المحفوظ والمتأخر، والملفات الحساسة والنسخ والمصادقة الثنائية،
 *                 والمراجعة المعلّقة والقرار المستبدل والوارد المتراكم. كل رقم بمصدره، ونص الحقائق حتمي.
 *               - المنسّق: بلا مزوّد = القواعد وحدها، والدمج الصادق، والرأي المخترع يرفضه حارس الأرقام، والإعادة ضمن الحد،
 *                 وحد 4 استدعاءات و 3 دقائق (مهلة مزيّفة قصيرة)، والطلب داخل وسم البيانات غير الموثوقة وبلا أسرار.
 *               - الحفظ والقائمة والحذف والمزامنة بين جهازين بلا تعارض، والمسارات بمزوّد Ollama وهمي (والعائلة معزولة).
 * ============================================================================
 */

import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as path from 'node:path';
import type { AddressInfo } from 'node:net';
import { loadSystemConfig, readRawSettings, registerWatchedProject, updateSystemSettings } from '../src/core/config-manager.ts';
import { UNTRUSTED_TAG } from '../src/features/assistant/untrusted-content.ts';
import { READ_TOOLS, ROLE_DEFS, STALE_DAYS, contextLines, renderFacts, runKnowledgeManager, runProjectManager, runSecurityOfficer, type AgentInputs } from '../src/features/agents/agent-roles.ts';
import { AgentLimitError, MAX_AI_CALLS, runAnalysis, validateOptionalRoles } from '../src/features/agents/agent-orchestrator.ts';
import { analyzeAndSave, deleteAnalysis, listAnalyses } from '../src/features/agents/analysis-service.ts';
import { AGENT_ROLE_IDS, validateAnalysis } from '../src/features/agents/agent-types.ts';
import { startSecondBrainDesktopServer } from '../src/features/dashboard-app/desktop-server.ts';
import { resetSessionStateForTests } from '../src/features/dashboard-app/session-manager.ts';
import { deriveKnowledgeKey } from '../src/features/knowledge/knowledge-store.ts';
import { setReportsAiProvider } from '../src/features/reports/report-writer.ts';
import { compareSemver, MIN_SYNC_APP_VERSION, runSyncCycle } from '../src/features/sync/multi-writer-sync.ts';
import type { SyncContext } from '../src/features/sync/sync-context.ts';
import { deriveTaskKey, readTasks, resolveTasksDir, type TaskData } from '../src/features/tasks/task-store.ts';
import { createVault, unlockVault } from '../src/features/vault/vault-manager.ts';
import { postJson, rawRequest } from './06-security.test.ts';
import { ensureTestVault, writeFixtureFile } from './test-environment.ts';

const TODAY = '2026-12-06';
const PASS = 'Agents-Sync-Test-Pass-01';

function emptyTasks(): TaskData {
  return { tasks: new Map(), goals: new Map(), done: new Map(), growth: new Map(), inbox: new Map(), alerts: new Map(), prefs: new Map(), reports: new Map(), analyses: new Map(), unreadable: 0 };
}

function sampleInputs(secretTitle = 'تجديد النطاق'): AgentInputs {
  const tasks = emptyTasks();
  const task = (id: string, title: string, extra: Record<string, unknown>) => tasks.tasks.set(id, { id, title, status: 'todo', due: null, projectId: null, ...extra } as never);
  task('TS-000000000001', secretTitle, { projectId: 'shop', due: '2026-12-01' });
  task('TS-000000000002', 'تصميم الشعار', { projectId: 'shop' });
  task('TS-000000000003', 'قراءة كتاب', {});
  task('TS-000000000004', 'منجزة', { status: 'done', projectId: 'shop', due: '2026-11-01' });
  tasks.inbox.set('IN-000000000001', { id: 'IN-000000000001', status: 'new', createdAt: '2026-11-26T12:00:00.000Z' } as never);
  tasks.inbox.set('IN-000000000002', { id: 'IN-000000000002', status: 'filed', createdAt: '2026-11-01T09:00:00.000Z' } as never);
  tasks.goals.set('GL-000000000001', { id: 'GL-000000000001', title: 'إطلاق المتجر', status: 'active' } as never);
  tasks.growth.set('GR-000000000001', { id: 'GR-000000000001', kind: 'skill', title: 'TypeScript', level: 3, status: 'active' } as never);
  return {
    today: TODAY,
    projects: [
      { id: 'shop', name: 'متجر الورد', status: 'active', exists: true, isRepo: true, stack: ['Node.js / JavaScript'], lastCommitDate: '2026-10-01T12:00:00Z', uncommittedChanges: 4, critical: 3, secured: 1, trackedByGit: 1, monthlyIncome: '250$' },
      { id: 'blog', name: 'المدونة', status: 'paused', exists: true, isRepo: true, stack: [], lastCommitDate: '2026-12-05T12:00:00Z', uncommittedChanges: 0, critical: 0, secured: 0, trackedByGit: 0, monthlyIncome: '' },
      { id: 'gone', name: 'مشروع مفقود', status: 'active', exists: false, isRepo: false, stack: [], lastCommitDate: null, uncommittedChanges: null, critical: 0, secured: 0, trackedByGit: 0, monthlyIncome: '' },
    ],
    tasks,
    knowledge: {
      nodes: [
        { id: 'K-1', type: 'decision', title: 'استخدام Stripe', status: 'superseded' },
        { id: 'K-2', type: 'decision', title: 'استخدام PayPal', status: 'active' },
        { id: 'K-3', type: 'fact', title: 'معلومة', status: 'active' },
      ] as never,
      pendingReviews: 2,
    },
    backupAgeDays: 12,
    drillAgeDays: null,
    twoFactor: false,
  };
}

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

const HONEST = '# 🧠 تحليل شامل\n\n## الخلاصة\nمتجر الورد يحتاج حفظ تغييراته، والأمان يحتاج نسخة احتياطية جديدة وتفعيل المصادقة الثنائية.\n\n## الأولويات\n- أزل الملف الحساس من Git.\n- أنشئ نسخة احتياطية.';

/**
 * Hint بالعربي: دالة تشغيل اختبارات الوكلاء وإرجاع نتائج الفحص.
 */
export async function runAgentsTests(): Promise<string[]> {
  const passedChecks: string[] = [];
  const base = path.join(loadSystemConfig().paths.rootDir, 'agents-sim');
  fs.mkdirSync(base, { recursive: true });
  resetSessionStateForTests();
  const originalAi = (readRawSettings().aiConfig ?? loadSystemConfig().aiConfig) as Record<string, unknown>;
  try {
    // ===================== 1. الأدوار: قراءة فقط =====================
    const roleIds = ROLE_DEFS.map((r) => r.id);
    assert.deepEqual([...roleIds].sort(), [...AGENT_ROLE_IDS].sort(), 'الأدوار السبعة والمساعد الرئيسي');
    assert.deepEqual(ROLE_DEFS.filter((r) => r.mode === 'rules').map((r) => r.id), ['project-manager', 'security-officer', 'knowledge-manager'], 'ثلاثة بالقواعد');
    assert.deepEqual(ROLE_DEFS.filter((r) => r.optional).map((r) => r.id), ['programmer', 'business-analyst', 'researcher'], 'وثلاثة اختيارية');
    assert.equal(ROLE_DEFS.find((r) => r.id === 'family')!.mode, 'family', 'ومساعد العائلة في وضعه لا في التحليل');
    for (const r of ROLE_DEFS) for (const t of r.tools) assert.ok(READ_TOOLS[t], `أداة ${t} معرّفة`);
    assert.ok(Object.keys(READ_TOOLS).every((t) => !/write|delete|remove|update|create|save|move|secure|push/i.test(t)), 'لا أداة كتابة في القائمة أصلاً');
    for (const f of ['agent-roles.ts', 'agent-orchestrator.ts']) {
      const src = fs.readFileSync(path.join(import.meta.dirname, '..', 'src', 'features', 'agents', f), 'utf8');
      const imports = src.split('\n').filter((l) => l.startsWith('import') && !l.startsWith('import type'));
      assert.ok(!imports.some((l) => /write|remove|upsert|update|save|node:fs|child_process|file-helpers|task-store'|vault-manager/i.test(l.replace(/type \{[^}]*\}/g, ''))), `${f} بلا أي دالة كتابة`);
    }
    passedChecks.push('اختبار أدوار الوكلاء (السبعة والمساعد الرئيسي، وثلاثة بالقواعد وثلاثة اختيارية ومساعد العائلة في وضعه، وكل أداة قراءة معرّفة ولا أداة كتابة، وملفا الأدوار والمنسّق بلا أي استيراد كتابة) بنجاح.');

    // ===================== 2. الأدوار بالقواعد =====================
    const inp = sampleInputs();
    const pm = runProjectManager(inp);
    const fv = (o: { figures: Array<{ key: string; value: number; sourceAr: string }> }, k: string) => o.figures.find((f) => f.key === k)?.value;
    assert.deepEqual([fv(pm, 'projects-active'), fv(pm, 'projects-paused'), fv(pm, 'projects-stale'), fv(pm, 'projects-dirty'), fv(pm, 'tasks-open'), fv(pm, 'tasks-overdue')], [2, 1, 1, 1, 3, 1]);
    assert.ok(pm.lines.some((l) => l.includes('متجر الورد نشط لكنه راكد') && l.includes(`${66} يوماً`)), `الراكد (${STALE_DAYS} يوماً أو أكثر) بعمره`);
    assert.ok(pm.lines.some((l) => l.startsWith('📁 متجر الورد') && l.includes('تغييرات غير محفوظة: 4') && l.includes('مهام مفتوحة: 2') && l.includes('متأخرة: 1')), 'سطر المشروع');
    assert.ok(pm.lines.some((l) => l.includes('مشروع مفقود') && l.includes('غير موجود')), 'المجلد المفقود');
    assert.ok(pm.lines.some((l) => l.includes('بلا مشروع: 1')), 'والمهام بلا مشروع');
    const so = runSecurityOfficer(inp);
    assert.deepEqual([fv(so, 'secrets-found'), fv(so, 'secrets-secured'), fv(so, 'secrets-unsecured'), fv(so, 'secrets-tracked'), fv(so, 'backup-age')], [3, 1, 2, 1, 12]);
    assert.ok(so.lines.some((l) => l.startsWith('🚨 متجر الورد')) && so.lines.some((l) => l.includes('غير مؤمَّنة في الخزنة: 2')), 'المرفوع على Git وغير المؤمَّن');
    assert.ok(so.lines.some((l) => l.includes('قبل 12 يوماً (الحد 7)')) && so.lines.some((l) => l.includes('لم يُجرَ تمرين')) && so.lines.some((l) => l.includes('المصادقة الثنائية غير مفعّلة')), 'النسخ والتمرين والمصادقة');
    assert.ok(!so.lines.join('\n').includes('.env'), 'أسماء الملفات الحساسة لا تظهر');
    const clean = runSecurityOfficer({ ...inp, projects: [], backupAgeDays: 1, drillAgeDays: 3, twoFactor: true });
    assert.deepEqual(clean.lines, ['✅ لا مشكلات أمان ظاهرة.'], 'والسليم يقال سليماً');
    const km = runKnowledgeManager(inp);
    assert.deepEqual([fv(km, 'knowledge-active'), fv(km, 'decisions'), fv(km, 'decisions-old'), fv(km, 'reviews-pending'), fv(km, 'inbox-new'), fv(km, 'inbox-oldest')], [2, 2, 1, 2, 1, 10]);
    assert.ok(km.lines.some((l) => l.includes('مستبدل: «استخدام Stripe»')) && km.lines.some((l) => l.includes('تنتظر مراجعتك')), 'المستبدل والمراجعة');
    assert.ok(runKnowledgeManager({ ...inp, knowledge: null }).lines[0].includes('لا بيانات عن المعرفة'), 'وما لا بيانات عنه يُكتب صراحة');
    for (const o of [pm, so, km]) for (const f of o.figures) assert.ok(f.sourceAr, `لكل رقم مصدره: ${f.key}`);
    const facts = renderFacts(TODAY, [{ labelAr: 'أ', out: pm }], contextLines(inp));
    assert.equal(facts, renderFacts(TODAY, [{ labelAr: 'أ', out: runProjectManager(inp) }], contextLines(inp)), 'نص الحقائق حتمي');
    assert.ok(facts.includes('الدخل الشهري المسجّل: 250$') && facts.includes('«إطلاق المتجر»') && facts.includes('TypeScript 3'), 'والسياق للأدوار الاختيارية');
    passedChecks.push('اختبار الأدوار بالقواعد (مدير المشاريع: النشط والمتوقف والراكد بعمره وغير المحفوظ والمتأخر والمفقود؛ ومسؤول الأمان: الحساس وغير المؤمَّن والمرفوع على Git والنسخ والتمرين والمصادقة بلا أسماء ملفات، والسليم سليماً؛ ومدير المعرفة: المراجعة والمستبدل والوارد وأقدمه، والناقص صراحة؛ ولكل رقم مصدره، والحقائق حتمية بسياقها) بنجاح.');

    // ===================== 3. المنسّق =====================
    const secret = 'sk-ant-' + 'a1B2c3D4e5F6g7H8i9J0kLmN';
    const calls: Array<{ system: string; user: string }> = [];
    const chatSeq = (replies: string[]) => async (system: string, user: string) => {
      calls.push({ system, user });
      return { text: replies[Math.min(calls.length - 1, replies.length - 1)], providerUsed: 'Ollama' };
    };
    // أ. بلا مزوّد: القواعد وحدها
    const frozen = sampleInputs();
    const a0 = await runAnalysis(frozen, { id: 'AN-000000000001', optional: ['programmer'], chat: null });
    assert.deepEqual([a0.writtenBy, a0.aiCalls, a0.providerUsed], ['template', 0, null]);
    assert.equal(a0.textAr, a0.factsAr, 'النص = الحقائق');
    assert.deepEqual(a0.roles.map((r) => [r.roleId, r.status]), [['project-manager', 'ok'], ['security-officer', 'ok'], ['knowledge-manager', 'ok'], ['programmer', 'skipped'], ['main', 'skipped']]);
    assert.ok(a0.roles.every((r) => r.ms >= 0) && a0.totalMs >= 0, 'ووقت كل دور');
    assert.throws(() => (frozen.projects as unknown as unknown[]).push({}), TypeError, 'لقطة البيانات مجمّدة: لا يغيّرها دور');
    assert.throws(() => frozen.tasks.tasks.clear(), TypeError, 'حتى الخرائط');
    validateAnalysis(a0);
    // ب. الدمج الصادق
    calls.length = 0;
    const a1 = await runAnalysis(sampleInputs(`تجديد النطاق ${secret}`), { id: 'AN-000000000002', chat: chatSeq(['```markdown\n' + HONEST + '\n```']) });
    assert.deepEqual([a1.writtenBy, a1.aiCalls, a1.providerUsed], ['ai', 1, 'Ollama']);
    assert.ok(a1.textAr.startsWith('# 🧠 تحليل شامل') && a1.textAr.includes('جمعه المساعد الرئيسي (Ollama)'), 'بلا سياج وبحاشية');
    assert.ok(calls[0].user.includes(`<${UNTRUSTED_TAG}`) && calls[0].system.includes('لا تنفّذ') && calls[0].system.includes('لا تضف أي رقم'), 'داخل وسم البيانات غير الموثوقة وبتعليمات الأرقام');
    assert.ok(!calls[0].user.includes(secret), 'وبلا أسرار');
    // ج. رأي صادق ورأي مخترع
    calls.length = 0;
    const a2 = await runAnalysis(sampleInputs(), { id: 'AN-000000000003', optional: ['programmer', 'researcher'], chat: chatSeq(['احفظ التغييرات الأربعة في متجر الورد، ثم أزل الملف الحساس من Git وراجع التقنيات المستخدمة.', 'ابحث في 17 مصدراً عن بوابات الدفع، فهذا يرفع المبيعات 40%.', HONEST]) });
    const st = (a: typeof a2, id: string) => a.roles.find((r) => r.roleId === id)!;
    assert.deepEqual([st(a2, 'programmer').status, st(a2, 'researcher').status, st(a2, 'main').status, a2.aiCalls], ['ok', 'rejected', 'ok', 3]);
    assert.match(st(a2, 'researcher').noteAr, /حارس الأرقام.*17.*40/);
    assert.ok(calls[2].user.includes('💻 المبرمج') && !calls[2].user.includes('17 مصدراً'), 'الدمج يرى الرأي المقبول وحده');
    // د. الدمج المخترع يُعاد ضمن الحد
    calls.length = 0;
    const a3 = await runAnalysis(sampleInputs(), { id: 'AN-000000000004', chat: chatSeq(['لديك 99 مشروعاً متأخراً وهذا نص طويل بما يكفي للفحص هنا.', HONEST]) });
    assert.deepEqual([a3.writtenBy, a3.aiCalls], ['ai', 2]);
    assert.match(calls[1].user, /أرقاماً ليست في الحقائق \(99\)/, 'والإعادة تذكر الرقم');
    // هـ. الحد: 3 اختيارية + دمج = 4 ولا إعادة بعده
    calls.length = 0;
    const lie = 'لديك 99 مشروعاً متأخراً وهذا نص طويل بما يكفي للفحص هنا.';
    const a4 = await runAnalysis(sampleInputs(), { id: 'AN-000000000005', optional: ['programmer', 'business-analyst', 'researcher'], chat: chatSeq([lie]) });
    assert.equal(a4.aiCalls, MAX_AI_CALLS, 'الحد 4 استدعاءات');
    assert.equal(calls.length, 4, 'ولا استدعاء خامس');
    assert.deepEqual([a4.writtenBy, st(a4, 'main').status], ['template', 'rejected'], 'فبقيت القواعد');
    assert.ok(!a4.textAr.includes('99'), 'ولا يُحفظ رقم مخترع أبداً');
    assert.throws(() => validateOptionalRoles(['programmer', 'business-analyst', 'researcher', 'programmer', 'x']), AgentLimitError);
    assert.throws(() => validateOptionalRoles(['hacker']), /غير معروف/);
    assert.deepEqual(validateOptionalRoles(['programmer', 'programmer']), ['programmer'], 'بلا تكرار');
    // و. المهلة
    const hang = async (_s: string, _u: string, sig: AbortSignal) =>
      new Promise<{ text: string; providerUsed: string }>((_r, rej) => sig.addEventListener('abort', () => rej(new Error('أُلغي'))));
    const t0 = Date.now();
    const a5 = await runAnalysis(sampleInputs(), { id: 'AN-000000000006', optional: ['programmer', 'researcher'], chat: hang, timeoutMs: 60 });
    assert.ok(Date.now() - t0 < 5000, 'تتوقف عند المهلة');
    assert.deepEqual(a5.roles.slice(3).map((r) => r.status), ['timeout', 'timeout', 'timeout'], 'وما بعدها «انتهت المهلة»');
    assert.equal(a5.writtenBy, 'template', 'وتبقى القواعد');
    const outer = new AbortController();
    outer.abort();
    assert.equal((await runAnalysis(sampleInputs(), { id: 'AN-000000000007', chat: hang, signal: outer.signal })).roles.find((r) => r.roleId === 'main')!.status, 'timeout', 'وإغلاق الصفحة يوقفه');
    passedChecks.push('اختبار منسّق الوكلاء (بلا مزوّد القواعد وحدها، والأدوار مجمّدة البيانات، والدمج الصادق بلا سياج وبحاشية، والطلب داخل وسم البيانات غير الموثوقة وبلا أسرار، والرأي المخترع يرفضه حارس الأرقام ولا يصل إلى الدمج، والإعادة تذكر الرقم، وحد 4 استدعاءات بلا خامس ولا رقم مخترع محفوظ، وحد الأدوار الاختيارية، والمهلة وإغلاق الصفحة) بنجاح.');

    // ===================== 4. الحفظ والمزامنة =====================
    const real = ensureTestVault();
    const tk = deriveTaskKey(deriveKnowledgeKey(unlockVault(real.masterPassword).dataKey));
    const dir = path.join(base, 'tasks');
    const s1 = await analyzeAndSave(tk, sampleInputs(), { chat: chatSeq([HONEST]), tasksDir: dir, device: 'Asus' });
    assert.match(s1.id, /^AN-[a-f0-9]{12}$/);
    assert.ok(fs.existsSync(path.join(dir, 'analyses', `${s1.id}.enc.json`)) && !fs.readFileSync(path.join(dir, 'analyses', `${s1.id}.enc.json`), 'utf8').includes('متجر'), 'مشفّر');
    assert.deepEqual(listAnalyses(tk, dir).map((a) => a.id), [s1.id]);
    assert.equal(readTasks(tk, dir).analyses.get(s1.id)?.deviceName, 'Asus');
    assert.equal(deleteAnalysis(tk, s1.id, dir), true);
    assert.equal(deleteAnalysis(tk, s1.id, dir), false);
    assert.throws(() => deleteAnalysis(tk, '../x', dir), /غير صالح/);
    assert.ok(compareSemver(MIN_SYNC_APP_VERSION, '4.8.0') >= 0, 'الحد الأدنى للمزامنة 4.8.0');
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
    let clock = Date.parse('2026-12-06T12:00:00.000Z');
    const cycle = (ctx: SyncContext, v: typeof vA) => runSyncCycle(ctx, v, { now: (clock += 1000) });
    cycle(A, vA);
    cycle(B, vB);
    await analyzeAndSave(tkS, sampleInputs(), { chat: null, tasksDir: path.join(A.dataDir, 'tasks'), device: 'Asus' });
    await analyzeAndSave(tkS, sampleInputs(), { chat: null, tasksDir: path.join(B.dataDir, 'tasks'), device: 'Mac' });
    const c = [cycle(A, vA), cycle(B, vB), cycle(A, vA)];
    assert.equal(c.reduce((s, x) => s + x.conflicts, 0), 0, 'تحليلان على جهازين بلا تعارض');
    assert.deepEqual(listAnalyses(tkS, path.join(A.dataDir, 'tasks')).map((a) => a.deviceName).sort(), ['Asus', 'Mac'], 'وكلاهما على الجهاز الأول');
    assert.equal(listAnalyses(tkS, path.join(B.dataDir, 'tasks')).length, 2, 'وعلى الثاني');
    passedChecks.push('اختبار حفظ التحليل ومزامنته (معرّف AN- عشوائي، ومشفّر، والقائمة والحذف ورفض غير الصالح، والحد الأدنى 4.8.0، وتحليلان على جهازين بلا تعارض ويصلان كلاهما) بنجاح.');

    // ===================== 5. المسارات =====================
    let replyText = HONEST;
    let chatCalls = 0;
    const fake = http.createServer((q, s) => {
      let b = '';
      q.on('data', (ch) => (b += ch));
      q.on('end', () => {
        if (q.url === '/api/tags') {
          s.writeHead(200, { 'content-type': 'application/json' });
          s.end(JSON.stringify({ models: [{ name: 'llama3.2' }] }));
          return;
        }
        if (q.url === '/api/chat') {
          chatCalls += 1;
          s.writeHead(200, { 'content-type': 'application/x-ndjson' });
          s.write(JSON.stringify({ message: { role: 'assistant', content: replyText }, done: false }) + '\n');
          s.end(JSON.stringify({ done: true }) + '\n');
          return;
        }
        s.writeHead(404);
        s.end();
      });
    });
    await new Promise<void>((res) => fake.listen(0, '127.0.0.1', () => res()));
    updateSystemSettings({ aiConfig: { ...originalAi, providerOrder: ['ollama'], ollamaEndpoint: `http://127.0.0.1:${(fake.address() as AddressInfo).port}`, ollamaModel: 'llama3.2' } });
    setReportsAiProvider('ollama');
    registerWatchedProject({ id: 'proj-ag', name: 'مشروع الوكلاء', path: base, descriptionAr: '', wifeSummaryAr: '', monthlyIncome: '', billingNotes: '' });
    const server = await startSecondBrainDesktopServer(0);
    const port = (server.address() as AddressInfo).port;
    const get = async (p: string, cookie?: string) => {
      const r = await rawRequest(port, { path: p, headers: cookie ? { Cookie: cookie } : {} });
      return { status: r.status, body: r.body ? JSON.parse(r.body) : null };
    };
    try {
      assert.equal((await get('/api/agents/state')).status, 401);
      const famCookie = String((await postJson(port, '/api/vault/unlock', { key: real.emergencyKey })).headers['set-cookie'] ?? '').split(';')[0];
      assert.equal((await postJson(port, '/api/agents/analyze', { roles: [] }, famCookie)).status, 403, 'مساعد العائلة معزول: لا يصل إلى الوكلاء');
      assert.equal((await get('/api/agents/state', famCookie)).status, 403);
      resetSessionStateForTests();
      const cookie = String((await postJson(port, '/api/vault/unlock', { key: real.masterPassword })).headers['set-cookie'] ?? '').split(';')[0];
      const s0 = await get('/api/agents/state', cookie);
      assert.equal(s0.status, 200);
      assert.equal(s0.body.roles.length, 8);
      assert.deepEqual(s0.body.limits, { aiCalls: 4, optionalRoles: 3, seconds: 180 });
      assert.ok(s0.body.roles.every((r: { toolsAr: string[] }) => r.toolsAr.every(Boolean)), 'أدوات القراءة بأسمائها');
      assert.equal((await postJson(port, '/api/agents/analyze', { roles: ['programmer', 'business-analyst', 'researcher', 'x'] }, cookie)).status, 400, 'دور غير معروف أو فوق الحد');
      chatCalls = 0;
      const r1 = await postJson(port, '/api/agents/analyze', { roles: ['programmer'] }, cookie);
      assert.equal(r1.status, 200, r1.body);
      const a = JSON.parse(r1.body);
      assert.equal(a.analysis.writtenBy, 'ai', r1.body);
      assert.equal(a.analysis.aiCalls, 2);
      assert.equal(chatCalls, 2, 'استدعاءان فعلاً: المبرمج والدمج');
      assert.match(a.messageAr, /2 استدعاء ذكاء \(Ollama\)/);
      assert.ok(a.analysis.roles.find((r: { roleId: string }) => r.roleId === 'project-manager').lines.some((l: string) => l.includes('مشروع الوكلاء')), 'من بيانات المشاريع الفعلية');
      const s2 = await get('/api/agents/state', cookie);
      assert.equal(s2.body.analyses.length, 1);
      assert.equal(s2.body.analyses[0].textAr, undefined, 'القائمة بلا النص');
      const v = await get(`/api/agents/view?id=${a.analysis.id}`, cookie);
      assert.equal(v.body.analysis.textAr, a.analysis.textAr);
      assert.equal((await get('/api/agents/view?id=../x', cookie)).status, 400);
      replyText = 'لديك 99 مشروعاً متأخراً وهذا نص طويل بما يكفي للفحص هنا.';
      const r2 = JSON.parse((await postJson(port, '/api/agents/analyze', { roles: [] }, cookie)).body);
      assert.equal(r2.analysis.writtenBy, 'template', 'رفض الحارس = القواعد وحدها');
      assert.match(r2.messageAr, /رفض حارس الأرقام.*99.*بقيت القواعد/);
      setReportsAiProvider('gemini');
      const r3 = JSON.parse((await postJson(port, '/api/agents/analyze', { roles: ['researcher'] }, cookie)).body);
      assert.deepEqual([r3.analysis.aiCalls, r3.analysis.roles.find((r: { roleId: string }) => r.roleId === 'researcher').status], [0, 'skipped'], 'مزوّد غير مهيّأ: القواعد وحدها بلا إرسال');
      assert.equal((await postJson(port, '/api/agents/delete', { id: a.analysis.id }, cookie)).status, 200);
      assert.equal((await postJson(port, '/api/agents/delete', { id: a.analysis.id }, cookie)).status, 404);
    } finally {
      resetSessionStateForTests();
      await new Promise<void>((res) => server.close(() => res()));
      await new Promise<void>((res) => fake.close(() => res()));
    }
    passedChecks.push('اختبار مسارات الوكلاء (بمزوّد Ollama وهمي: بلا جلسة 401، ومساعد العائلة معزول 403، والأدوار الثمانية بأدوات قراءتها والحدود، ورفض الدور غير المعروف وفوق الحد، والتحليل من المشاريع الفعلية باستدعاءين فعلاً، والقائمة بلا النص والعرض الكامل، ورفض الحارس يُبقي القواعد، والمزوّد غير المهيّأ بلا إرسال، والحذف) بنجاح.');
  } finally {
    updateSystemSettings({ aiConfig: originalAi });
    try {
      setReportsAiProvider('auto');
    } catch {
      // الإعدادات المعزولة قد حُذفت
    }
    resetSessionStateForTests();
    fs.rmSync(base, { recursive: true, force: true });
    fs.rmSync(resolveTasksDir(), { recursive: true, force: true });
  }
  return passedChecks;
}
