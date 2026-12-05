/**
 * ============================================================================
 * الملف: tests/40-task-suggest.test.ts
 * القسم: Tests (الاختبارات الدائمة الموثقة — القانون الثامن)
 * Hint بالعربي: اختبارات الاقتراح الذكي «أضيفها كمهمة؟» بعد رد المساعد (المرحلة 3.4، الإصدار 4.4.2):
 *               - المواعيد بالعربية (اليوم، وغداً، وبعد غد، وبعد N أيام، والأسبوع القادم، وأيام الأسبوع، والتواريخ).
 *               - المصادر: نيّة صريحة في السؤال لا الأسئلة، وبنود قسم «الخطوات التالية» و«- [ ]» في الرد لا كل قائمة.
 *               - العنوان والمشروع والأولوية، ولا تكرار ولا ما يطابق مهمة مفتوحة، والحد الأقصى.
 *               - من البداية للنهاية بمزوّد وهمي: الاقتراح في حدث done للقائد وحده، ولا يُنشأ شيء بلا موافقة.
 * ============================================================================
 */

import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import { loadSystemConfig, readRawSettings, registerWatchedProject, updateSystemSettings } from '../src/core/config-manager.ts';
import { startSecondBrainDesktopServer } from '../src/features/dashboard-app/desktop-server.ts';
import { suggestedTasksFor } from '../src/features/dashboard-app/routes/assistant-routes.ts';
import { resetSessionStateForTests } from '../src/features/dashboard-app/session-manager.ts';
import { deriveKnowledgeKey } from '../src/features/knowledge/knowledge-store.ts';
import { deriveTaskKey, readTasks, resolveTasksDir } from '../src/features/tasks/task-store.ts';
import { SUGGEST_LIMIT, cleanTitle, normalizeAr, parseDueAr, suggestTasks } from '../src/features/tasks/task-suggest.ts';
import { unlockVault } from '../src/features/vault/vault-manager.ts';
import { startFakeAiServer } from './07-integration.test.ts';
import { postJson } from './06-security.test.ts';
import { ensureTestVault } from './test-environment.ts';

const TODAY = '2026-12-05'; // سبت
const P = [
  { id: 'sb', name: 'Second Brain' },
  { id: 'shop', name: 'متجر الورد' },
];
const S = (question: string, answer = '', openTitles: string[] = []) => suggestTasks({ question, answer, today: TODAY, projects: P, openTitles });

/**
 * Hint بالعربي: دالة تشغيل اختبارات الاقتراح الذكي وإرجاع نتائج الفحص.
 */
