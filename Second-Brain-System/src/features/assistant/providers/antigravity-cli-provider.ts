/**
 * ============================================================================
 * الملف: src/features/assistant/providers/antigravity-cli-provider.ts
 * القسم: Features -> Assistant -> Providers (مزوّد Antigravity عبر الاشتراك — Antigravity CLI، الإصدار 4.9.0)
 * Hint بالعربي: يشغّل برنامج Antigravity CLI دون واجهة (agy --print) فيستخدم اشتراك Google نفسه (الدخول موحّد
 *               مع تطبيق Antigravity) بلا مفتاح API. قرار القائد: يُختار في قوائم المزوّد الثلاث (التقارير
 *               والتحليل الشامل، والاستخراج إلى المعرفة، وتصنيف الوارد)، ولا يدخل ترتيب المساعد الافتراضي.
 *               العزل (قيس على Antigravity CLI 1.5.25، docs/13 ISS-065):
 *               1. مجلد منزل مؤقت فارغ (HOME و USERPROFILE): لا يحمّل خوادم MCP (ومنها second-brain نفسه)
 *                  ولا مهارات ولا إضافات ولا سجل محادثات، والدخول يبقى لأنه في مخزن النظام الآمن
 *                  (وعلى الماك بوصلة Keychains وحدها في المنزل المؤقت، 4.9.2، ISS-067).
 *               2. إعداد جلسة (--settings) يمنع أفعال الأدوات كلها: الأوامر والملفات والروابط و MCP، وصارم.
 *               3. agy لا يملك خياراً يعطّل أدواته المدمجة (البحث في الويب لا يمرّ على الصلاحيات)، لذلك
 *                  نقرأ البثّ ونوقف البرنامج عند أول خطوة أداة ونرفض الرد كله.
 *               4. النص يُرسل عبر stdin (stream-json) لا في سطر الأوامر: حد Windows نحو 32 ألف حرف.
 * ============================================================================
 */

import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { AIProvider, ChatTurn, ProviderChatRequest, ProviderChatResult } from './provider-types.ts';
import { ProviderError, withTimeout } from './provider-types.ts';
import { removePathSync } from '../../../shared/file-helpers.ts';

/** متغيرات بيئة تُزال: مفتاح Gemini يحوّل الفوترة إلى API بدل الاشتراك */
const STRIPPED_ENV_VARS = ['GEMINI_API_KEY', 'GOOGLE_API_KEY', 'GOOGLE_APPLICATION_CREDENTIALS', 'SECOND_BRAIN_ANTIGRAVITY_CLI'];

/** أفعال الصلاحيات الموثّقة في Antigravity كلها ممنوعة (Deny > Ask > Allow) */
export const ANTIGRAVITY_DENY_RULES = ['command(*)', 'unsandboxed(*)', 'write_file(*)', 'read_file(*)', 'read_url(*)', 'execute_url(*)', 'mcp(*)'];

/**
 * Hint بالعربي: طريقة تشغيل Antigravity CLI (الأمر ومعاملاته الأولى، ومن أين وُجد).
 */
export interface AntigravityCliLaunch {
  command: string;
  prefixArgs: string[];
  source: 'env' | 'path' | 'local-bin';
}

function launchFromPath(filePath: string, source: AntigravityCliLaunch['source']): AntigravityCliLaunch | null {
  const resolved = path.resolve(filePath);
  try {
    if (!fs.statSync(resolved).isFile()) return null;
  } catch {
    return null;
  }
  if (/\.m?js$/i.test(resolved)) return { command: process.execPath, prefixArgs: [resolved], source };
  if (process.platform === 'win32' && !/\.exe$/i.test(resolved)) return null;
  return { command: resolved, prefixArgs: [], source };
}

/**
 * Hint بالعربي: البحث عن Antigravity CLI بالترتيب: متغير البيئة SECOND_BRAIN_ANTIGRAVITY_CLI (none يعطّله،
 *               وتستعمله الاختبارات)، ثم PATH، ثم مكان المثبّت الرسمي (Windows: %LOCALAPPDATA%\agy\bin، والماك: ~/.local/bin).
 */
