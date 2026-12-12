/**
 * ============================================================================
 * الملف: src/features/assistant/model-sources.ts
 * القسم: Features -> Assistant (مصادر النماذج وقائمة المحادثة، الإصدار 5.2.0 — قرارات القائد 2026-12-12)
 * Hint بالعربي: Ollama هو المحرّك الأساسي، ومعه Unsloth Studio (واجهته متوافقة مع OpenAI) بقرار القائد.
 *               - المصادر: «Ollama (هذا الجهاز)» من الإعدادات دائماً، ثم aiConfig.modelSources: Ollama على جهاز آخر في البيت،
 *                 أو Unsloth Studio بمفتاح يُحفظ في الخزنة (MODEL-KEY-<المعرّف>)، لا في الإعدادات.
 *               - العناوين: هذا الجهاز أو الشبكة المنزلية الخاصة فقط (isLocalOrPrivateUrl). و Cloudflare مع المكتبي (5.4.0).
 *               - الفحص الحي (للقائمة كل 15 ثانية): Ollama من /api/tags، و Unsloth من /v1/models (المحمّل في الذاكرة
 *                 متاح، والمنزّل غير المحمّل يظهر باهتاً: تحميله من Unsloth Studio، فالتبديل من البرنامج غير موثّق).
 *               - المزوّد لمصدر ونموذج بعينهما (الوضع «مثبّت»): Ollama بـ ollama-provider، و Unsloth بـ /v1/chat/completions (SSE).
 * ============================================================================
 */

import type { ModelSourceConfig, SystemBrandingConfig } from '../../shared/types.ts';
import { createOllamaProvider } from './providers/ollama-provider.ts';
import { describeHttpStatusAr, ProviderError, withTimeout, type AIProvider, type ProviderChatRequest, type ProviderChatResult } from './providers/provider-types.ts';
import { readSseStream } from './providers/stream-parsers.ts';

export const LOCAL_OLLAMA_SOURCE_ID = 'this-ollama';
const PROBE_TIMEOUT_MS = 2000;

/** مصدر جاهز للاستعمال (مع مفتاحه إن وُجد) */
export interface ResolvedSource extends ModelSourceConfig {
  apiKey?: string;
}

/** نموذج في القائمة */
export interface SourceModel {
  name: string;
  /** يمكن الإجابة به الآن (Ollama: مثبّت. Unsloth: محمّل في الذاكرة) */
  available: boolean;
  noteAr?: string;
}

/** مصدر كما تعرضه قائمة المحادثة */
export interface SourceProbe {
  id: string;
  label: string;
  kind: 'ollama' | 'unsloth';
  reachable: boolean;
  reasonAr?: string;
  models: SourceModel[];
}

/**
 * Hint بالعربي: معرّف سرّ مفتاح مصدر في الخزنة.
 */
export function sourceKeySecretId(sourceId: string): string {
  return `MODEL-KEY-${sourceId}`;
}

/**
 * Hint بالعربي: كل المصادر: Ollama على هذا الجهاز أولاً، ثم المضافة. المفاتيح من الخزنة المفتوحة (إن وُجدت).
 */
export function listModelSources(config: SystemBrandingConfig, secrets: Array<{ id: string; secretValue?: string }> = []): ResolvedSource[] {
  const local: ResolvedSource = { id: LOCAL_OLLAMA_SOURCE_ID, label: 'Ollama (هذا الجهاز)', kind: 'ollama', url: config.aiConfig.ollamaEndpoint.replace(/\/+$/, '') };
  const extra = (config.aiConfig.modelSources ?? []).map((s) => {
    const apiKey = s.keySecretId ? secrets.find((x) => x.id === s.keySecretId)?.secretValue || undefined : undefined;
    return { ...s, ...(apiKey ? { apiKey } : {}) };
  });
  return [local, ...extra];
}

async function getJson(url: string, headers: Record<string, string>, signal?: AbortSignal): Promise<{ ok: boolean; status: number; json: unknown }> {
  const res = await fetch(url, { headers, signal: withTimeout(signal, PROBE_TIMEOUT_MS) });
  let json: unknown = null;
  try {
    json = await res.json();
  } catch {
    json = null;
  }
  return { ok: res.ok, status: res.status, json };
}

/**
 * Hint بالعربي: دالة فحص مصدر واحد خلال ثانيتين. لا ترمي: غير المتاح يعود reachable=false بسببه.
 */