export async function runTaskSuggestTests(): Promise<string[]> {
  const passedChecks: string[] = [];
  resetSessionStateForTests();

  // ===================== 1. المواعيد =====================
  assert.equal(normalizeAr('غداً الأسبوع الجمعة'), 'غدا الاسبوع الجمعه');
  const due = (s: string) => parseDueAr(s, TODAY);
  assert.equal(due('اليوم'), '2026-12-05');
  assert.equal(due('غداً'), '2026-12-06');
  assert.equal(due('بكرة'), '2026-12-06');
  assert.equal(due('بعد غد'), '2026-12-07');
  assert.equal(due('بعد 3 أيام'), '2026-12-08');
  assert.equal(due('بعد يومين'), '2026-12-07');
  assert.equal(due('الأسبوع القادم'), '2026-12-12');
  assert.equal(due('يوم الأحد'), '2026-12-06', 'أول أحد قادم');
  assert.equal(due('السبت'), '2026-12-12', 'اليوم سبت: السبت القادم لا اليوم');
  assert.equal(due('الجمعة القادمة'), '2026-12-11');
  assert.equal(due('قبل 10 ديسمبر'), '2026-12-10');
  assert.equal(due('في 3 يناير'), '2027-01-03', 'شهر مضى: السنة القادمة');
  assert.equal(due('15/1'), '2027-01-15');
  assert.equal(due('2026-12-20'), '2026-12-20');
  assert.equal(due('31/2'), null, 'تاريخ غير صالح');
  assert.equal(due('أحد الملفات'), null, '«أحد» بلا «ال» ولا «يوم» ليست الأحد');
  assert.equal(due('بلا موعد'), null);
  assert.equal(cleanTitle('1. **مراجعة** الواجهة الأسبوع القادم.', true), 'مراجعة الواجهة');
  assert.equal(cleanTitle('- [ ] `تحديث` الوثائق قبل 2026-12-20', true), 'تحديث الوثائق');
  assert.ok(cleanTitle('أ'.repeat(300), false).length <= 121, 'العنوان الطويل يُقصّ');
  passedChecks.push('اختبار مواعيد الاقتراح بالعربية (اليوم، وغداً وبكرة، وبعد غد، وبعد N أيام بالرقم والكلمة، والأسبوع القادم، وأيام الأسبوع القادمة لا اليوم، والتاريخ بالشهر والسنة القادمة إن مضى، و 15/1 و ISO، ورفض غير الصالح و«أحد الملفات»، وتنظيف العنوان من التنسيق والموعد) بنجاح.');

  // ===================== 2. المصادر والعنوان =====================
  assert.deepEqual(S('ذكّرني بتجديد النطاق غداً'), [{ title: 'تجديد النطاق', due: '2026-12-06', projectId: null, priority: 'normal', source: 'question' }]);
  const urgent = S('لازم أراجع عقد متجر الورد يوم الأحد، عاجل');
  assert.equal(urgent[0].projectId, 'shop', 'المشروع من اسمه');
  assert.equal(urgent[0].priority, 'high', '«عاجل» أولوية عالية');
  assert.ok(!urgent[0].title.includes('عاجل') && !urgent[0].title.includes('الأحد'), 'ولا تبقى «عاجل» ولا الموعد في العنوان');
  assert.equal(S('مهمة: شراء خادم جديد 15/1')[0].due, '2027-01-15');
  const clause = S('ذكّرني بتجديد نطاق متجر الورد غداً، وساعدني بخطة للأسبوع');
  assert.deepEqual([clause[0].title, clause[0].due, clause[0].projectId], ['تجديد نطاق متجر الورد', '2026-12-06', 'shop'], 'المهمة حتى الفاصلة (ISS-062)');
  assert.deepEqual([S('ذكرني بالاتصال بالبنك، الأحد')[0].title, S('ذكرني بالاتصال بالبنك، الأحد')[0].due], ['الاتصال بالبنك', '2026-12-06'], 'والموعد بعد الفاصلة يُقرأ');
  assert.equal(S('لا تنسَ أن ترسل الفاتورة بعد 3 أيام')[0].due, '2026-12-08');
  assert.deepEqual(S('كيف أجدد النطاق؟'), [], 'السؤال ليس مهمة');
  assert.deepEqual(S('هل لازم أن أجدد النطاق'), [], 'ولا السؤال بلا علامة استفهام');
  assert.deepEqual(S('أريد أن أعرف ما هو Kanban'), [], '«أريد» وحدها ليست نيّة مهمة');
  assert.deepEqual(S('اشرح لي', 'شرح:\n- النقطة الأولى\n- النقطة الثانية'), [], 'قائمة شرح ليست مهام');
  const plan = S(
    'ساعدني في خطة Second Brain',
    'إليك الخطة.\n\n## الخطوات التالية\n1. **كتابة** اختبارات المزامنة قبل 10 ديسمبر\n2. مراجعة الواجهة الأسبوع القادم\n3. رفع الإصدار\n\nهذه فقرة عادية بعدها تُنهي القسم.\n- بند ليس مهمة\n\n- [ ] تحديث الوثائق 2026-12-20',
    ['رفع  الإصدار']
  );
  assert.deepEqual(
    plan.map((x) => [x.title, x.due, x.projectId, x.source]),
    [
      ['كتابة اختبارات المزامنة', '2026-12-10', 'sb', 'answer'],
      ['مراجعة الواجهة', '2026-12-12', 'sb', 'answer'],
      ['تحديث الوثائق', '2026-12-20', 'sb', 'answer'],
    ],
    'بنود «الخطوات التالية» و«- [ ]»، بمشروع السؤال، بلا المهمة المفتوحة «رفع الإصدار» ولا بند ما بعد الفقرة'
  );
  const many = S('خطة', '**المهام:**\n' + Array.from({ length: 9 }, (_, i) => `- مهمة رقم ${i + 1}`).join('\n') + '\n- مهمة رقم 1');
  assert.equal(many.length, SUGGEST_LIMIT, 'الحد الأقصى');
  assert.equal(new Set(many.map((x) => x.title)).size, many.length, 'بلا تكرار');
  assert.deepEqual(S('ذكرني بـ ', ''), [], 'العنوان القصير لا يُقترح');
  passedChecks.push('اختبار مصادر الاقتراح (نيّة صريحة في السؤال: ذكّرني، ولازم، ولا تنسَ، ومهمة:، لا الأسئلة ولا «أريد»، وبنود «الخطوات التالية» و«- [ ]» في الرد لا قائمة الشرح ولا ما بعد فقرة عادية، والمشروع من اسمه أو من السؤال، و«عاجل» أولوية، ولا ما يطابق مهمة مفتوحة، ولا تكرار، والحد الأقصى) بنجاح.');

  // ===================== 3. من البداية للنهاية =====================
  const real = ensureTestVault();
  const commander = unlockVault(real.masterPassword);
  const tk = deriveTaskKey(deriveKnowledgeKey(commander.dataKey));
  registerWatchedProject({ id: 'proj-s', name: 'مشروع الاقتراح', path: loadSystemConfig().paths.rootDir, descriptionAr: '', wifeSummaryAr: '', monthlyIncome: '0', billingNotes: '' });
  const originalAi = (readRawSettings().aiConfig ?? loadSystemConfig().aiConfig) as Record<string, unknown>;
  const fake = await startFakeAiServer();
  const server = await startSecondBrainDesktopServer(0);
  const port = (server.address() as AddressInfo).port;
  try {
    updateSystemSettings({ aiConfig: { ...originalAi, providerOrder: ['ollama'], ollamaEndpoint: fake.baseUrl, ollamaModel: 'llama3.2' } });
    const doneEvent = (raw: string) => JSON.parse(raw.split('event: done\ndata: ')[1].split('\n')[0]) as { suggestedTasks: Array<{ title: string; due: string; projectId: string | null }> };
    const cookie = String((await postJson(port, '/api/vault/unlock', { key: real.masterPassword })).headers['set-cookie'] ?? '').split(';')[0];
    const before = readTasks(tk).tasks.size;
    const r = await postJson(port, '/api/assistant/stream', { question: 'ذكّرني بتجديد عقد مشروع الاقتراح غداً', mode: 'commander' }, cookie);
    assert.equal(r.status, 200, r.body);
    const sug = doneEvent(r.body).suggestedTasks;
    assert.equal(sug.length, 1, r.body);
    assert.equal(sug[0].title, 'تجديد عقد مشروع الاقتراح');
    assert.equal(sug[0].projectId, 'proj-s');
    assert.equal(readTasks(tk).tasks.size, before, 'لا يُنشأ شيء بلا موافقة');
    const full = await postJson(port, '/api/assistant', { question: 'ذكّرني بتجديد عقد مشروع الاقتراح غداً', mode: 'commander' }, cookie);
    assert.equal(JSON.parse(full.body).suggestedTasks.length, 1, 'والرد الكامل كذلك');
    // الموافقة من البطاقة = حفظ مهمة عادي، فلا يُقترح مرة ثانية
    const saved = await postJson(port, '/api/tasks/save', { title: sug[0].title, due: sug[0].due, projectId: sug[0].projectId }, cookie);
    assert.equal(saved.status, 200, saved.body);
    const again = await postJson(port, '/api/assistant/stream', { question: 'ذكّرني بتجديد عقد مشروع الاقتراح غداً', mode: 'commander' }, cookie);
    assert.deepEqual(doneEvent(again.body).suggestedTasks, [], 'ما صار مهمة مفتوحة لا يُقترح ثانية');
    resetSessionStateForTests();
    const famCookie = String((await postJson(port, '/api/vault/unlock', { key: real.emergencyKey })).headers['set-cookie'] ?? '').split(';')[0];
    const fam = await postJson(port, '/api/assistant/stream', { question: 'ذكّريني بموعد الطبيب غداً', mode: 'wife_emergency' }, famCookie);
    assert.deepEqual(doneEvent(fam.body).suggestedTasks, [], 'العائلة لا ترى اقتراح المهام');
    assert.deepEqual(suggestedTasksFor(null, 'commander', 'ذكّرني بشيء مهم غداً', ''), [], 'بلا جلسة لا اقتراح');
    assert.deepEqual(suggestedTasksFor({ vault: commander } as never, 'wife_emergency', 'ذكّرني بشيء مهم غداً', ''), [], 'ولا في وضع العائلة');
  } finally {
    updateSystemSettings({ aiConfig: originalAi });
    resetSessionStateForTests();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await fake.close();
    fs.rmSync(resolveTasksDir(), { recursive: true, force: true });
  }
  passedChecks.push('اختبار الاقتراح من البداية للنهاية (بمزوّد Ollama وهمي: المهمة المقترحة بمشروعها في حدث done والرد الكامل للقائد، ولا يُنشأ شيء بلا موافقة، والموافقة حفظ عادي فلا يُقترح ثانية، ولا اقتراح للعائلة ولا بلا جلسة) بنجاح.');
  return passedChecks;
}
