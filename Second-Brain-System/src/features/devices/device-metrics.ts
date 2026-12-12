/**
 * ============================================================================
 * الملف: src/features/devices/device-metrics.ts
 * القسم: Features -> Devices (مقاييس الجهاز، الإصدار 5.0.0 — docs/12 المرحلة 5 القسم 5.1)
 * Hint بالعربي: يقيس هذا الجهاز بلا أي حزمة خارجية:
 *               - المعالج: os.cpus() بعيّنتين بينهما نصف ثانية لحساب النسبة.
 *               - الذاكرة: os.totalmem() و os.freemem(). والتخزين: fs.statfs لقرص البرنامج.
 *               - كرت الشاشة: nvidia-smi (إن وُجد)، وحرارة المعالج على Windows عبر MSAcpi_ThermalZoneTemperature
 *                 (تحتاج غالباً صلاحية المدير، فإن فشلت يُكتب «غير متاحة» ولا تُعاد المحاولة). وعلى الماك «غير متاحة».
 *               - Ollama ونماذجه (/api/tags خلال ثانية ونصف)، وحالة الصوت (XTTS).
 *               المجمِّع يعمل كل دقيقتين ويحفظ آخر قياس في الذاكرة، فيكتبه ملف حالة الجهاز (المتزامن) بلا انتظار.
 * ============================================================================
 */

import { execFile } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';

/** كرت شاشة واحد كما يقرؤه nvidia-smi */
export interface GpuMetrics {
  name: string;
  temperatureC: number | null;
  powerDrawW: number | null;
  powerLimitW: number | null;
  memoryUsedMiB: number | null;
  memoryTotalMiB: number | null;
  utilizationPct: number | null;
}

/** مقاييس الجهاز في لحظة */
export interface DeviceMetrics {
  measuredAt: string;
  cpu: { model: string; cores: number; usagePct: number | null; temperatureC: number | null };
  memory: { totalBytes: number; freeBytes: number; usedPct: number };
  disk: { path: string; totalBytes: number; freeBytes: number; usedPct: number } | null;
  /** [] = لا كرت NVIDIA (أو لا nvidia-smi) */
  gpus: GpuMetrics[];
  ollama: { reachable: boolean; models: string[] } | null;
  voice: { engine: string | null; xttsState?: string } | null;
}

export const GPU_QUERY_ARGS = ['--query-gpu=name,temperature.gpu,power.draw,power.limit,memory.used,memory.total,utilization.gpu', '--format=csv,noheader,nounits'];

/** رقم من خانة nvidia-smi ("[N/A]" و "[Not Supported]" ← null) */
function num(v: string | undefined): number | null {
  const n = Number(String(v ?? '').trim());
  return String(v ?? '').trim() !== '' && Number.isFinite(n) ? n : null;
}

/**
 * Hint بالعربي: دالة تحليل مخرجات nvidia-smi (سطر لكل كرت). سطر ناقص يُتجاهل.
 */
export function parseNvidiaSmi(stdout: string): GpuMetrics[] {
  const out: GpuMetrics[] = [];
  for (const line of String(stdout).split(/\r?\n/)) {
    const parts = line.split(',').map((p) => p.trim());
    if (parts.length < 7 || !parts[0]) continue;
    out.push({
      name: parts[0].slice(0, 120),
      temperatureC: num(parts[1]),
      powerDrawW: num(parts[2]),
      powerLimitW: num(parts[3]),
      memoryUsedMiB: num(parts[4]),
      memoryTotalMiB: num(parts[5]),
      utilizationPct: num(parts[6]),
    });
  }
  return out;
}

/**
 * Hint بالعربي: دالة نسبة انشغال المعالج من عيّنتين (os.cpus()). null إن لم يتغير شيء.
 */
export function cpuUsageFromSamples(a: os.CpuInfo[], b: os.CpuInfo[]): number | null {
  let idle = 0;
  let total = 0;
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    const ta = a[i].times;
    const tb = b[i].times;
    const sum = (t: os.CpuInfo['times']) => t.user + t.nice + t.sys + t.idle + t.irq;
    idle += tb.idle - ta.idle;
    total += sum(tb) - sum(ta);
  }
  if (total <= 0) return null;
  return Math.round(Math.max(0, Math.min(100, (1 - idle / total) * 100)));
}

/**
 * Hint بالعربي: دالة تحويل حرارة ACPI (بأعشار الكلفن) إلى مئوية. null للقيم غير المعقولة.
 */
export function acpiTenthKelvinToC(value: number): number | null {
  if (!Number.isFinite(value) || value <= 0) return null;
  const c = Math.round(value / 10 - 273.15);
  return c > 0 && c < 130 ? c : null;
}

function runCommand(cmd: string, args: string[], timeoutMs: number): Promise<{ ok: boolean; stdout: string }> {
  return new Promise((resolve) => {
    try {
      execFile(cmd, args, { timeout: timeoutMs, windowsHide: true, maxBuffer: 256 * 1024 }, (err, stdout) => resolve({ ok: !err, stdout: String(stdout ?? '') }));
    } catch {
      resolve({ ok: false, stdout: '' });
    }
  });
}

