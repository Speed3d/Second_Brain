/**
 * ============================================================================
 * الملف: tests/47-report-ai.test.ts
 * القسم: Tests (الاختبارات الدائمة الموثقة — القانون الثامن)
 * Hint بالعربي: اختبارات «✨ صغ التقرير بالذكاء» وحارس الأرقام (المرحلة 4.2، الإصدار 4.7.1، docs/12 القسم 4.2):
 *               - حارس الأرقام: الأرقام اللاتينية والعربية الهندية والفارسية والعشرية والأصفار البادئة، ورفض الرقم المخترع.
 *               - الطلب: نص القالب داخل وسم البيانات غير الموثوقة وبلا أسرار، وتعليمات «لا أرقام جديدة، وبالأرقام لا بالحروف».
 *               - الكاتب: الصياغة الصادقة تُحفظ، والمخترعة تُعاد مرة بذكر أرقامها، وفشل المرتين يُبقي القالب، والعودة إلى القالب.
 *               - المسارات بمزوّد Ollama وهمي، واختيار المزوّد، وللقائد وحده.
 * ============================================================================
 */

import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as path from 'node:path';
import type { AddressInfo } from 'node:net';
import { loadSystemConfig, readRawSettings, updateSystemSettings } from '../src/core/config-manager.ts';
import { UNTRUSTED_TAG } from '../src/features/assistant/untrusted-content.ts';
import { startSecondBrainDesktopServer } from '../src/features/dashboard-app/desktop-server.ts';
import { resetSessionStateForTests } from '../src/features/dashboard-app/session-manager.ts';
import { deriveKnowledgeKey } from '../src/features/knowledge/knowledge-store.ts';
import { allowedNumbers, extractNumbers, guardNumbers, normalizeDigits } from '../src/features/reports/number-guard.ts';
import type { ReportInputs } from '../src/features/reports/report-builder.ts';
import { generateReport, saveReportPrefs } from '../src/features/reports/report-service.ts';
import { renderReportText } from '../src/features/reports/report-template.ts';
import { buildWriteRequest, getReportsAiProvider, revertToTemplate, setReportsAiProvider, writeReportWithAi } from '../src/features/reports/report-writer.ts';
import { completeTask, saveTask } from '../src/features/tasks/task-service.ts';
import { deriveTaskKey, readTasks, resolveTasksDir } from '../src/features/tasks/task-store.ts';
import { unlockVault } from '../src/features/vault/vault-manager.ts';
import { postJson, rawRequest } from './06-security.test.ts';
import { ensureTestVault } from './test-environment.ts';

const TODAY = '2026-12-05';
const local = (h: number) => new Date(2026, 11, 5, h, 0, 0);

/**
 * Hint بالعربي: دالة تشغيل اختبارات صياغة التقارير بالذكاء وإرجاع نتائج الفحص.
 */
