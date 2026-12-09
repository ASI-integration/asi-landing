import type { ProductVoiceRuntime } from './paid-provider-admission';
import { transcribeProductCloudWhisper } from './product-cloud-whisper-stt';
import { productSaluteSttSelected, productSaluteSttConfig, productCloudWhisperSelected, productCloudWhisperConfig } from './product-salute-config';
import { transcribeProductSalute } from './product-salute-stt';
import { normalizeDialogueLanguage, type DialogueLanguage } from './dialogue-languages';
const STT_TIMEOUT_MS_DEFAULT = 30_000;

export const OPENROUTER_TRANSCRIPTION_PROMPT =
  'Transcribe this audio verbatim in the original spoken language. Do not translate or paraphrase. Preserve Russian speech as Russian Cyrillic text. Preserve the original language and script also for English, Mandarin Chinese, Arabic, Belarusian, Kazakh, Uzbek, Kyrgyz, Tajik, Turkmen, Armenian and Azerbaijani. Do not convert speech to Russian or English. Return only the transcript text.';

export type SttProviderId = 'cloud_whisper' | 'salutespeech' | 'voice_stt_relay' | 'openai' | 'llm_primary' | 'llm_fallback' | 'disabled';
type ConfiguredProviderId = Exclude<SttProviderId, 'disabled' | 'voice_stt_relay' | 'salutespeech' | 'cloud_whisper'>;
type ActiveProviderId = Exclude<SttProviderId, 'disabled'>;

export interface SttContext {
  updateId?: number;
}

export type SttFailureCode =
  | 'missing_env'
  | 'stt_auth_failed'
  | 'unsupported_audio_format'
  | 'stt_provider_error'
  | 'empty_transcript';

export interface SttAttemptResult {
  ok: boolean;
  provider: ActiveProviderId;
  text?: string;
  confidence?: number;
  language?: DialogueLanguage;
  unsupportedLanguage?: boolean;
  usedFallback: boolean;
  fail?: {
    kind: 'missing_config' | 'http' | 'timeout' | 'network' | 'empty' | 'unexpected';
    code?: SttFailureCode;
    status?: number;
    message?: string;
    geoBlocked?: boolean;
  };
}

function debugEnabled(): boolean {
  return process.env.COMM_PIPELINE_DEBUG === '1' || process.env.TELEGRAM_DEBUG === '1' || process.env.WHATSAPP_DEBUG === '1';
}

function getTimeoutMs(): number {
  const raw = process.env.VOICE_STT_TIMEOUT_MS ?? process.env.WHISPER_TIMEOUT_MS;
  const n = raw ? Number.parseInt(raw, 10) : NaN;
  return Number.isFinite(n) && n > 0 ? n : STT_TIMEOUT_MS_DEFAULT;
}

function normalizeBaseUrl(url: string): string {
  return url.replace(/\/$/, '');
}

export function sanitizeSttLogMessage(value: unknown, maxLength = 500): string {
  const raw = typeof value === 'string' ? value : JSON.stringify(value ?? '');
  return raw
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [redacted]')
    .replace(/sk-[A-Za-z0-9_-]{8,}/g, 'sk-[redacted]')
    .replace(/(api[_-]?key|token|secret|authorization)(["']?\s*[:=]\s*["']?)[^"',\s}]+/gi, '$1$2[redacted]')
    .slice(0, maxLength);
}

function safeBaseUrlForLog(baseUrl: string): string {
  try {
    const u = new URL(baseUrl);
    u.username = '';
    u.password = '';
    u.search = '';
    u.hash = '';
    return u.toString().replace(/\/$/, '');
  } catch {
    return sanitizeSttLogMessage(baseUrl, 200);
  }
}

function isGeoBlockedStt(status: number, body: string): boolean {
  if (status !== 403) return false;
  const b = (body ?? '').toLowerCase();
  return b.includes('unsupported_country_region_territory') || b.includes('country, region, or territory not supported');
}