export function locateAntigravityCli(env: NodeJS.ProcessEnv = process.env): AntigravityCliLaunch | null {
  const fromEnv = env.SECOND_BRAIN_ANTIGRAVITY_CLI;
  if (fromEnv !== undefined && fromEnv !== '') return fromEnv === 'none' ? null : launchFromPath(fromEnv, 'env');
  const exeName = process.platform === 'win32' ? 'agy.exe' : 'agy';
  for (const dir of String(env.PATH ?? env.Path ?? '').split(path.delimiter)) {
    if (!dir) continue;
    const found = launchFromPath(path.join(dir, exeName), 'path');
    if (found) return found;
  }
  const candidates: string[] = [];
  if (process.platform === 'win32' && env.LOCALAPPDATA) candidates.push(path.join(env.LOCALAPPDATA, 'agy', 'bin', exeName));
  candidates.push(path.join(os.homedir(), '.local', 'bin', exeName));
  if (process.platform === 'darwin') candidates.push('/opt/homebrew/bin/agy', '/usr/local/bin/agy');
  for (const candidate of candidates) {
    const found = launchFromPath(candidate, 'local-bin');
    if (found) return found;
  }
  return null;
}

/**
 * Hint بالعربي: بيئة التشغيل: منزل مؤقت فارغ (فلا MCP ولا إعدادات المستخدم)، بلا مفاتيح API.
 */
export function buildAntigravityCliEnv(homeDir: string, env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const clean: NodeJS.ProcessEnv = { ...env };
  for (const name of STRIPPED_ENV_VARS) delete clean[name];
  clean.HOME = homeDir;
  clean.USERPROFILE = homeDir;
  return clean;
}

/**
 * Hint بالعربي: تجهيز المنزل المؤقت (4.9.2، docs/13 ISS-067). على الماك يحفظ agy دخوله في سلسلة المفاتيح
 *               (Keychain، عبر مكتبة keyring)، ويُبنى مسارها من HOME (~/Library/Keychains)، فيضيع الدخول مع المنزل
 *               المؤقت. الحل: وصلة رمزية واحدة home/Library/Keychains ← ~/Library/Keychains الحقيقي. لا تكشف إلا
 *               سلسلة المفاتيح (لا ~/.gemini ولا إعدادات MCP). وحذف المجلد المؤقت (removePathSync بـ lstat) يحذف
 *               الوصلة نفسها لا ما تشير إليه. على Windows و Linux لا شيء يتغيّر (Windows: مدير بيانات الاعتماد).
 *               تعيد مسار الوصلة إن أُنشئت.
 */
export function prepareAntigravityHome(
  homeDir: string,
  platform: NodeJS.Platform = process.platform,
  realHome: string = os.homedir()
): string | null {
  if (platform !== 'darwin') return null;
  const realKeychains = path.join(realHome, 'Library', 'Keychains');
  if (!fs.existsSync(realKeychains)) return null;
  const libraryDir = path.join(homeDir, 'Library');
  fs.mkdirSync(libraryDir, { recursive: true });
  const link = path.join(libraryDir, 'Keychains');
  fs.symlinkSync(realKeychains, link, 'dir');
  return link;
}

/**
 * Hint بالعربي: إعداد الجلسة (لا يُحفظ): صارم، وطرفية معزولة، وكل الأفعال ممنوعة.
 */
export function buildAntigravitySessionSettings(): string {
  return JSON.stringify({
    toolPermission: 'strict',
    enableTerminalSandbox: true,
    allowNonWorkspaceAccess: false,
    disableSlashCommands: true,
    permissions: { deny: ANTIGRAVITY_DENY_RULES },
  });
}

/**
 * Hint بالعربي: معاملات التشغيل (مفصولة للاختبار). --print= فارغ لأن النص يأتي من stdin.
 */
export function buildAntigravityCliArgs(model: string, timeoutMs: number): string[] {
  const args = [
    '--input-format', 'stream-json',
    '--output-format', 'stream-json',
    '--print-timeout', `${Math.max(10, Math.ceil(timeoutMs / 1000))}s`,
    '--disable-slash-commands',
    '--sandbox',
    '--settings', buildAntigravitySessionSettings(),
  ];
  if (model) args.push('--model', model);
  args.push('--print=');
  return args;
}

/**
 * Hint بالعربي: Antigravity CLI لا يقبل تعليمات نظام منفصلة، فتُدمج مع المحادثة في رسالة واحدة.
 */