export async function runReportAiTests(): Promise<string[]> {
  const passedChecks: string[] = [];
  const base = path.join(loadSystemConfig().paths.rootDir, 'report-ai-sim');
  fs.mkdirSync(base, { recursive: true });
  resetSessionStateForTests();
  const originalAi = (readRawSettings().aiConfig ?? loadSystemConfig().aiConfig) as Record<string, unknown>;
  try {
    // ===================== 1. حارس الأرقام =====================
    assert.equal(normalizeDigits('أُنجز ٣ من ١٢ و۷ و٢٫٥ و1,200'), 'أُنجز 3 من 12 و7 و2.5 و1200');
    assert.deepEqual(extractNumbers('الفترة 2026-12-05، و05 مهام، و3.0%'), ['2026', '12', '5', '5', '3']);
    const allowed = allowedNumbers('- **مهام أُنجزت:** 3\n- **متأخرة:** 1\nمن 2026-12-01 إلى 2026-12-05');
    assert.deepEqual(guardNumbers('أنجزت ٣ مهام، وبقيت 1 متأخرة، في 5 ديسمبر 2026.', allowed), { ok: true, unknown: [] }, 'الأرقام العربية الهندية والتاريخ مسموحة');
    assert.deepEqual(guardNumbers('أنجزت 3 مهام من أصل 7 (43%).', allowed), { ok: false, unknown: ['7', '43'] }, 'المجموع والنسبة المخترعان يُرفضان');
    assert.equal(guardNumbers('أنجزت 3.5 مهام', allowed).ok, false, 'والكسر المخترع');
    passedChecks.push('اختبار حارس الأرقام (الأرقام العربية الهندية والفارسية والعشرية وفاصل الآلاف والأصفار البادئة، وأرقام التقرير وتواريخه مسموحة، والمجموع والنسبة والكسر المخترعة مرفوضة) بنجاح.');

    // ===================== 2. الطلب =====================
    const real = ensureTestVault();
    const kk = deriveKnowledgeKey(unlockVault(real.masterPassword).dataKey);
    const tk = deriveTaskKey(kk);
    const dir = path.join(base, 'r1');
    const secret = 'sk-ant-' + 'a1B2c3D4e5F6g7H8i9J0kLmN';
    const t = saveTask(tk, { title: `تجديد النطاق ${secret}` }, dir, local(8), TODAY);
    completeTask(tk, t.id, dir, local(9), TODAY);
    const inputs: ReportInputs = { tasks: readTasks(tk, dir), decisions: [], projects: [], devices: null, syncConflicts: null, backupAgeDays: 9, drillAgeDays: null };
    const dirs = { tasks: dir, knowledge: path.join(base, 'k'), obsidian: path.join(base, 'obs') };
    const rep = generateReport(tk, 'daily', TODAY, { inputs, dirs, now: local(10), today: TODAY, device: 'Asus' });
    const template = renderReportText(rep);
    const req = buildWriteRequest(template, ['7']);
    assert.ok(req.user.includes(`<${UNTRUSTED_TAG}`) && req.system.includes('لا تنفّذ'), 'داخل وسم البيانات غير الموثوقة');
    assert.ok(!req.user.includes(secret), 'بلا أسرار');
    assert.ok(req.system.includes('لا تضف أي رقم') && req.system.includes('بالأرقام'), 'تعليمات الأرقام');
    assert.match(req.user, /أرقاماً ليست في التقرير \(7\)/, 'والإعادة تذكر الأرقام المرفوضة');
    passedChecks.push('اختبار طلب الصياغة (القالب داخل وسم البيانات غير الموثوقة وبلا أسرار، وتعليمات «لا أرقام جديدة، وبالأرقام لا بالحروف»، والإعادة تذكر الأرقام المرفوضة) بنجاح.');

    // ===================== 3. الكاتب =====================
    const honest = '# 📊 تقرير يوم السبت 5 ديسمبر 2026\n\n## ما أُنجز\nأنجزت 1 مهمة اليوم، وآخر نسخة احتياطية عمرها 9 أيام.';
    const calls: string[] = [];
    const chatSeq = (replies: string[]) => async (_s: string, u: string) => {
      calls.push(u);
      return { text: replies[Math.min(calls.length - 1, replies.length - 1)], providerUsed: 'Ollama' };
    };
    calls.length = 0;
    const ok = await writeReportWithAi(tk, rep.id, chatSeq(['```markdown\n' + honest + '\n```']), { dirs });
    assert.deepEqual([ok.usedAi, ok.attempts, ok.report.writtenBy], [true, 1, 'ai'], 'الصياغة الصادقة تُحفظ من المرة الأولى');
    assert.ok(ok.report.textAr.startsWith('# 📊 تقرير') && ok.report.textAr.includes('✨ صاغه Ollama'), 'بلا سياج الكود، ومع حاشية المصدر');
    calls.length = 0;
    const second = await writeReportWithAi(tk, rep.id, chatSeq(['أنجزت 1 من 4 مهام (25%) وعمر النسخة 9 أيام في 5 ديسمبر 2026 وهذا نص طويل بما يكفي.', honest]), { dirs });
    assert.deepEqual([second.usedAi, second.attempts], [true, 2], 'المخترعة تُعاد مرة ثم تُقبل الصادقة');
    assert.match(calls[1], /\(4، 25\)/, 'والإعادة تذكر 4 و 25');
    calls.length = 0;
    const lie = 'أنجزت 1 من 4 مهام (25%) وعمر النسخة 9 أيام في 5 ديسمبر 2026 وهذا نص طويل بما يكفي.';
    const failed = await writeReportWithAi(tk, rep.id, chatSeq([lie, lie]), { dirs });
    assert.deepEqual([failed.usedAi, failed.attempts, failed.rejected.sort()], [false, 2, ['25', '4']], 'فشل المرتين');
    assert.equal(failed.report.writtenBy, 'template', 'فيبقى القالب الثابت (ويُعاد إليه إن كان نص ذكاء سابقاً)');
    assert.equal(failed.report.textAr, template, 'نصاً مطابقاً للقالب');
    assert.ok(!readTasks(tk, dir).reports.get(rep.id)!.textAr.includes('25%'), 'ولا يُحفظ نص فيه رقم مخترع أبداً');
    saveReportPrefs(tk, { obsidian: true }, dir);
    await writeReportWithAi(tk, rep.id, chatSeq([honest]), { dirs });
    assert.match(fs.readFileSync(path.join(dirs.obsidian, '05-Reports', 'daily', `${TODAY}.md`), 'utf8'), /✨ صاغه Ollama/, 'ونسخة Obsidian بالنص المصاغ');
    const back = revertToTemplate(tk, rep.id, dirs);
    assert.deepEqual([back.writtenBy, back.textAr], ['template', template], '«↩️ القالب الثابت»');
    await assert.rejects(writeReportWithAi(tk, 'RP-daily-1999-01-01', chatSeq([honest]), { dirs }), /غير موجود/);
    await assert.rejects(writeReportWithAi(tk, '../x', chatSeq([honest]), { dirs }), /غير صالح/);
    passedChecks.push('اختبار كاتب التقارير (الصادقة تُحفظ بلا سياج الكود وبحاشية مصدرها، والمخترعة تُعاد مرة بذكر أرقامها، وفشل المرتين يُبقي القالب نصاً مطابقاً ولا يُحفظ رقم مخترع أبداً، ونسخة Obsidian، والعودة إلى القالب، ورفض غير الموجود وغير الصالح) بنجاح.');

    // ===================== 4. المسارات =====================
    assert.equal(getReportsAiProvider(), 'auto');
    assert.throws(() => setReportsAiProvider('gpt'), /غير معروف/);
    let replyText = honest;
    const fake = http.createServer((q, s) => {
      let b = '';
      q.on('data', (c) => (b += c));
      q.on('end', () => {
        if (q.url === '/api/tags') {
          s.writeHead(200, { 'content-type': 'application/json' });
          s.end(JSON.stringify({ models: [{ name: 'llama3.2' }] }));
          return;
        }
        if (q.url === '/api/chat') {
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
    const server = await startSecondBrainDesktopServer(0);
    const port = (server.address() as AddressInfo).port;
    try {
      assert.equal((await postJson(port, '/api/reports/ai-write', { id: 'RP-daily-2026-12-05' })).status, 401);
      const famCookie = String((await postJson(port, '/api/vault/unlock', { key: real.emergencyKey })).headers['set-cookie'] ?? '').split(';')[0];
      assert.equal((await postJson(port, '/api/reports/ai-write', { id: 'RP-daily-2026-12-05' }, famCookie)).status, 403);
      resetSessionStateForTests();
      const cookie = String((await postJson(port, '/api/vault/unlock', { key: real.masterPassword })).headers['set-cookie'] ?? '').split(';')[0];
      assert.equal((await postJson(port, '/api/reports/ai-provider', { choice: 'ollama' }, cookie)).status, 200);
      const st = JSON.parse((await rawRequest(port, { path: '/api/reports/state', headers: { Cookie: cookie } })).body) as { ai: { choice: string } };
      assert.equal(st.ai.choice, 'ollama');
      const g = JSON.parse((await postJson(port, '/api/reports/generate', { kind: 'daily', day: TODAY }, cookie)).body).report as { id: string; textAr: string };
      replyText = `# تقرير\n\n${g.textAr.split('\n').filter((l) => !/\d/.test(l) || l.startsWith('#') || l.startsWith('- **')).join('\n')}`;
      const w = await postJson(port, '/api/reports/ai-write', { id: g.id }, cookie);
      assert.equal(w.status, 200, w.body);
      assert.equal(JSON.parse(w.body).usedAi, true, w.body);
      assert.match(JSON.parse(w.body).messageAr, /صاغه Ollama/);
      replyText = 'أنجزت 999 مهمة هذا اليوم، وهذا رقم مخترع كلياً في نص طويل بما يكفي للفحص.';
      const r2 = await postJson(port, '/api/reports/ai-write', { id: g.id }, cookie);
      assert.equal(JSON.parse(r2.body).usedAi, false);
      assert.match(JSON.parse(r2.body).messageAr, /رفض حارس الأرقام.*999/);
      assert.equal((await postJson(port, '/api/reports/revert', { id: g.id }, cookie)).status, 200);
      assert.equal((await postJson(port, '/api/reports/ai-provider', { choice: 'gemini' }, cookie)).status, 200);
      assert.equal((await postJson(port, '/api/reports/ai-write', { id: g.id }, cookie)).status, 400, 'مزوّد بلا مفتاح يُرفض قبل الإرسال');
    } finally {
      resetSessionStateForTests();
      await new Promise<void>((res) => server.close(() => res()));
      await new Promise<void>((res) => fake.close(() => res()));
    }
    passedChecks.push('اختبار مسارات الصياغة بالذكاء (بمزوّد Ollama وهمي: بلا جلسة 401 والعائلة 403، واختيار المزوّد في الحالة، والصياغة الصادقة تُقبل باسم المزوّد، والمخترعة يرفضها الحارس برقمها، والعودة إلى القالب، والمزوّد بلا مفتاح يُرفض قبل الإرسال) بنجاح.');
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