function isOpenRouterBaseUrl(baseUrl: string): boolean {
  try {
    const u = new URL(baseUrl);
    return u.hostname.toLowerCase() === 'openrouter.ai';
  } catch {
    return baseUrl.toLowerCase().includes('openrouter.ai');
  }
}

function defaultModelForBaseUrl(baseUrl: string): string {
  const u = baseUrl.toLowerCase();
  // OpenRouter STT uses chat-completions w/ audio modality (not Whisper endpoint).
  // `whisper-1` will 400 ("not a valid model ID") on OpenRouter.
  if (isOpenRouterBaseUrl(baseUrl)) return 'openai/gpt-4o-mini-transcribe';
  // Groq Whisper models are not "whisper-1".
  if (u.includes('api.groq.com')) return 'whisper-large-v3-turbo';
  return 'whisper-1';
}

function getPrimaryProvider(): SttProviderId {
  const raw = (process.env.VOICE_STT_PRIMARY ?? '').trim().toLowerCase();
  if (!raw) {
    // Production safety: if an explicit STT fallback is configured, prefer it by default.
    // This avoids relying on a potentially geo-blocked "primary" provider as the default STT path.
    const hasLlmFallback =
      Boolean((process.env.LLM_FALLBACK_BASE_URL ?? '').trim()) && Boolean((process.env.LLM_FALLBACK_API_KEY ?? '').trim());
    return hasLlmFallback ? 'llm_fallback' : 'llm_primary';
  }
  if (raw === 'openai') return 'openai';
  if (raw === 'llm_primary') return 'llm_primary';
  if (raw === 'llm_fallback') return 'llm_fallback';
  if (raw === 'disabled' || raw === 'off' || raw === 'none') return 'disabled';
  return 'llm_primary';
}

function getFallbackProvider(): SttProviderId {
  const raw = (process.env.VOICE_STT_FALLBACK ?? '').trim().toLowerCase();
  if (!raw) {
    // Default fallback: use an explicitly-configured LLM fallback (if present).
    // We intentionally do NOT auto-select OpenAI here because some server regions are geo-blocked for STT.
    const hasLlmFallback =
      Boolean((process.env.LLM_FALLBACK_BASE_URL ?? '').trim()) && Boolean((process.env.LLM_FALLBACK_API_KEY ?? '').trim());
    return hasLlmFallback ? 'llm_fallback' : 'disabled';
  }
  if (raw === 'openai') return 'openai';
  if (raw === 'llm_primary') return 'llm_primary';
  if (raw === 'llm_fallback') return 'llm_fallback';
  if (raw === 'disabled' || raw === 'off' || raw === 'none') return 'disabled';
  return 'disabled';
}

type VoiceSttRelayConfig =
  | { ok: true; baseUrl: string; apiKey: string; model: string }
  | { ok: false; fail: NonNullable<SttAttemptResult['fail']> };

function getVoiceSttRelayConfig(): VoiceSttRelayConfig | null {
  const baseUrlRaw = (process.env.VOICE_STT_BASE_URL ?? '').trim();
  if (!baseUrlRaw) return null;
  const baseUrl = normalizeBaseUrl(baseUrlRaw);
  const apiKey = (process.env.VOICE_STT_API_KEY ?? '').trim() || (process.env.VOICE_STT_RELAY_TOKEN ?? '').trim();
  if (!apiKey) {
    return {
      ok: false,
      fail: {
        kind: 'missing_config',
        code: 'missing_env',
        message: 'missing VOICE_STT_RELAY_TOKEN or VOICE_STT_API_KEY',
      },
    };
  }
  const model = (process.env.VOICE_STT_MODEL ?? '').trim() || defaultModelForBaseUrl(baseUrl);
  return { ok: true, baseUrl, apiKey, model };
}

