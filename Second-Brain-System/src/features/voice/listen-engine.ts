/**
 * ============================================================================
 * الملف: src/features/voice/listen-engine.ts
 * القسم: Features -> Voice (إدارة مستمع «سندوسة»، 6.0.0)
 * Hint بالعربي: يشغّل listen-worker.py ويوقفه، ويوزّع أحداثه على الواجهة المفتوحة. القواعد (docs/11 الموضوع 6):
 *               - مطفأ حتى يشغّله القائد، ولكل جهاز اختياره (data/voice/listen.json).
 *               - يعمل والخزنة مفتوحة للقائد فقط: القفل (ولو التلقائي) يقتل العملية فيُغلق الميكروفون، وفتح
 *                 الخزنة يعيده إن كان مشغّلاً.
 *               - الصوت لا يخرج من عملية المستمع ولا يُكتب، ونص الطلب في الذاكرة وحدها ولا يدخل السجلات.
 * ============================================================================
 */

import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadSystemConfig } from '../../core/config-manager.ts';
import { logSystemInfo } from '../../core/logger.ts';
import { readJsonFileSafe, writeFileAtomic } from '../../shared/file-helpers.ts';
import { onVaultChange, peekActiveVault } from '../dashboard-app/session-manager.ts';
import { resolveVendorDir, synthesizeSpeech } from './tts-service.ts';
import { DEFAULT_XTTS_SPEAKER, resolveXttsLaunch, xttsWorker } from './xtts-engine.ts';

/** جملة النداء (قرار القائد، docs/11 الموضوع 6) */
export const GREETING_AR = 'أنا مستعدة، ما هو طلبك؟';
export const WAKE_NAME_AR = 'سندوسة';
const LOAD_TIMEOUT_MS = 2 * 60 * 1000;
const LOCK_CHECK_MS = 5000;
const WORKER_STATES = ['listening', 'greeting', 'command', 'thinking', 'unheard'] as const;

/** off: متوقف. loading: يُحمَّل. والباقي من العامل. failed: توقف بخطأ */
export type ListenState = 'off' | 'loading' | 'failed' | (typeof WORKER_STATES)[number];

export interface ListenStatus {
  available: boolean;
  enabled: boolean;
  state: ListenState;
  wakeName: string;
  /** آخر طلب مسموع ووقته: في الذاكرة حتى الإيقاف أو القفل */
  heard: { text: string; at: string } | null;
  errorAr: string;
}

let child: ChildProcessWithoutNullStreams | null = null;
let state: ListenState = 'off';
let heard: ListenStatus['heard'] = null;
let errorAr = '';
let timers: NodeJS.Timeout[] = [];
const watchers = new Set<(s: ListenStatus) => void>();

function voiceDataDir(): string {
  return path.join(loadSystemConfig().paths.rootDir, 'Second-Brain-System', 'data', 'voice');
}

/**
 * Hint بالعربي: دالة البحث عن أدوات السماع المثبّتة (install-listen-tools.ts)، أو المحاكي في الاختبارات.
 */
function resolveListenLaunch(): { command: string; args: string[] } | null {
  const fake = process.env.SECOND_BRAIN_LISTEN_WORKER;
  if (fake) return fs.existsSync(fake) ? { command: process.execPath, args: [fake] } : null;
  const vendor = resolveVendorDir();
  const python = process.platform === 'win32' ? path.join(vendor, 'listen-venv', 'Scripts', 'python.exe') : path.join(vendor, 'listen-venv', 'bin', 'python');
  const tokens = path.join(vendor, 'listen-models', 'sherpa-onnx-cohere-transcribe-2.0-nano-int8', 'tokens.txt');
  if (!fs.existsSync(python) || !fs.existsSync(tokens)) return null;
  return { command: python, args: ['-I', path.join(path.dirname(fileURLToPath(import.meta.url)), 'listen-worker.py')] };
}

function isEnabled(): boolean {
  return readJsonFileSafe<{ enabled?: unknown }>(path.join(voiceDataDir(), 'listen.json'), {}).enabled === true;
}

function commanderUnlocked(): boolean {
  return peekActiveVault()?.unlockedBy === 'commander';
}

/**
 * Hint بالعربي: دالة حالة المستمع كما تراها الواجهة.
 */
export function getListenStatus(): ListenStatus {
  return { available: resolveListenLaunch() !== null, enabled: isEnabled(), state, wakeName: WAKE_NAME_AR, heard, errorAr };
}

/**
 * Hint بالعربي: هل الميكروفون مفتوح الآن؟ يُعرض ولو بلا جلسة: نافذة جديدة تقول «الخزنة مقفلة» لأنها نسيت
 *               الدخول، بينما الخزنة مفتوحة في الخلفية والمستمع يعمل (ISS-085).
 */
export function isMicrophoneOpen(): boolean {
  return child !== null;
}

/**
 * Hint بالعربي: دالة متابعة تغيّر الحالة. تُرجع دالة إلغاء المتابعة.
 */
export function watchListen(fn: (s: ListenStatus) => void): () => void {
  watchers.add(fn);
  return () => watchers.delete(fn);
}