export function buildAntigravityPrompt(system: string, messages: ChatTurn[]): string {
  const history = messages.length <= 1
    ? messages[0]?.content ?? ''
    : `سجل المحادثة السابق:\n\n${messages.slice(0, -1).map((m) => `[${m.role === 'user' ? 'المستخدم' : 'المساعد'}]\n${m.content}`).join('\n\n')}\n\n---\nالرسالة الحالية:\n${messages[messages.length - 1].content}`;
  return `[تعليمات النظام]\n${system}\n- لا تستعمل أي أداة (لا بحث ولا ملفات ولا أوامر). أجب نصاً من هذه الرسالة وحدها.\n\n[الطلب]\n${history}`;
}

/**
 * Hint بالعربي: سطر الإدخال الواحد بصيغة stream-json.
 */
export function buildAntigravityStdin(system: string, messages: ChatTurn[]): string {
  return JSON.stringify({ event: 'user', message: { content: buildAntigravityPrompt(system, messages) } }) + '\n';
}

/**
 * Hint بالعربي: تحويل خطأ Antigravity CLI إلى سبب واضح بالعربية.
 */
export function describeAntigravityErrorAr(raw: string): string {
  if (/authenticat|log ?in|sign ?in|credential|oauth/i.test(raw)) return 'Antigravity CLI غير مسجّل الدخول باشتراكك (شغّل agy مرة في الطرفية وسجّل الدخول)';
  if (/quota|rate limit|exhausted|resource_exhausted|429|usage limit/i.test(raw)) return 'تم بلوغ حد استخدام اشتراك Antigravity مؤقتاً';
  if (/model/i.test(raw) && /unknown|invalid|not found|unrecognized/i.test(raw)) return `اسم نموذج Antigravity غير صحيح (اعرض الأسماء بالأمر agy models): ${raw.slice(0, 200)}`;
  return `Antigravity CLI: ${raw.slice(0, 300) || 'خطأ غير معروف'}`;
}

/**
 * Hint بالعربي: إعدادات إنشاء مزوّد Antigravity عبر الاشتراك.
 */
export interface AntigravityCliProviderOptions {
  launch: AntigravityCliLaunch | null;
  /** فارغ = النموذج الافتراضي في Antigravity */
  model: string;
  timeoutMs: number;
}

/**
 * Hint بالعربي: إنشاء مزوّد Antigravity عبر الاشتراك. التوفّر = البرنامج موجود (لا يُستهلك شيء من الحصة للفحص).
 */
export function createAntigravityCliProvider(options: AntigravityCliProviderOptions): AIProvider {
  const { launch } = options;
  return {
    id: 'antigravity-cli',
    labelAr: `Antigravity عبر الاشتراك${options.model ? ` (${options.model})` : ''}`,
    isConfigured: () => launch !== null,
    async checkAvailability() {
      return launch ? { ok: true } : { ok: false, reasonAr: 'Antigravity CLI غير مثبّت على هذا الجهاز' };
    },
    async chat(request: ProviderChatRequest, onDelta?: (text: string) => void): Promise<ProviderChatResult> {
      if (!launch) throw new ProviderError('antigravity-cli', 'Antigravity CLI غير مثبّت على هذا الجهاز');
      return runAntigravityCli(launch, options, request, onDelta);
    },
  };
}

/**
 * Hint بالعربي: تشغيل Antigravity CLI المعزول لطلب واحد وقراءة البثّ. أي خطوة أداة = إيقاف ورفض.
 */
