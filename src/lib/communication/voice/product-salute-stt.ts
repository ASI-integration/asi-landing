import { dispatchProductVoiceAttempt, requireProductVoiceFinance, type ProductVoiceRuntime } from './paid-provider-admission';
import { normalizeProductSttPcm } from './product-stt-audio';

export async function transcribeProductSalute(audio: ArrayBuffer, runtime?: ProductVoiceRuntime): Promise<string> {
  const effect = 'voice.saluteStt';
  const finance = requireProductVoiceFinance(effect, runtime);
  const pcm = await normalizeProductSttPcm(audio);
  const result = await dispatchProductVoiceAttempt(effect, finance, {
    provider: 'sber', model: 'salutespeech-rest-v1', operation: 'stt',
    inputUnits: Math.ceil(pcm.byteLength / 32), outputUnits: 0,
    payload: JSON.stringify({ audio_base64: Buffer.from(pcm).toString('base64') }),
  }) as { text: string };
  return result.text;
}