function change(next: ListenState): void {
  state = next;
  const s = getListenStatus();
  for (const fn of watchers) fn(s);
}

/**
 * Hint بالعربي: دالة إيقاف المستمع: تُقتل العملية فيُغلق الميكروفون، ويُمسح آخر طلب من الذاكرة.
 */
function stopWorker(next: 'off' | 'failed' = 'off', message = ''): void {
  for (const t of timers) clearInterval(t);
  timers = [];
  const c = child;
  child = null;
  if (c) {
    c.stdin.destroy();
    c.kill();
    logSystemInfo('Voice', message ? `توقف الاستماع: ${message}` : 'توقف الاستماع وأُغلق الميكروفون.');
  }
  heard = null;
  errorAr = message;
  if (c || state !== next) change(next);
}

function startWorker(): void {
  if (child || !commanderUnlocked()) return;
  const launch = resolveListenLaunch();
  if (!launch) return;
  const c = spawn(launch.command, launch.args, { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  child = c;
  errorAr = '';
  // peekActiveVault تقفل الخزنة إن انتهت مدة الخمول، والقفل يوقف المستمع (onVaultChange أدناه)
  timers = [
    setInterval(() => void peekActiveVault(), LOCK_CHECK_MS).unref(),
    setTimeout(() => state === 'loading' && stopWorker('failed', 'انتهت مهلة تحميل أدوات السماع.'), LOAD_TIMEOUT_MS).unref(),
  ];
  change('loading');
  let buffer = '';
  c.stdout.setEncoding('utf8');
  c.stdout.on('data', (chunk: string) => {
    buffer += chunk;
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';
    for (const line of lines) {
      if (child !== c) return;
      let msg: { state?: unknown; text?: unknown; error?: unknown };
      try {
        msg = JSON.parse(line) as typeof msg;
      } catch {
        continue;
      }
      if (typeof msg.error === 'string') stopWorker('failed', `تعذر الاستماع: ${msg.error}`);
      else if (typeof msg.text === 'string') {
        heard = { text: msg.text.slice(0, 1000), at: new Date().toISOString() };
        change(state);
      } else if (msg.state === 'ready') {
        logSystemInfo('Voice', 'بدأ الاستماع لكلمة النداء.');
        void sendGreeting(c);
      } else if (WORKER_STATES.includes(msg.state as (typeof WORKER_STATES)[number])) change(msg.state as ListenState);
    }
  });
  c.stderr.on('data', () => undefined); // تشخيص المكتبات
  c.stdin.on('error', () => undefined);
  c.on('error', (err) => child === c && stopWorker('failed', `تعذر تشغيل المستمع: ${err.message}`));
  c.on('exit', (code) => child === c && stopWorker('failed', `توقف المستمع فجأة (رمز ${code ?? '?'}).`));
}

/**
 * Hint بالعربي: دالة تجهيز جملة النداء: تُولَّد بصوت سندس مرة واحدة وتُحفظ، فيكون الرد فورياً. بلا XTTS تُولَّد
 *               بالصوت المتاح في كل تشغيل، وبلا أي صوت يعمل المستمع بلا رد مسموع.
 */
async function sendGreeting(c: ChildProcessWithoutNullStreams): Promise<void> {
  const file = path.join(voiceDataDir(), 'greeting.wav');
  const say = () => child === c && c.stdin.write(`${JSON.stringify({ greeting: file })}\n`, 'utf8');
  try {
    const xtts = resolveXttsLaunch(resolveVendorDir());
    const saved = path.join(voiceDataDir(), 'greeting.json');
    const key = `xtts|${DEFAULT_XTTS_SPEAKER}|${GREETING_AR}`;
    if (xtts && fs.existsSync(file) && readJsonFileSafe<{ key?: unknown }>(saved, {}).key === key) {
      say();
      return;
    }
    if (xtts) await xttsWorker.start(xtts).catch(() => undefined);
    const { wav, engine } = await synthesizeSpeech(GREETING_AR, DEFAULT_XTTS_SPEAKER);
    fs.mkdirSync(voiceDataDir(), { recursive: true });
    fs.writeFileSync(file, wav);
    writeFileAtomic(saved, JSON.stringify({ key: engine === 'xtts' ? key : engine }), 0);
    say();
  } catch (err) {
    logSystemInfo('Voice', `لا رد مسموع على النداء: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/**
 * Hint بالعربي: دالة تشغيل الاستماع أو إيقافه بطلب القائد، ويُحفظ اختياره لهذا الجهاز.
 */
export function setListenEnabled(enabled: boolean): ListenStatus {
  if (enabled && !resolveListenLaunch()) throw new Error('أدوات السماع غير مثبّتة على هذا الجهاز. ثبّتها بالأمر: node src/tools/install-listen-tools.ts');
  fs.mkdirSync(voiceDataDir(), { recursive: true });
  writeFileAtomic(path.join(voiceDataDir(), 'listen.json'), JSON.stringify({ enabled }), 0);
  if (enabled) startWorker();
  else stopWorker();
  return getListenStatus();
}

onVaultChange((unlockedBy) => {
  if (unlockedBy !== 'commander') stopWorker();
  else if (isEnabled()) startWorker();
});
