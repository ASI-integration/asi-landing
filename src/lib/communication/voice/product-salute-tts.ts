import { DEFAULT_RUSSIAN_VOICE } from './voice-provider-selection';
import { productSaluteConfig } from './product-salute-config';
import { prepareRussianSaluteSpeech } from './provider-wire-contract';
import { dispatchProductVoiceAttempt, requireProductVoiceFinance, isProductOnlyVoiceFinance, isGuestProductVoiceFinance, type ProductVoiceRuntime } from './paid-provider-admission';

export async function synthesizeProductSalute(text: string, runtime?: ProductVoiceRuntime): Promise<ArrayBuffer> {
  const effect = 'voice.saluteTts';
  const finance = requireProductVoiceFinance(effect, runtime);
  const config = isProductOnlyVoiceFinance(finance) ? { voice: DEFAULT_RUSSIAN_VOICE } : productSaluteConfig();
  if (!config) throw new Error('PRODUCT_SALUTE_NOT_CONFIGURED');
  const plan = prepareRussianSaluteSpeech(text, config.voice, 'ru');
  const audio = await dispatchProductVoiceAttempt(effect, finance, {
    provider: plan.provider, model: plan.model, operation: 'tts',
    inputUnits: plan.utf8Bytes, outputUnits: 0, payload: plan.payload,
  });
  if (!(audio instanceof Uint8Array)) throw new Error('PRODUCT_SALUTE_UNAVAILABLE');
  return new Uint8Array(audio).buffer;
}

/** Optional companion audio for an already computed, authorized text reply.
 * No translated or invented transcript on STT failure. A missing grant,
 * exhausted quota or failed provider never discards the original reply.
 * Caller must still revalidate identity before releasing any response. */
export async function synthesizeProductGuestReplyOrText(reply:string,language:'ru'|'en',runtime?:ProductVoiceRuntime):
Promise<{reply:string;audio?:ArrayBuffer}>{
  if(language!=='ru'||!runtime||!isGuestProductVoiceFinance(runtime))return {reply};
  try{return {reply,audio:await synthesizeProductSalute(reply,runtime)};}
  catch{return {reply};}
}