async function runAntigravityCli(
  launch: AntigravityCliLaunch,
  options: AntigravityCliProviderOptions,
  request: ProviderChatRequest,
  onDelta?: (text: string) => void
): Promise<ProviderChatResult> {
  // مجلد مؤقت فيه منزل فارغ ومكان عمل فارغ؛ يُحذف دائماً بعد الرد (ومعه أي سجل محادثة كتبه البرنامج)
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'second-brain-agy-'));
  const homeDir = path.join(root, 'home');
  const workDir = path.join(root, 'work');
  fs.mkdirSync(homeDir);
  fs.mkdirSync(workDir);
  const signal = withTimeout(request.signal, options.timeoutMs);

  try {
    prepareAntigravityHome(homeDir);
    return await new Promise<ProviderChatResult>((resolve, reject) => {
      const child = spawn(launch.command, [...launch.prefixArgs, ...buildAntigravityCliArgs(options.model, options.timeoutMs)], {
        cwd: workDir,
        env: buildAntigravityCliEnv(homeDir),
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      let text = '';
      let finalResponse: string | undefined;
      let status: string | undefined;
      let errorText = '';
      let fatal: ProviderError | undefined;
      let stderr = '';
      let buffer = '';

      const stop = (err: ProviderError): void => {
        fatal ??= err;
        child.kill();
      };
      const abort = (): void => stop(new ProviderError('antigravity-cli', 'أُلغي الطلب أو انتهت مهلته.', { retryable: true }));
      if (signal.aborted) abort();
      signal.addEventListener('abort', abort, { once: true });

      const handleLine = (line: string): void => {
        if (!line.trim() || fatal) return;
        let msg: Record<string, any>;
        try {
          msg = JSON.parse(line) as Record<string, any>;
        } catch {
          return;
        }
        if (msg.event === 'init') {
          const tools: unknown[] = Array.isArray(msg.init?.tools) ? msg.init.tools : [];
          // المنزل المؤقت لا يحمّل MCP؛ إن ظهرت أداة باسم second-brain فالعزل انكسر (وأي استدعاء MCP خطوة أداة تُوقف أيضاً)
          if (tools.some((t) => /second[-_]brain/i.test(String(t)))) {
            stop(new ProviderError('antigravity-cli', 'أوقف Second Brain تشغيل Antigravity لأنه حمّل خوادم MCP رغم العزل.'));
          }
        } else if (msg.event === 'step_update') {
          const step = msg.step_update ?? {};
          if (step.step_type === 'tool') {
            const name = String(step.tool_name ?? step.tool_info?.name ?? 'غير معروفة');
            stop(new ProviderError('antigravity-cli', `أوقف Second Brain تشغيل Antigravity لأنه بدأ استعمال أداة (${name.slice(0, 60)}) والمطلوب نص فقط، ورُفض الرد.`));
            return;
          }
          if (step.step_type === 'agent_response' && typeof step.text_delta === 'string' && step.text_delta) {
            text += step.text_delta;
            onDelta?.(step.text_delta);
          }
        } else if (msg.event === 'result') {
          const r = msg.result ?? {};
          status = typeof r.status === 'string' ? r.status : undefined;
          finalResponse = typeof r.response === 'string' ? r.response : undefined;
          if (r.error) errorText = typeof r.error === 'string' ? r.error : JSON.stringify(r.error);
          if (Array.isArray(r.denied_actions) && r.denied_actions.length) {
            stop(new ProviderError('antigravity-cli', 'رُفض رد Antigravity لأنه حاول استعمال أداة ممنوعة.'));
          }
        }
      };

      child.stdout.on('data', (chunk: Buffer) => {
        buffer += chunk.toString('utf8');
        let idx = buffer.indexOf('\n');
        while (idx >= 0) {
          handleLine(buffer.slice(0, idx));
          buffer = buffer.slice(idx + 1);
          idx = buffer.indexOf('\n');
        }
      });
      child.stderr.on('data', (chunk: Buffer) => {
        if (stderr.length < 4000) stderr += chunk.toString('utf8');
      });
      child.on('error', (err) => {
        signal.removeEventListener('abort', abort);
        reject(new ProviderError('antigravity-cli', `تعذر تشغيل Antigravity CLI: ${err.message}`));
      });
      child.on('close', (code) => {
        signal.removeEventListener('abort', abort);
        handleLine(buffer);
        if (fatal) return reject(fatal);
        if (status && status !== 'SUCCESS') {
          return reject(new ProviderError('antigravity-cli', describeAntigravityErrorAr(errorText || stderr.trim() || status), { retryable: /حد استخدام/.test(describeAntigravityErrorAr(errorText || stderr)) }));
        }
        if (!text.trim() && finalResponse?.trim()) {
          text = finalResponse;
          onDelta?.(finalResponse);
        }
        if (!text.trim()) {
          return reject(new ProviderError('antigravity-cli', describeAntigravityErrorAr(errorText || stderr.trim() || `انتهى بلا رد (رمز ${code ?? '?'})`)));
        }
        resolve({ text, model: options.model || 'antigravity' });
      });
      child.stdin.on('error', () => {
        // قد يُغلق البرنامج stdin مبكراً عند الخطأ؛ يُعالج في close
      });
      child.stdin.end(buildAntigravityStdin(request.system, request.messages), 'utf8');
    });
  } finally {
    try {
      removePathSync(root, { recursive: true, force: true });
    } catch {
      // على Windows قد يبقى ملف مقفلاً لحظة بعد إيقاف البرنامج؛ المجلد في temp ولا يحوي إلا المؤقت
    }
  }
}
