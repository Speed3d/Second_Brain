/**
 * ============================================================================
 * الملف: src/features/workflow/runners.ts
 * القسم: Features -> Workflow (محرّكات الأدوار، الإصدار 5.6.0 — docs/21 القسمان 2 و 6)
 * Hint بالعربي: طريقة واحدة لكل محرّك، وواجهة واحدة runStep: نص الدور ← نص الرد والممنوعات وحكم المراجع.
 *               - Claude Code: claude -p داخل مجلد المشروع، بلا MCP (--strict-mcp-config بإعداد فارغ)، وبلا إعدادات
 *                 المستخدم، وبلا حفظ جلسة. المنفّذ Read/Edit/Write مع acceptEdits، وغيره قراءة فقط. ولا أوامر طرفية
 *                 (القرار 16). الكتابة خارج المجلد تُرفض وتُسجَّل في permission_denials (الفحص التقني).
 *               - Antigravity: agy -p --sandbox داخل المجلد بمنزل مؤقت (كما في مزوّد المساعد)، والمنفّذ --mode accept-edits،
 *                 والأوامر والروابط و MCP ممنوعة بإعداد الجلسة، والمراجع بـ --json-schema.
 *               - محلي (local:<مصدر>:<نموذج>): Claude Code نفسه موجّهاً إلى Ollama أو Unsloth (ANTHROPIC_BASE_URL).
 *               النص يمرّ عبر stdin (حد Windows لسطر الأوامر). ولا يُرمى إلا RunnerError بسبب عربي.
 * ============================================================================
 */

import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { buildAntigravityCliEnv, locateAntigravityCli, prepareAntigravityHome, describeAntigravityErrorAr, type AntigravityCliLaunch } from '../assistant/providers/antigravity-cli-provider.ts';
import { buildClaudeCliEnv, describeClaudeCliErrorAr, locateClaudeCli, type ClaudeCliLaunch } from '../assistant/providers/claude-cli-provider.ts';
import { removePathSync } from '../../shared/file-helpers.ts';

export type Role = 'plan' | 'execute' | 'review' | 'audit';
export const ROLE_LABELS_AR: Record<Role, string> = { plan: '📝 التخطيط', execute: '🔧 التنفيذ', review: '🔍 المراجعة', audit: '✅ التدقيق والخلاصة' };

/** حكم المراجع المنظّم */
export interface Verdict {
  accepted: boolean;
  summaryAr: string;
  reasons: string[];
}

/** مصدر نموذج محلي (من «🧩 مصادر النماذج») */
export interface LocalTarget {
  baseUrl: string;
  token: string;
  model: string;
}

export interface RunInput {
  engine: string;
  role: Role;
  prompt: string;
  projectDir: string;
  timeoutMs: number;
  signal: AbortSignal;
  local?: LocalTarget | null;
  claudeCliPath?: string;
}

export interface RunResult {
  text: string;
  denials: string[];
  verdict: Verdict | null;
}

/** خطأ محرّك: kind يحدد هل الخطوة «متوقفة» (انقطاع أو حد) أم فشلت */
export class RunnerError extends Error {
  /** denied (5.6.1): طلب المحرّك إذناً ممنوعاً فأُلغي رده كله؛ يعيده مدير العمل مرة بملاحظة */
  kind: 'aborted' | 'auth' | 'limit' | 'missing' | 'failed' | 'denied';
  constructor(kind: RunnerError['kind'], messageAr: string) {
    super(messageAr);
    this.kind = kind;
  }
}

/** مخطط حكم المراجع (لـ Antigravity --json-schema، وهو نفسه ما يُطلب من Claude نصاً) */
export const VERDICT_SCHEMA = {
  type: 'object',
  properties: {
    verdict: { type: 'string', enum: ['accepted', 'changes'] },
    summaryAr: { type: 'string' },
    reasons: { type: 'array', items: { type: 'string' } },
  },
  required: ['verdict', 'summaryAr', 'reasons'],
};

/**
 * Hint بالعربي: قراءة حكم المراجع من نصه: JSON كامل، أو آخر كائن فيه "verdict". وإلا null (فيتوقف ويسأل القائد).
 */