function classifyHttpFailure(status: number, body: string): SttFailureCode {
  if (status === 401 || status === 403) return 'stt_auth_failed';
  const b = (body ?? '').toLowerCase();
  if (
    status === 400 ||
    status === 415 ||
    b.includes('unsupported audio') ||
    b.includes('unsupported file') ||
    b.includes('invalid file format') ||
    b.includes('audio format') ||
    b.includes('could not parse')
  ) {
    return 'unsupported_audio_format';
  }
  return 'stt_provider_error';
}

function getProviderConfig(provider: ConfiguredProviderId): { baseUrl: string; apiKey: string; model: string } | null {
  if (provider === 'openai') {
    const apiKey = (process.env.OPENAI_API_KEY ?? '').trim();
    if (!apiKey) return null;
    const baseUrl = normalizeBaseUrl(process.env.OPENAI_BASE_URL ?? 'https://api.openai.com/v1');
    const model = (process.env.VOICE_STT_MODEL ?? '').trim() || defaultModelForBaseUrl(baseUrl);
    return { baseUrl, apiKey, model };
  }

  if (provider === 'llm_primary') {
    const baseUrl = normalizeBaseUrl(process.env.LLM_BASE_URL ?? 'https://api.openai.com/v1');
    const apiKey = (process.env.LLM_API_KEY ?? process.env.OPENAI_API_KEY ?? '').trim();
    if (!apiKey) return null;
    const model =
      (process.env.VOICE_STT_MODEL ?? '').trim() ||
      (process.env.LLM_STT_MODEL ?? '').trim() ||
      defaultModelForBaseUrl(baseUrl);
    return { baseUrl, apiKey, model };
  }

  // llm_fallback
  const baseUrlRaw = (process.env.LLM_FALLBACK_BASE_URL ?? '').trim();
  const apiKey = (process.env.LLM_FALLBACK_API_KEY ?? '').trim();
  if (!baseUrlRaw || !apiKey) return null;
  const baseUrl = normalizeBaseUrl(baseUrlRaw);
  const model =
    (process.env.VOICE_STT_MODEL ?? '').trim() ||
    (process.env.LLM_FALLBACK_STT_MODEL ?? '').trim() ||
    (process.env.LLM_FALLBACK_MODEL ?? '').trim() ||
    defaultModelForBaseUrl(baseUrl);
  return { baseUrl, apiKey, model };
}

function filenameToAudioFormat(filename: string): string {
  const lower = filename.toLowerCase();
  const ext = lower.includes('.') ? lower.slice(lower.lastIndexOf('.') + 1) : '';
  // OpenRouter docs list common formats; pass through best-effort.
  if (ext === 'wav') return 'wav';
  if (ext === 'mp3') return 'mp3';
  if (ext === 'aiff' || ext === 'aif') return 'aiff';
  if (ext === 'aac') return 'aac';
  if (ext === 'ogg') return 'ogg';
  if (ext === 'flac') return 'flac';
  if (ext === 'm4a') return 'm4a';
  if (ext === 'webm') return 'webm';
  if (ext === 'opus') return 'opus';
  return 'wav';
}

function extractTextFromChatCompletionJson(data: unknown): string | null {
  if (!data || typeof data !== 'object') return null;
  const d = data as {
    choices?: Array<{
      message?: { content?: unknown };
      delta?: { content?: unknown };
    }>;
  };
  const first = d.choices?.[0];
  const content = first?.message?.content ?? first?.delta?.content;
  if (typeof content === 'string') return content.trim() || null;
  if (Array.isArray(content)) {
    // Some providers return structured content parts; collect any text-like parts.
    const texts: string[] = [];
    for (const part of content) {
      if (!part || typeof part !== 'object') continue;
      const p = part as { type?: unknown; text?: unknown };
      if (p.type === 'text' && typeof p.text === 'string') texts.push(p.text);
    }
    const joined = texts.join('').trim();
    return joined || null;
  }
  return null;
}