export async function probeSource(source: ResolvedSource, signal?: AbortSignal): Promise<SourceProbe> {
  const base: SourceProbe = { id: source.id, label: source.label, kind: source.kind, reachable: false, models: [] };
  try {
    if (source.kind === 'ollama') {
      const r = await getJson(`${source.url}/api/tags`, {}, signal);
      if (!r.ok) return { ...base, reasonAr: `Ollama: ${describeHttpStatusAr(r.status)}` };
      const models = ((r.json as { models?: Array<{ name?: string; model?: string }> })?.models ?? [])
        .map((m) => String(m.name ?? m.model ?? '').slice(0, 160))
        .filter(Boolean)
        .map((name) => ({ name, available: true }));
      return { ...base, reachable: true, models: models.slice(0, 60) };
    }
    if (!source.apiKey) return { ...base, reasonAr: 'مفتاح Unsloth Studio غير متاح: افتح الخزنة، أو أضفه من «⚙️ الإعدادات ← الذكاء».' };
    const r = await getJson(`${source.url}/v1/models`, { Authorization: `Bearer ${source.apiKey}` }, signal);
    if (r.status === 401 || r.status === 403) return { ...base, reasonAr: 'Unsloth Studio رفض المفتاح: أنشئ مفتاحاً جديداً من Studio وأدخله في الإعدادات.' };
    if (!r.ok) return { ...base, reasonAr: `Unsloth Studio: ${describeHttpStatusAr(r.status)}` };
    const data = (r.json as { data?: Array<{ id?: string; loaded?: unknown }> })?.data ?? [];
    const models = data
      .map((m) => ({ name: String(m.id ?? '').slice(0, 160), loaded: m.loaded }))
      .filter((m) => m.name)
      .map((m) => (m.loaded === false ? { name: m.name, available: false, noteAr: 'غير محمّل: حمّله من Unsloth Studio' } : { name: m.name, available: true }));
    return { ...base, reachable: true, models: models.slice(0, 60) };
  } catch {
    return { ...base, reasonAr: source.kind === 'ollama' ? 'Ollama لا يستجيب على هذا العنوان' : 'Unsloth Studio لا يعمل (افتحه، فهو يعمل بواجهته)' };
  }
}

/**
 * Hint بالعربي: مزوّد Unsloth Studio (OpenAI متوافق): /v1/chat/completions بالبثّ، والمفتاح في ترويسة Bearer.
 */
export function createUnslothProvider(source: ResolvedSource, model: string, timeoutMs: number): AIProvider {
  return {
    id: 'unsloth',
    labelAr: `Unsloth Studio · ${source.label} (${model})`,
    // بلا مفتاح: «مهيّأ» ويرد فحص الإتاحة بالسبب الواضح (افتح الخزنة، أو أضف المفتاح)
    isConfigured: () => Boolean(source.url && model),
    async checkAvailability(signal?: AbortSignal) {
      const p = await probeSource(source, signal);
      if (!p.reachable) return { ok: false, reasonAr: p.reasonAr };
      const m = p.models.find((x) => x.name === model);
      return m?.available ? { ok: true } : { ok: false, reasonAr: m ? `النموذج ${model} غير محمّل في Unsloth Studio` : `النموذج ${model} غير موجود في Unsloth Studio` };
    },
    async chat(request: ProviderChatRequest, onDelta?: (text: string) => void): Promise<ProviderChatResult> {
      let response: Response;
      try {
        response = await fetch(`${source.url}/v1/chat/completions`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', Authorization: `Bearer ${source.apiKey ?? ''}` },
          body: JSON.stringify({ model, stream: true, messages: [{ role: 'system', content: request.system }, ...request.messages] }),
          signal: withTimeout(request.signal, timeoutMs),
        });
      } catch (err) {
        throw new ProviderError('unsloth', `تعذر الاتصال بـ Unsloth Studio: ${err instanceof Error ? err.message : String(err)}`, { retryable: true });
      }
      if (!response.ok || !response.body) throw new ProviderError('unsloth', `Unsloth Studio: ${describeHttpStatusAr(response.status)}`, { status: response.status });
      let text = '';
      let streamError: string | undefined;
      await readSseStream(response.body, (_event, data) => {
        if (data === '[DONE]') return;
        try {
          const obj = JSON.parse(data) as { choices?: Array<{ delta?: { content?: string } }>; error?: { message?: string } | string };
          if (obj.error) streamError = typeof obj.error === 'string' ? obj.error : obj.error.message ?? 'خطأ';
          const piece = obj.choices?.[0]?.delta?.content;
          if (typeof piece === 'string' && piece) {
            text += piece;
            onDelta?.(piece);
          }
        } catch {
          // سطر غير JSON: يُتجاهل
        }
      });
      if (streamError) throw new ProviderError('unsloth', `Unsloth Studio: ${streamError}`);
      if (!text.trim()) throw new ProviderError('unsloth', 'Unsloth Studio أعاد رداً فارغاً.');
      return { text, model };
    },
  };
}

/**
 * Hint بالعربي: مزوّد لمصدر ونموذج بعينهما (الوضع «مثبّت»). المخرجات: المزوّد واسم مصدره للعرض.
 */
export function buildSourceProvider(source: ResolvedSource, model: string, timeoutMs: number): AIProvider {
  if (source.kind === 'unsloth') return createUnslothProvider(source, model, timeoutMs);
  const p = createOllamaProvider({ endpoint: source.url, model, timeoutMs });
  return { ...p, labelAr: `Ollama · ${source.label.replace(/^Ollama\s*/, '').replace(/^\((.*)\)$/, '$1') || source.label} (${model})` };
}
