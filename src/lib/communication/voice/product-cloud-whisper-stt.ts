import type { DialogueLanguage } from './dialogue-languages';
import { detectProductTranscriptLanguage } from './product-language';
import { dispatchProductVoiceAttempt, requireProductVoiceFinance, type ProductVoiceRuntime } from './paid-provider-admission';
import { normalizeProductSttPcm } from './product-stt-audio';
export { detectProductTranscriptLanguage } from './product-language';

export async function transcribeProductCloudWhisper(audio: ArrayBuffer, runtime?: ProductVoiceRuntime):
Promise<{ text: string; language?: DialogueLanguage; unsupportedLanguage?: boolean }> {
  const effect = 'voice.cloudWhisper';
  const finance = requireProductVoiceFinance(effect, runtime);
  const pcm = await normalizeProductSttPcm(audio);
  const result = await dispatchProductVoiceAttempt(effect, finance, {
    provider: 'cloudru', model: 'openai/whisper-large-v3', operation: 'stt',
    inputUnits: Math.ceil(pcm.byteLength / 32), outputUnits: 0,
    payload: JSON.stringify({ audio_base64: Buffer.from(pcm).toString('base64') }),
  }) as { text: string; language?: string };
  const language = detectProductTranscriptLanguage(result.text, result.language);
  return { text: result.text, ...(language ? { language } : { unsupportedLanguage: true }) };
}
