/**
 * ============================================================================
 * الملف: src/tools/install-listen-tools.ts
 * القسم: Tools (تنزيل أدوات السماع لـ«سندس» على جهاز، انظر docs/22)
 * Hint بالعربي: ينشئ بيئة Python معزولة في vendor/listen-venv وينزّل النماذج إلى vendor/listen-models
 *               (غير مرفوعين إلى Git). نحو 570 ميغابايت من PyPI و GitHub، ويتطلب Python 3.12.
 *               كل نموذج تُفحص بصمته (SHA-256) قبل استعماله، ولا يُعاد تنزيل الموجود السليم:
 *                 node src/tools/install-listen-tools.ts
 * ============================================================================
 */

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';

const RELEASES = 'https://github.com/k2-fsa/sherpa-onnx/releases/download';
export const NANO_DIR = 'sherpa-onnx-cohere-transcribe-2.0-nano-int8';
const PACKAGES = ['sherpa-onnx==2.0.4', 'sherpa-onnx-core==2.0.4', 'sounddevice==0.5.6', 'numpy==2.5.5', 'onnxruntime==1.32.0', 'kaldi-native-fbank==1.24.0'];

/** النماذج: كلها Apache 2.0 إلا Silero VAD فهو MIT */
export const LISTEN_MODELS = [
  { file: 'silero_vad.onnx', release: 'asr-models', sha256: '9e2449e1087496d8d4caba907f23e0bd3f78d91fa552479bb9c23ac09cbb1fd6' },
  // اسم الإصدار مكتوب هكذا عند ناشره (recongition)
  { file: '3dspeaker_speech_campplus_sv_zh_en_16k-common_advanced.onnx', release: 'speaker-recongition-models', sha256: '53cab20ba8f2eb2f6e2d89ecc18e88ef3222169b61b4419cbc13666744a4574b' },
  { file: `${NANO_DIR}.tar.bz2`, release: 'asr-models', sha256: '9ebcb7a6e2717f685111d515e39e872bc54e9c2bd45c2b16a52e8b619b9cafb3' },
];

/**
 * Hint بالعربي: دالة حساب بصمة ملف كبير دون تحميله كله في الذاكرة.
 */
async function sha256(file: string): Promise<string> {
  const hash = createHash('sha256');
  await pipeline(fs.createReadStream(file), hash);
  return hash.digest('hex');
}

/**
 * Hint بالعربي: دالة تنزيل ملف والتحقق من بصمته. إن انقطع الاتصال تُكمل من حيث توقف، ولو في تشغيل لاحق؛
 *               والملف الذي لا تطابق بصمته يُحذف ولا يُستعمل.
 */
export async function downloadVerified(url: string, target: string, expected: string, attempts = 20, waitMs = 3000): Promise<void> {
  const name = path.basename(target);
  if (fs.existsSync(target) && (await sha256(target)) === expected) {
    console.log(`✔ موجود وسليم: ${name}`);
    return;
  }
  const part = `${target}.part`;
  for (let attempt = 1; ; attempt++) {
    const have = fs.existsSync(part) ? fs.statSync(part).size : 0;
    console.log(`▶ تنزيل ${name}${have ? ` (إكمال بعد ${Math.round(have / 1e6)} ميغابايت)` : ''}`);
    try {
      const res = await fetch(url, have ? { headers: { Range: `bytes=${have}-` } } : {});
      // 416: الجزء المحفوظ كامل، فالبصمة تحكم عليه
      if (res.status !== 416) {
        if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
        const body = Readable.fromWeb(res.body as Parameters<typeof Readable.fromWeb>[0]);
        await pipeline(body, fs.createWriteStream(part, { flags: res.status === 206 ? 'a' : 'w' }));
      }
      break;
    } catch (err) {
      if (attempt >= attempts) throw new Error(`تعذر تنزيل ${name}: ${err instanceof Error ? err.message : String(err)}. أعد التشغيل ليكمل من حيث توقف.`);
      await new Promise((resolve) => setTimeout(resolve, waitMs));
    }
  }
  if ((await sha256(part)) !== expected) {
    fs.rmSync(part, { force: true });
    throw new Error(`بصمة ${name} لا تطابق المنشورة، فحُذف ولم يُستعمل. أعد المحاولة.`);
  }
  fs.renameSync(part, target);
}

/**
 * Hint بالعربي: دالة تشغيل أمر وإيقاف التثبيت عند فشله.
 */
function step(title: string, command: string, args: string[]): void {
  console.log(`\n▶ ${title}`);
  if (spawnSync(command, args, { stdio: 'inherit' }).status !== 0) throw new Error(`فشل: ${title}`);
}

/**
 * Hint بالعربي: الدالة الرئيسية لتثبيت أدوات السماع في مجلد vendor.
 */
export async function installListenTools(vendorDir: string): Promise<void> {
  const isWin = process.platform === 'win32';
  const venv = path.join(vendorDir, 'listen-venv');
  const python = isWin ? path.join(venv, 'Scripts', 'python.exe') : path.join(venv, 'bin', 'python');
  const models = path.join(vendorDir, 'listen-models');
  fs.mkdirSync(models, { recursive: true });
  if (!fs.existsSync(python)) step('إنشاء بيئة Python 3.12 معزولة', isWin ? 'py' : 'python3.12', [...(isWin ? ['-3.12'] : []), '-m', 'venv', venv]);
  step('تثبيت sherpa-onnx ومكتبة الميكروفون', python, ['-m', 'pip', 'install', '--only-binary=:all:', ...PACKAGES]);
  for (const model of LISTEN_MODELS) {
    const archive = model.file.endsWith('.tar.bz2');
    if (archive && fs.existsSync(path.join(models, NANO_DIR, 'tokens.txt'))) {
      console.log(`✔ موجود: ${NANO_DIR}`);
      continue;
    }
    const target = path.join(models, model.file);
    await downloadVerified(`${RELEASES}/${model.release}/${model.file}`, target, model.sha256);
    if (!archive) continue;
    // الفك إلى مجلد مؤقت ثم نقله، فلا يبقى نموذج ناقص إن انقطع؛ filter='data' يمنع الكتابة خارج المجلد
    const temp = path.join(models, 'unpacking');
    fs.rmSync(temp, { recursive: true, force: true });
    step('فك نموذج الفهم', python, ['-I', '-c', "import sys,tarfile; tarfile.open(sys.argv[1]).extractall(sys.argv[2], filter='data')", target, temp]);
    fs.rmSync(path.join(models, NANO_DIR), { recursive: true, force: true });
    fs.renameSync(path.join(temp, NANO_DIR), path.join(models, NANO_DIR));
    fs.rmSync(temp, { recursive: true, force: true });
    fs.rmSync(target, { force: true });
  }
  const lab = path.join(path.dirname(fileURLToPath(import.meta.url)), 'listen-lab.py');
  step('فحص النماذج بجملة عربية', python, ['-I', lab, '--check-models']);
  console.log(`\n🎉 أدوات السماع جاهزة. لفتح تجربة القياس:\n   "${python}" -I "${lab}"`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  installListenTools(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'vendor')).catch((err) => {
    console.error('❌', err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
