import { guardExternalEffect } from '@/lib/safety/no-external-effects';
import type { DialogueLanguage } from './dialogue-languages';
import { detectProductTranscriptLanguage } from './product-language';
export { detectProductTranscriptLanguage } from './product-language';
import { productCloudWhisperConfig } from './product-salute-config';
import { normalizeProductSttPcm, productSttPcmToWav } from './product-stt-audio';

// Verified live with the model-scoped Cloud.ru service key, HTTP 200 on 2026-12-07.
const ENDPOINT='https://foundation-models.api.cloud.ru/v1/audio/transcriptions';
const MODEL='openai/whisper-large-v3';
export async function transcribeProductCloudWhisper(audio:ArrayBuffer):Promise<{text:string;language?:DialogueLanguage;unsupportedLanguage?:boolean}>{
  guardExternalEffect('voice.cloudWhisper');
  const config=productCloudWhisperConfig();if(!config)throw Error('PRODUCT_CLOUD_WHISPER_UNAVAILABLE');
  const wav=productSttPcmToWav(await normalizeProductSttPcm(audio));
  const body=new FormData();body.set('model',MODEL);body.set('file',new Blob([new Uint8Array(wav)],{type:'audio/wav'}),'voice.wav');
  guardExternalEffect('voice.cloudWhisper');
  const result=await fetch(ENDPOINT,{method:'POST',headers:{Authorization:'Bearer '+config.key,Accept:'application/json'},body,redirect:'error',signal:AbortSignal.timeout(30000)});
  if(!result.ok){await result.body?.cancel().catch(()=>undefined);throw Object.assign(Error('PRODUCT_CLOUD_WHISPER_HTTP'),{status:result.status});}
  if(!result.body)throw Error('PRODUCT_CLOUD_WHISPER_EMPTY');
  const reader=result.body.getReader();const chunks:Uint8Array[]=[];let total=0;
  try{for(;;){const r=await reader.read();if(r.done)break;total+=r.value.length;if(total>262144)throw Error('PRODUCT_CLOUD_WHISPER_RESPONSE_TOO_LARGE');chunks.push(r.value);}}
  finally{await reader.cancel().catch(()=>undefined);}
  const parsed:unknown=JSON.parse(Buffer.concat(chunks).toString('utf8'));
  const text=parsed&&typeof parsed==='object'&&'text' in parsed?parsed.text:undefined;
  if(typeof text!=='string'||!text.trim()||text.length>16000)throw Error('PRODUCT_CLOUD_WHISPER_EMPTY');
  const language=detectProductTranscriptLanguage(text, parsed&&typeof parsed==='object'&&'language' in parsed?parsed.language:undefined);
  return {text:text.trim(),...(language?{language}:{}),...(!language?{unsupportedLanguage:true}:{})};
}