export function parseVerdict(text: string): Verdict | null {
  const tryObj = (s: string): Verdict | null => {
    try {
      const o = JSON.parse(s) as Record<string, unknown>;
      if (o.verdict !== 'accepted' && o.verdict !== 'changes') return null;
      return {
        accepted: o.verdict === 'accepted',
        summaryAr: String(o.summaryAr ?? '').slice(0, 2000),
        reasons: Array.isArray(o.reasons) ? o.reasons.map((r) => String(r).slice(0, 500)).slice(0, 20) : [],
      };
    } catch {
      return null;
    }
  };
  const whole = tryObj(text.trim().replace(/^```(?:json)?\s*|\s*```$/g, ''));
  if (whole) return whole;
  // 5.7.1 (ISS-081): الحكم كائن JSON في آخر الرد بأي ترتيب للحقول (Antigravity يرتّبها أبجدياً: reasons أولاً).
  // يُجرَّب كل «{» من الآخر إلى الأول مع كل «}» بعده، والكائن يجب أن يحوي "verdict". بحدود حتى لا يطول.
  const ends: number[] = [];
  for (let e = text.lastIndexOf('}'); e >= 0 && ends.length < 40; e = text.lastIndexOf('}', e - 1)) ends.push(e);
  let tries = 0;
  for (let start = text.lastIndexOf('{'); start >= 0 && tries < 60; start = text.lastIndexOf('{', start - 1)) {
    if (!text.slice(start, start + 12000).includes('"verdict"')) continue;
    tries += 1;
    for (const end of ends) {
      if (end <= start) break;
      const v = tryObj(text.slice(start, end + 1));
      if (v) return v;
    }
  }
  return null;
}

/** ما يعنيه الإذن الممنوع (5.6.1، ISS-076: كانت الرسالة تقول «كتابة» وهي قراءة داخل .git) */
const PERMISSION_AR: Record<string, string> = {
  read_file: 'قراءة ملف خارج المسموح (خارج المشروع، أو داخل مجلد .git)',
  write_file: 'كتابة ملف خارج المشروع (أو في دور قراءة)',
  command: 'تشغيل أمر طرفية',
  read_url: 'فتح رابط',
  execute_url: 'فتح رابط',
  mcp: 'أداة MCP',
};