async function transcribeViaOpenRouterChat(params: {
  provider: ActiveProviderId;
  baseUrl: string;
  apiKey: string;
  model: string;
  audioBuffer: ArrayBuffer;
  filename: string;
  mimeType?: string;
  ctx?: SttContext;
}): Promise<{ ok: true; text: string } | { ok: false; fail: SttAttemptResult['fail'] }> {
  const timeoutMs = getTimeoutMs();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  if (debugEnabled()) {
    console.log('[voice:stt] attempt.start_openrouter_audio', {
      provider: params.provider,
      update_id: params.ctx?.updateId ?? null,
      baseUrl: safeBaseUrlForLog(params.baseUrl),
      model: params.model,
      filename: params.filename,
      mime_type: params.mimeType ?? null,
      timeout_ms: timeoutMs,
      bytes: params.audioBuffer.byteLength,
    });
  }

  try {
    const bytes = new Uint8Array(params.audioBuffer);
    // Avoid Node-only Buffer dependency; convert manually for Edge compatibility.
    let binary = '';
    for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
    const base64Audio = btoa(binary);
    const format = filenameToAudioFormat(params.filename);

    const res = await fetch(`${params.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${params.apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: params.model,
        stream: false,
        messages: [
          {
            role: 'user',
            content: [
              { type: 'text', text: OPENROUTER_TRANSCRIPTION_PROMPT },
              { type: 'input_audio', input_audio: { data: base64Audio, format } },
            ],
          },
        ],
      }),
      signal: controller.signal,
    });

    if (!res.ok) {
      const body = await res.text();
      const geoBlocked = isGeoBlockedStt(res.status, body);
      console.error('[voice:stt] attempt.fail_http', {
        provider: params.provider,
        update_id: params.ctx?.updateId ?? null,
        baseUrl: safeBaseUrlForLog(params.baseUrl),
        model: params.model,
        status: res.status,
        geo_blocked: geoBlocked,
        body_preview: sanitizeSttLogMessage(body),
      });
      return {
        ok: false,
        fail: {
          kind: 'http',
          code: classifyHttpFailure(res.status, body),
          status: res.status,
          message: sanitizeSttLogMessage(body),
          geoBlocked,
        },
      };
    }

    const data = (await res.json()) as unknown;
    const text = extractTextFromChatCompletionJson(data);
    if (!text) {
      console.warn('[voice:stt] attempt.fail_empty', { provider: params.provider });
      return { ok: false, fail: { kind: 'empty', code: 'empty_transcript' } };
    }

    if (debugEnabled()) console.log('[voice:stt] attempt.ok', { provider: params.provider, chars: text.length });
    return { ok: true, text };
  } catch (err) {
    const name = (err as Error).name;
    if (name === 'AbortError') {
      console.error('[voice:stt] attempt.fail_timeout', {
        provider: params.provider,
        update_id: params.ctx?.updateId ?? null,
        timeout_ms: timeoutMs,
      });
      return { ok: false, fail: { kind: 'timeout', code: 'stt_provider_error', message: `timeout_ms=${timeoutMs}` } };
    }
    console.error('[voice:stt] attempt.fail_network', {
      provider: params.provider,
      update_id: params.ctx?.updateId ?? null,
      message: sanitizeSttLogMessage((err as Error).message),
    });
    return { ok: false, fail: { kind: 'network', code: 'stt_provider_error', message: sanitizeSttLogMessage((err as Error).message) } };
  } finally {
    clearTimeout(timer);
  }
}

async function transcribeOpenAiCompatible(params: {
  provider: ActiveProviderId;
  baseUrl: string;
  apiKey: string;
  model: string;
  audioBuffer: ArrayBuffer;
  filename: string;
  mimeType?: string;
  ctx?: SttContext;
}): Promise<{ ok: true; text: string; confidence?: number; language?: DialogueLanguage } | { ok: false; fail: SttAttemptResult['fail'] }> {
  // OpenRouter does NOT implement the OpenAI Whisper `/audio/transcriptions` endpoint.
  // Instead, it accepts audio as an input modality via `/chat/completions`.
  if (isOpenRouterBaseUrl(params.baseUrl)) {
    return transcribeViaOpenRouterChat(params);
  }

  const timeoutMs = getTimeoutMs();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  console.info('[voice:stt] attempt.start', {
    provider: params.provider,
    update_id: params.ctx?.updateId ?? null,
    baseUrl: safeBaseUrlForLog(params.baseUrl),
    model: params.model,
    filename: params.filename,
    mime_type: params.mimeType ?? mimeTypeForFilename(params.filename),
    timeout_ms: timeoutMs,
    bytes: params.audioBuffer.byteLength,
  });

  try {
    const blob = new Blob([params.audioBuffer], { type: params.mimeType ?? mimeTypeForFilename(params.filename) });
    const form = new FormData();
    form.append('file', blob, params.filename);
    form.append('model', params.model);

    const res = await fetch(`${params.baseUrl}/audio/transcriptions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${params.apiKey}` },
      body: form,
      signal: controller.signal,
    });

    if (!res.ok) {
      const body = await res.text();
      const geoBlocked = isGeoBlockedStt(res.status, body);
      console.error('[voice:stt] attempt.fail_http', {
        provider: params.provider,
        update_id: params.ctx?.updateId ?? null,
        baseUrl: safeBaseUrlForLog(params.baseUrl),
        model: params.model,
        status: res.status,
        geo_blocked: geoBlocked,
        body_preview: sanitizeSttLogMessage(body),
      });
      return {
        ok: false,
        fail: {
          kind: 'http',
          code: classifyHttpFailure(res.status, body),
          status: res.status,
          message: sanitizeSttLogMessage(body),
          geoBlocked,
        },
      };
    }

    const data = (await res.json()) as { text?: string; language?: unknown };
    const text = data.text?.trim();
    if (!text) {
      console.warn('[voice:stt] attempt.fail_empty', { provider: params.provider });
      return { ok: false, fail: { kind: 'empty', code: 'empty_transcript' } };
    }

    console.info('[voice:stt] attempt.ok', {
      provider: params.provider,
      update_id: params.ctx?.updateId ?? null,
      baseUrl: safeBaseUrlForLog(params.baseUrl),
      model: params.model,
      chars: text.length,
    });
    const language = normalizeDialogueLanguage(data.language);
    return { ok: true, text, ...(language ? { language } : {}) };
  } catch (err) {
    const name = (err as Error).name;
    if (name === 'AbortError') {
      console.error('[voice:stt] attempt.fail_timeout', {
        provider: params.provider,
        update_id: params.ctx?.updateId ?? null,
        timeout_ms: timeoutMs,
      });
      return { ok: false, fail: { kind: 'timeout', code: 'stt_provider_error', message: `timeout_ms=${timeoutMs}` } };
    }
    console.error('[voice:stt] attempt.fail_network', {
      provider: params.provider,
      update_id: params.ctx?.updateId ?? null,
      message: sanitizeSttLogMessage((err as Error).message),
    });
    return { ok: false, fail: { kind: 'network', code: 'stt_provider_error', message: sanitizeSttLogMessage((err as Error).message) } };
  } finally {
    clearTimeout(timer);
  }
}

function mimeTypeForFilename(filename: string): string {
  const lower = filename.toLowerCase();
  if (lower.endsWith('.ogg') || lower.endsWith('.oga')) return 'audio/ogg';
  if (lower.endsWith('.opus')) return 'audio/opus';
  if (lower.endsWith('.m4a') || lower.endsWith('.mp4')) return 'audio/mp4';
  if (lower.endsWith('.mp3') || lower.endsWith('.mpeg') || lower.endsWith('.mpga')) return 'audio/mpeg';
  if (lower.endsWith('.wav')) return 'audio/wav';
  if (lower.endsWith('.webm')) return 'audio/webm';
  if (lower.endsWith('.flac')) return 'audio/flac';
  return 'application/octet-stream';
}

export async function transcribeWithConfiguredStt(params: {
  audioBuffer: ArrayBuffer;
  filename: string;
  mimeType?: string;
  ctx?: SttContext;
  /** Trusted server composition only; never deserialize this from a request. */
  productVoiceRuntime?: ProductVoiceRuntime;
}): Promise<SttAttemptResult> {
  if (process.env.VOICE_TRANSCRIPTION_DISABLED === '1') {
    if (debugEnabled()) console.info('[voice:stt] transcription.disabled');
    return { ok: false, provider: 'llm_primary', usedFallback: false, fail: { kind: 'missing_config', code: 'missing_env', message: 'VOICE_TRANSCRIPTION_DISABLED' } };
  }

  if (productCloudWhisperSelected()) {
    if(!productCloudWhisperConfig())return {ok:false,provider:'cloud_whisper',usedFallback:false,fail:{kind:'missing_config',code:'missing_env'}};
    try { return {ok:true,provider:'cloud_whisper',usedFallback:false,...await transcribeProductCloudWhisper(params.audioBuffer, params.productVoiceRuntime)}; }
    catch (error) {
      const status=error instanceof Error && 'status' in error && typeof error.status==='number'?error.status:undefined;
      return {ok:false,provider:'cloud_whisper',usedFallback:false,fail:{kind:status?'http':'unexpected',code:status===401||status===403?'stt_auth_failed':'stt_provider_error',...(status?{status}:{})}};
    }
  }

  if (productSaluteSttSelected()) {
    if (!productSaluteSttConfig()) return {ok:false,provider:'salutespeech',usedFallback:false,fail:{kind:'missing_config',code:'missing_env'}};
    try { return {ok:true,provider:'salutespeech',usedFallback:false,text:await transcribeProductSalute(params.audioBuffer, params.productVoiceRuntime)}; }
    catch { return {ok:false,provider:'salutespeech',usedFallback:false,fail:{kind:'unexpected',code:'stt_provider_error'}}; }
  }

  const relay = getVoiceSttRelayConfig();
  if (relay) {
    if (!relay.ok) {
      console.warn('[voice:stt] relay.missing_config', {
        update_id: params.ctx?.updateId ?? null,
        has_voice_stt_base_url: Boolean((process.env.VOICE_STT_BASE_URL ?? '').trim()),
        has_voice_stt_relay_token: Boolean((process.env.VOICE_STT_RELAY_TOKEN ?? process.env.VOICE_STT_API_KEY ?? '').trim()),
        model: (process.env.VOICE_STT_MODEL ?? '').trim() || null,
        failure_code: relay.fail.code,
      });
      return { ok: false, provider: 'voice_stt_relay', usedFallback: false, fail: relay.fail };
    }
    console.info('[voice:stt] selection', {
      update_id: params.ctx?.updateId ?? null,
      primary: 'voice_stt_relay',
      baseUrl: safeBaseUrlForLog(relay.baseUrl),
      model: relay.model,
      mime_type: params.mimeType ?? mimeTypeForFilename(params.filename),
    });
    const relayAttempt = await transcribeOpenAiCompatible({
      provider: 'voice_stt_relay',
      baseUrl: relay.baseUrl,
      apiKey: relay.apiKey,
      model: relay.model,
      audioBuffer: params.audioBuffer,
      filename: params.filename,
      mimeType: params.mimeType,
      ctx: params.ctx,
    });
    if (relayAttempt.ok) {
      return { ok: true, provider: 'voice_stt_relay', usedFallback: false, text: relayAttempt.text, ...(relayAttempt.language ? { language: relayAttempt.language } : {}) };
    }
    return {
      ok: false,
      provider: 'voice_stt_relay',
      usedFallback: false,
      fail: relayAttempt.fail ?? { kind: 'unexpected' },
    };
  }

  const primary = getPrimaryProvider();
  const fallback = getFallbackProvider();
  console.info('[voice:stt] selection', { update_id: params.ctx?.updateId ?? null, primary, fallback });

  if (primary === 'disabled') {
    return { ok: false, provider: 'llm_primary', usedFallback: false, fail: { kind: 'missing_config', code: 'missing_env', message: 'VOICE_STT_PRIMARY=disabled' } };
  }

  const attemptProviders: Array<{ provider: ConfiguredProviderId; usedFallback: boolean }> = [
    { provider: primary as ConfiguredProviderId, usedFallback: false },
  ];
  if (fallback !== 'disabled' && fallback !== primary) {
    attemptProviders.push({ provider: fallback as ConfiguredProviderId, usedFallback: true });
  }

  let lastMissingConfig: { provider: ConfiguredProviderId; usedFallback: boolean } | null = null;
  for (const p of attemptProviders) {
    const cfg = getProviderConfig(p.provider);
    if (!cfg) {
      console.warn('[voice:stt] attempt.skip_missing_config', { provider: p.provider });
      lastMissingConfig = p;
      if (p.usedFallback) {
        return { ok: false, provider: p.provider, usedFallback: true, fail: { kind: 'missing_config', code: 'missing_env', message: 'missing provider config' } };
      }
      continue;
    }

    const r = await transcribeOpenAiCompatible({
      provider: p.provider,
      baseUrl: cfg.baseUrl,
      apiKey: cfg.apiKey,
      model: cfg.model,
      audioBuffer: params.audioBuffer,
      filename: params.filename,
      mimeType: params.mimeType,
      ctx: params.ctx,
    });
    if (r.ok) return { ok: true, provider: p.provider, usedFallback: p.usedFallback, text: r.text, ...(r.language ? { language: r.language } : {}) };

    // Emergency: if primary is geo-blocked (403 unsupported_country_region_territory),
    // attempt `llm_fallback` if it is configured, even when VOICE_STT_FALLBACK is "disabled".
    // This keeps behavior safe (no webhook changes) while enabling a production fix via env only.
    if (!p.usedFallback && r.fail?.kind === 'http' && r.fail?.geoBlocked) {
      const fallbackCfg = getProviderConfig('llm_fallback');
      if (fallbackCfg && p.provider !== 'llm_fallback') {
        console.warn('[voice:stt] geo_blocked.primary_trying_emergency_fallback', {
          update_id: params.ctx?.updateId ?? null,
          primary_provider: p.provider,
          fallback_provider: 'llm_fallback',
        });
        const fr = await transcribeOpenAiCompatible({
          provider: 'llm_fallback',
          baseUrl: fallbackCfg.baseUrl,
          apiKey: fallbackCfg.apiKey,
          model: fallbackCfg.model,
          audioBuffer: params.audioBuffer,
          filename: params.filename,
          mimeType: params.mimeType,
          ctx: params.ctx,
        });
        if (fr.ok) return { ok: true, provider: 'llm_fallback', usedFallback: true, text: fr.text, ...(fr.language ? { language: fr.language } : {}) };
        return { ok: false, provider: 'llm_fallback', usedFallback: true, fail: fr.fail };
      }
      return { ok: false, provider: p.provider, usedFallback: false, fail: r.fail };
    }
  }

  if (lastMissingConfig) {
    return {
      ok: false,
      provider: lastMissingConfig.provider,
      usedFallback: lastMissingConfig.usedFallback,
      fail: { kind: 'missing_config', code: 'missing_env', message: 'missing provider config' },
    };
  }

  return { ok: false, provider: primary, usedFallback: false, fail: { kind: 'unexpected', code: 'stt_provider_error' } };
}
