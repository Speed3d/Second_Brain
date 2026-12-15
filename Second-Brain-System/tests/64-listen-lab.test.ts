/**
 * ============================================================================
 * الملف: tests/64-listen-lab.test.ts
 * القسم: Tests (الاختبارات الدائمة الموثقة — القانون الثامن)
 * Hint بالعربي: أدوات السماع لـ«سندس»: التنزيل بالبصمة، وكشف الاسم في النص، وحماية صفحة القياس.
 *               لا ميكروفون ولا نماذج ولا إنترنت: المحرك وهمي والتنزيل من خادم محلي.
 * ============================================================================
 */

import * as assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as http from 'node:http';
import type { AddressInfo } from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { downloadVerified, LISTEN_MODELS } from '../src/tools/install-listen-tools.ts';

const TOOLS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'tools');

/**
 * Hint بالعربي: دالة تشغيل أمر وإرجاع خرجه، أو null إن لم يكن البرنامج موجوداً.
 */
function run(command: string, args: string[]): Promise<{ code: number | null; out: string } | null> {
  return new Promise((resolve) => {
    const child = spawn(command, args, { env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' } });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (out += d));
    child.on('error', () => resolve(null));
    child.on('close', (code) => resolve({ code, out }));
  });
}

/**
 * Hint بالعربي: الدالة الرئيسية لاختبارات أدوات السماع.
 */
export async function runListenLabTests(): Promise<string[]> {
  const passedChecks: string[] = [];

  // 1) التنزيل: البصمة المطابقة تُقبل، وغيرها يُحذف ولا يُستعمل
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-listen-'));
  let hits = 0;
  const ranges: Array<string | undefined> = [];
  const server = http.createServer((req, res) => {
    hits++;
    if (req.url === '/cut') {
      // ينقطع الاتصال بعد 5 بايت في المرة الأولى، ثم يُطلب الباقي فقط
      ranges.push(req.headers.range);
      if (ranges.length === 1) {
        res.writeHead(200, { 'Content-Length': '11' });
        res.write('model', () => setTimeout(() => res.destroy(), 50));
      } else {
        res.writeHead(206);
        res.end('-bytes');
      }
      return;
    }
    res.end('model-bytes');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/m`;
    const good = createHash('sha256').update('model-bytes').digest('hex');
    const target = path.join(dir, 'm.onnx');
    await assert.rejects(downloadVerified(url, target, '0'.repeat(64)), /بصمة/);
    assert.deepEqual(fs.readdirSync(dir), [], 'لا يبقى ملف غير مطابق ولا ناقص');
    await downloadVerified(url, target, good);
    assert.equal(fs.readFileSync(target, 'utf-8'), 'model-bytes');
    await downloadVerified(url, target, good);
    assert.equal(hits, 2, 'الموجود السليم لا يُنزَّل ثانية');
    const resumed = path.join(dir, 'r.onnx');
    await downloadVerified(url.replace('/m', '/cut'), resumed, good, 3, 1);
    assert.equal(fs.readFileSync(resumed, 'utf-8'), 'model-bytes');
    assert.deepEqual(ranges, [undefined, 'bytes=5-'], 'يُطلب الباقي فقط');
    assert.ok(LISTEN_MODELS.every((m) => /^[0-9a-f]{64}$/.test(m.sha256)), 'لكل نموذج بصمة');
  } finally {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
  passedChecks.push('اختبار تنزيل أدوات السماع (البصمة المخالفة تُرفض وتُحذف، والموجود السليم لا يُعاد، والمنقطع يُكمَل من حيث توقف) بنجاح.');

  // 2) المنطق وحماية الصفحة، في Python نفسه وبلا مكتبات
  const script = path.join(TOOLS, 'listen-lab.py');
  const attempts: Array<[string, string[]]> = process.platform === 'win32' ? [['py', ['-3']], ['python', []]] : [['python3.12', []], ['python3', []]];
  let result: { code: number | null; out: string } | null = null;
  for (const [command, args] of attempts) {
    result = await run(command, [...args, '-I', script, '--self-check']);
    if (result) break;
  }
  if (result) {
    assert.equal(result.code, 0, result.out);
    assert.match(result.out, /^ok/m);
    passedChecks.push('اختبار تجربة السماع (كشف «سندس» وما يشبهها، ورفض كل طلب بلا رمز الجلسة، وإذن صاحب الصوت، وحذف كل شيء) بنجاح.');
  } else {
    passedChecks.push('اختبار تجربة السماع: لم يُشغَّل، لأن Python غير موجود على هذا الجهاز.');
  }

  // 3) الصفحة: بلا مصادر خارجية، وكل نص يُعرض نصاً لا HTML
  const page = fs.readFileSync(path.join(TOOLS, 'listen-lab.html'), 'utf-8');
  assert.doesNotMatch(page, /innerHTML|insertAdjacentHTML|https?:\/\//);
  passedChecks.push('اختبار صفحة تجربة السماع (بلا مصادر خارجية، والنص المسموع لا يُنفَّذ) بنجاح.');
  return passedChecks;
}