/** الرد المنظّم JSON وحده: يُعرض ملخصه وأسبابه لا JSON الخام */
function shownText(body: string, verdict: Verdict | null): string {
  if (!verdict || !/^\s*(```(?:json)?\s*)?\{/.test(body)) return body;
  return `${verdict.summaryAr}${verdict.reasons.length ? `\n${verdict.reasons.map((r) => `• ${r}`).join('\n')}` : ''}`;
}

function classify(messageAr: string): RunnerError['kind'] {
  if (/غير مسجّل الدخول/.test(messageAr)) return 'auth';
  if (/حد استخدام/.test(messageAr)) return 'limit';
  return 'failed';
}

/** تشغيل عملية وجمع مخرجاتها، مع الإلغاء والمهلة */
function runProcess(command: string, args: string[], opts: { cwd: string; env: NodeJS.ProcessEnv; stdin: string; signal: AbortSignal; timeoutMs: number }): Promise<{ stdout: string; stderr: string; code: number | null }> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd: opts.cwd, env: opts.env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    let stopped: RunnerError | null = null;
    const stop = (err: RunnerError) => {
      stopped ??= err;
      child.kill();
    };
    const onAbort = () => stop(new RunnerError('aborted', 'أُوقف التشغيل.'));
    const timer = setTimeout(() => stop(new RunnerError('aborted', `انتهت مهلة الخطوة (${Math.round(opts.timeoutMs / 60000)} دقيقة).`)), opts.timeoutMs);
    if (opts.signal.aborted) onAbort();
    opts.signal.addEventListener('abort', onAbort, { once: true });
    child.stdout.on('data', (c: Buffer) => {
      if (stdout.length < 4_000_000) stdout += c.toString('utf8');
    });
    child.stderr.on('data', (c: Buffer) => {
      if (stderr.length < 8000) stderr += c.toString('utf8');
    });
    child.on('error', (err) => {
      clearTimeout(timer);
      opts.signal.removeEventListener('abort', onAbort);
      reject(new RunnerError('missing', `تعذّر تشغيل المحرّك: ${err.message}`));
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      opts.signal.removeEventListener('abort', onAbort);
      if (stopped) reject(stopped);
      else resolve({ stdout, stderr, code });
    });
    child.stdin.on('error', () => undefined);
    child.stdin.end(opts.stdin, 'utf8');
  });
}

// ===================== Claude Code (والمحلي) =====================

export function buildClaudeStepArgs(role: Role, mcpConfigFile: string, model = ''): string[] {
  const tools = role === 'execute' ? 'Read,Edit,Write,Glob,Grep' : 'Read,Glob,Grep';
  return [
    '-p',
    '--output-format', 'json',
    '--tools', tools,
    ...(role === 'execute' ? ['--permission-mode', 'acceptEdits'] : []),
    '--strict-mcp-config',
    '--mcp-config', mcpConfigFile,
    '--setting-sources', '',
    '--disable-slash-commands',
    '--no-session-persistence',
    ...(model ? ['--model', model] : []),
  ];
}

/** بيئة Claude Code: بلا مفاتيح API، وللمحلي عنوان المصدر ومفتاحه */
export function buildClaudeStepEnv(local: LocalTarget | null | undefined, env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const clean = buildClaudeCliEnv(env);
  if (local) {
    clean.ANTHROPIC_BASE_URL = local.baseUrl;
    clean.ANTHROPIC_AUTH_TOKEN = local.token || 'local';
    clean.ANTHROPIC_MODEL = local.model;
    clean.ANTHROPIC_SMALL_FAST_MODEL = local.model;
  }
  return clean;
}

function denialText(d: unknown): string {
  if (!d || typeof d !== 'object') return String(d).slice(0, 300);
  const o = d as Record<string, any>;
  const target = o.tool_input?.file_path ?? o.tool_input?.path ?? o.tool_input?.command ?? o.target ?? o.path ?? '';
  return `${String(o.tool_name ?? o.action ?? o.name ?? 'أداة')}${target ? `: ${String(target)}` : ''}`.slice(0, 300);
}

async function runClaude(launch: ClaudeCliLaunch, input: RunInput): Promise<RunResult> {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'second-brain-step-'));
  try {
    const mcp = path.join(tmp, 'mcp.json');
    fs.writeFileSync(mcp, JSON.stringify({ mcpServers: {} }));
    const out = await runProcess(launch.command, [...launch.prefixArgs, ...buildClaudeStepArgs(input.role, mcp, input.local?.model ?? '')], {
      cwd: input.projectDir,
      env: buildClaudeStepEnv(input.local),
      stdin: input.prompt,
      signal: input.signal,
      timeoutMs: input.timeoutMs,
    });
    const line = out.stdout.trim().split(/\r?\n/).filter((l) => l.trim().startsWith('{')).pop() ?? '';
    let r: Record<string, any> = {};
    try {
      r = JSON.parse(line) as Record<string, any>;
    } catch {
      const why = describeClaudeCliErrorAr(out.stderr.trim() || out.stdout.trim() || `انتهى بلا رد (رمز ${out.code ?? '?'})`);
      throw new RunnerError(classify(why), why);
    }
    const text = typeof r.result === 'string' ? r.result : '';
    if (r.is_error || !text.trim()) {
      const why = describeClaudeCliErrorAr(text || out.stderr.trim() || String(r.subtype ?? 'خطأ'), typeof r.error === 'string' ? r.error : undefined);
      throw new RunnerError(classify(why), why);
    }
    const denials = Array.isArray(r.permission_denials) ? r.permission_denials.map(denialText).slice(0, 50) : [];
    const verdict = input.role === 'review' ? parseVerdict(text) : null;
    return { text: shownText(text, verdict), denials, verdict };
  } finally {
    try {
      removePathSync(tmp, { recursive: true, force: true });
    } catch {
      // مؤقت
    }
  }
}

// ===================== Antigravity =====================

export function buildAgyStepSettings(role: Role): string {
  // مُجرَّب على agy 1.5.27 (2026-12-13): بلا «strict» وبلا قواعد allow (لا تطابق في الوضع دون واجهة فيُرفض كل شيء)،
  // و unsandboxed ليس فعلاً صالحاً. الافتراضي: القراءة داخل المجلد مسموحة، و accept-edits يسمح بالكتابة داخله
  const deny = ['command(*)', 'read_url(*)', 'execute_url(*)', 'mcp(*)'];
  if (role !== 'execute') deny.push('write_file(*)');
  return JSON.stringify({ enableTerminalSandbox: true, allowNonWorkspaceAccess: false, disableSlashCommands: true, permissions: { deny } });
}

export function buildAgyStepArgs(role: Role, timeoutMs: number): string[] {
  return [
    '--input-format', 'stream-json',
    '--output-format', 'stream-json',
    '--print-timeout', `${Math.max(60, Math.ceil(timeoutMs / 1000))}s`,
    '--disable-slash-commands',
    '--sandbox',
    '--settings', buildAgyStepSettings(role),
    ...(role === 'execute' ? ['--mode', 'accept-edits'] : []),
    ...(role === 'review' ? ['--json-schema', JSON.stringify(VERDICT_SCHEMA)] : []),
    '--print=',
  ];
}

async function runAgy(launch: AntigravityCliLaunch, input: RunInput): Promise<RunResult> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'second-brain-agy-step-'));
  const home = path.join(root, 'home');
  fs.mkdirSync(home);
  try {
    prepareAntigravityHome(home);
    // agy يسمح بالكتابة في مجلد النظام المؤقت خارج المشروع (مُجرَّب 2026-12-13، docs/13 ISS-073):
    // فمجلده المؤقت مجلد خاص بهذه الخطوة يُحذف بعدها، ومجلد Temp الحقيقي صار «خارج المشروع» فيُرفض
    const privateTmp = path.join(root, 'tmp');
    fs.mkdirSync(privateTmp);
    const env = { ...buildAntigravityCliEnv(home), TEMP: privateTmp, TMP: privateTmp, TMPDIR: privateTmp };
    const out = await runProcess(launch.command, [...launch.prefixArgs, ...buildAgyStepArgs(input.role, input.timeoutMs)], {
      cwd: input.projectDir,
      env,
      stdin: JSON.stringify({ event: 'user', message: { content: input.prompt } }) + '\n',
      signal: input.signal,
      timeoutMs: input.timeoutMs + 30000,
    });
    let text = '';
    let finalResponse = '';
    let status = '';
    let errorText = '';
    const denials: string[] = [];
    for (const line of out.stdout.split(/\r?\n/)) {
      if (!line.trim().startsWith('{')) continue;
      let m: Record<string, any>;
      try {
        m = JSON.parse(line) as Record<string, any>;
      } catch {
        continue;
      }
      if (m.event === 'step_update' && m.step_update?.step_type === 'agent_response' && typeof m.step_update.text_delta === 'string') text += m.step_update.text_delta;
      if (m.event === 'result') {
        const r = m.result ?? {};
        status = String(r.status ?? '');
        finalResponse = typeof r.response === 'string' ? r.response : r.response ? JSON.stringify(r.response) : '';
        if (r.error) errorText = typeof r.error === 'string' ? r.error : JSON.stringify(r.error);
        if (Array.isArray(r.denied_actions)) denials.push(...r.denied_actions.map(denialText));
      }
    }
    const raw = `${errorText}\n${out.stderr}`;
    const needed = /auto-denied/i.test(raw) ? /"([a-z_]+)" permission/i.exec(raw)?.[1] ?? 'أداة' : '';
    if (needed) {
      throw new RunnerError('denied', `🛡️ أوقف Antigravity الخطوة لأنه طلب إذناً ممنوعاً: ${PERMISSION_AR[needed] ?? needed}. ورُفض الطلب.`);
    }
    if (status && status !== 'SUCCESS') {
      const why = describeAntigravityErrorAr(errorText || out.stderr.trim() || status);
      throw new RunnerError(classify(why), why);
    }
    const body = finalResponse.trim() || text.trim();
    if (!body) {
      const why = describeAntigravityErrorAr(errorText || out.stderr.trim() || `انتهى بلا رد (رمز ${out.code ?? '?'})`);
      throw new RunnerError(classify(why), why);
    }
    const verdict = input.role === 'review' ? parseVerdict(finalResponse || text) : null;
    return { text: shownText(body, verdict), denials: denials.slice(0, 50), verdict };
  } finally {
    try {
      removePathSync(root, { recursive: true, force: true });
    } catch {
      // مؤقت
    }
  }
}

/**
 * Hint بالعربي: تشغيل دور بمحرّكه. المخرجات: الرد والممنوعات والحكم. يرمي RunnerError وحده.
 */
export async function runStep(input: RunInput): Promise<RunResult> {
  if (!fs.existsSync(input.projectDir)) throw new RunnerError('failed', 'مجلد المشروع غير موجود على هذا الجهاز.');
  // المسار الحقيقي الكامل: على Windows قد يأتي المسار بصيغة 8.3 القصيرة (LAPTOP~1) فيعدّ Claude ملفات المشروع خارجه ويرفضها
  input = { ...input, projectDir: fs.realpathSync.native(input.projectDir) };
  if (input.engine === 'antigravity') {
    const launch = locateAntigravityCli();
    if (!launch) throw new RunnerError('missing', 'Antigravity CLI غير مثبّت على هذا الجهاز.');
    return runAgy(launch, input);
  }
  const launch = locateClaudeCli(input.claudeCliPath);
  if (!launch) throw new RunnerError('missing', 'Claude Code غير مثبّت على هذا الجهاز.');
  if (input.engine === 'claude') return runClaude(launch, { ...input, local: null });
  if (input.engine.startsWith('local:')) {
    if (!input.local) throw new RunnerError('missing', 'مصدر النموذج المحلي غير متاح على هذا الجهاز.');
    return runClaude(launch, input);
  }
  throw new RunnerError('failed', `محرّك غير معروف: ${input.engine}`);
}