/** خيارات القياس (للاختبارات: أمر nvidia-smi وهمي، وعنوان Ollama، وتعطيل الحرارة) */
export interface MetricsOptions {
  nvidiaSmi?: string;
  /** للاختبارات: أمر بديل كامل (سكربت وهمي يطبع مخرجات nvidia-smi) */
  gpuCommand?: { cmd: string; args: string[] };
  ollamaEndpoint?: string | null;
  diskPath?: string;
  cpuSampleMs?: number;
  cpuTemperature?: boolean;
  voice?: () => Promise<{ engine: string | null; xttsState?: string } | null>;
}

let cpuTempUnavailable = false;

async function readCpuTemperature(enabled: boolean): Promise<number | null> {
  if (!enabled || cpuTempUnavailable || process.platform !== 'win32') return null;
  const r = await runCommand(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-Command', '(Get-CimInstance -Namespace root/wmi -ClassName MSAcpi_ThermalZoneTemperature -ErrorAction Stop | Select-Object -First 1).CurrentTemperature'],
    8000
  );
  const c = r.ok ? acpiTenthKelvinToC(Number(r.stdout.trim())) : null;
  // غالباً تحتاج صلاحية المدير: لا تُعاد المحاولة كل دقيقتين بلا فائدة
  if (c === null) cpuTempUnavailable = true;
  return c;
}

async function readOllama(endpoint: string | null | undefined): Promise<DeviceMetrics['ollama']> {
  if (!endpoint) return null;
  try {
    const res = await fetch(`${endpoint.replace(/\/+$/, '')}/api/tags`, { signal: AbortSignal.timeout(1500) });
    if (!res.ok) return { reachable: false, models: [] };
    const json = (await res.json()) as { models?: Array<{ name?: string; model?: string }> };
    const models = (json.models ?? []).map((m) => String(m.name ?? m.model ?? '').slice(0, 120)).filter(Boolean);
    return { reachable: true, models: models.slice(0, 50) };
  } catch {
    return { reachable: false, models: [] };
  }
}

/**
 * Hint بالعربي: دالة قياس هذا الجهاز الآن. لا ترمي أبداً: كل جزء يفشل يصبح null أو [].
 */
export async function collectDeviceMetrics(opts: MetricsOptions = {}): Promise<DeviceMetrics> {
  const first = os.cpus();
  const [gpuRun, cpuTemp, ollama, voice] = await Promise.all([
    opts.gpuCommand ? runCommand(opts.gpuCommand.cmd, opts.gpuCommand.args, 5000) : runCommand(opts.nvidiaSmi ?? 'nvidia-smi', GPU_QUERY_ARGS, 5000),
    readCpuTemperature(opts.cpuTemperature !== false),
    readOllama(opts.ollamaEndpoint),
    opts.voice ? opts.voice().catch(() => null) : Promise.resolve(null),
    new Promise((r) => setTimeout(r, opts.cpuSampleMs ?? 500)),
  ]);
  const second = os.cpus();
  const total = os.totalmem();
  const free = os.freemem();
  let disk: DeviceMetrics['disk'] = null;
  try {
    const p = opts.diskPath ?? process.cwd();
    const s = fs.statfsSync(p);
    const totalBytes = s.blocks * s.bsize;
    const freeBytes = s.bavail * s.bsize;
    disk = { path: p, totalBytes, freeBytes, usedPct: totalBytes ? Math.round((1 - freeBytes / totalBytes) * 100) : 0 };
  } catch {
    disk = null;
  }
  return {
    measuredAt: new Date().toISOString(),
    cpu: { model: String(first[0]?.model ?? '').trim().slice(0, 120), cores: first.length, usagePct: cpuUsageFromSamples(first, second), temperatureC: cpuTemp },
    memory: { totalBytes: total, freeBytes: free, usedPct: total ? Math.round((1 - free / total) * 100) : 0 },
    disk,
    gpus: gpuRun.ok ? parseNvidiaSmi(gpuRun.stdout) : [],
    ollama,
    voice: voice as DeviceMetrics['voice'],
  };
}

let latest: DeviceMetrics | null = null;
let running = false;

/**
 * Hint بالعربي: آخر قياس محفوظ (يكتبه ملف حالة الجهاز). null قبل أول قياس.
 */
export function getLatestDeviceMetrics(): DeviceMetrics | null {
  return latest;
}

/**
 * Hint بالعربي: دالة قياس واحد يحفظ نتيجته (لا تتداخل قياستان).
 */
export async function refreshDeviceMetrics(opts: MetricsOptions = {}): Promise<DeviceMetrics | null> {
  if (running) return latest;
  running = true;
  try {
    latest = await collectDeviceMetrics(opts);
  } catch {
    // لا شيء: يبقى القياس السابق
  } finally {
    running = false;
  }
  return latest;
}

/**
 * Hint بالعربي: دالة بدء المجمِّع الدوري (كل دقيقتين). onMeasured يُستدعى بعد أول قياس (لكتابة الحالة فوراً).
 */
let collectorOpts: (() => MetricsOptions) | null = null;

/**
 * Hint بالعربي: دالة «📏 قِس الآن» (بخيارات المجمِّع نفسه). المخرجات: القياس الجديد.
 */
export async function measureNow(): Promise<DeviceMetrics | null> {
  return refreshDeviceMetrics(collectorOpts ? collectorOpts() : {});
}

export function startDeviceMetricsCollector(optsFn: () => MetricsOptions, onMeasured?: () => void): void {
  collectorOpts = optsFn;
  const tick = () => {
    refreshDeviceMetrics(optsFn())
      .then(() => onMeasured?.())
      .catch(() => undefined);
  };
  tick();
  setInterval(tick, 2 * 60 * 1000).unref();
}
