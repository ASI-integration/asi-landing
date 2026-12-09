import {Buffer} from 'node:buffer';
import type {PreparedPaidAttempt} from './paid-provider-admission';
import { PRODUCT_VOICE_MAX_SECONDS } from './product-salute-config';
import {TURBO_MODEL,TURBO_VOICES,SALUTESPEECH_PROVIDER,SALUTESPEECH_MODEL,SALUTESPEECH_VOICES,DEFAULT_RUSSIAN_VOICE} from './voice-provider-selection';

/**
 * Protocol codec, NOT a dispatcher. No credentials, fetch, environment config,
 * fallback, retry or production authorization. The future authoritative
 * executor must revalidate this exact attempt under both financial boundaries.
 * STT and LLM candidates are not owner-approved production selections.
 */
export type WirePlan=Readonly<{
  endpoint:string; operation:'stt'|'llm'|'tts';
  authKind:'bearer'|'xi-api-key'|'api-key';
  body:FormData|string|Blob; contentType:'multipart'|'application/json'|'application/octet-stream'|'audio/x-pcm;bit=16;rate=16000';
  accept:'application/json'|'audio/mpeg';
  maxResponseBytes:number;
}>;
const bad=():never=>{throw new Error('PROVIDER_WIRE_CONTRACT_REJECTED');};
function record(v:unknown):Record<string,unknown>{
  if(!v||typeof v!=='object'||Array.isArray(v))return bad();
  return v as Record<string,unknown>;
}
function exact(v:Record<string,unknown>,keys:string[]):void {
  if(Object.keys(v).length!==keys.length||keys.some(k=>!Object.prototype.hasOwnProperty.call(v,k)))bad();
}
function parse(v:string):Record<string,unknown>{
  try{return record(JSON.parse(v));}catch{return bad();}
}
function positiveUnits(v:number):boolean{return Number.isSafeInteger(v)&&v>0;}
function wav(pcm:Buffer,sampleRate=16000):Buffer{
  const header=Buffer.alloc(44);
  header.write('RIFF',0);header.writeUInt32LE(36+pcm.length,4);
  header.write('WAVEfmt ',8);header.writeUInt32LE(16,16);
  header.writeUInt16LE(1,20);header.writeUInt16LE(1,22);
  header.writeUInt32LE(sampleRate,24);header.writeUInt32LE(sampleRate*2,28);
  header.writeUInt16LE(2,32);header.writeUInt16LE(16,34);
  header.write('data',36);header.writeUInt32LE(pcm.length,40);
  return Buffer.concat([header,pcm]);
}
/** SpeechKit sync tariff: each started 15s mono segment is charged.
 * This is a conservative candidate unit contract, not an enabled rate. */
export function speechKitSyncBillingUnits(pcmBytes:number):number{
  if(!Number.isSafeInteger(pcmBytes)||pcmBytes<2||pcmBytes>640000||pcmBytes%2)return bad();
  return Math.ceil(pcmBytes/(15*16000*2));
}
export function prepareProviderWire(a:PreparedPaidAttempt):WirePlan{
  const cloudWhisper = a.operation === 'stt' && a.provider === 'cloudru' && a.model === 'openai/whisper-large-v3';
  const saluteStt = a.operation === 'stt' && a.provider === 'sber' && a.model === 'salutespeech-rest-v1';
  const productPcmLimit = PRODUCT_VOICE_MAX_SECONDS * 32000;
  const payloadLimit = cloudWhisper || saluteStt ? Math.ceil(productPcmLimit / 3) * 4 + 128 : 900000;
  if(!positiveUnits(a.inputUnits)||!Number.isSafeInteger(a.outputUnits)||a.outputUnits<0||
     typeof a.payload!=='string'||a.payload.length>payloadLimit)return bad();
  const p=parse(a.payload);
  if(a.operation==='stt'&&a.provider==='openai'&&a.model==='whisper-1'){
    exact(p,['model','encoding','sample_rate','channels','audio_base64']);
    if(p.model!==a.model||p.encoding!=='pcm_s16le'||p.sample_rate!==16000||p.channels!==1||
       typeof p.audio_base64!=='string'||a.outputUnits!==0)return bad();
    const pcm=Buffer.from(p.audio_base64,'base64');
    if(pcm.toString('base64')!==p.audio_base64||pcm.length<2||pcm.length>640000||pcm.length%2||
       a.inputUnits!==Math.ceil(pcm.length/32))return bad();
    const form=new FormData();
    form.set('model',a.model);form.set('response_format','verbose_json');
    form.set('file',new Blob([new Uint8Array(wav(pcm))],{type:'audio/wav'}),'segment.wav');
    return {endpoint:'https://api.openai.com/v1/audio/transcriptions',operation:'stt',authKind:'bearer',
      body:form,contentType:'multipart',accept:'application/json',maxResponseBytes:262144};
  }
  if (cloudWhisper || saluteStt) {
    exact(p, ['audio_base64']);
    if (typeof p.audio_base64 !== 'string' || a.outputUnits !== 0) return bad();
    const pcm = Buffer.from(p.audio_base64, 'base64');
    if (pcm.toString('base64') !== p.audio_base64 || pcm.length < 2 || pcm.length > productPcmLimit
      || pcm.length % 2 || a.inputUnits !== Math.ceil(pcm.length / 32)) return bad();
    if (saluteStt) {
      // Only a trusted executor can obtain the bearer token and fence the
      // OAuth exchange as well as dispatch. There is no product OAuth client.
      return { endpoint: 'https://smartspeech.sber.ru/rest/v1/speech:recognize', operation: 'stt', authKind: 'bearer',
        body: new Blob([new Uint8Array(pcm)]), contentType: 'audio/x-pcm;bit=16;rate=16000',
        accept: 'application/json', maxResponseBytes: 262144 };
    }
    const form = new FormData();
    form.set('model', a.model);
    form.set('file', new Blob([new Uint8Array(wav(pcm))], { type: 'audio/wav' }), 'voice.wav');
    return { endpoint: 'https://foundation-models.api.cloud.ru/v1/audio/transcriptions', operation: 'stt',
      authKind: 'bearer', body: form, contentType: 'multipart', accept: 'application/json', maxResponseBytes: 262144 };
  }
  // Documented SpeechKit v1 candidate; not an approved rate or live route.
  // Fixed Russian locale; the response is not language-identification evidence.
  if(a.operation==='stt'&&a.provider==='yandex'&&a.model==='speechkit-v1-general-ru'){
    exact(p,['model','encoding','sample_rate','channels','audio_base64','language']);
    if(p.model!==a.model||p.encoding!=='pcm_s16le'||p.sample_rate!==16000||p.channels!==1||
       p.language!=='ru-RU'||typeof p.audio_base64!=='string'||a.outputUnits!==0)return bad();
    const pcm=Buffer.from(p.audio_base64,'base64');
    if(pcm.toString('base64')!==p.audio_base64||pcm.length<2||pcm.length>640000||pcm.length%2||
       a.inputUnits!==speechKitSyncBillingUnits(pcm.length))return bad();
    return {endpoint:'https://stt.api.cloud.yandex.net/speech/v1/stt:recognize?topic=general&lang=ru-RU&format=lpcm&sampleRateHertz=16000',
      operation:'stt',authKind:'api-key',body:new Blob([new Uint8Array(pcm)],{type:'application/octet-stream'}),
      contentType:'application/octet-stream',accept:'application/json',maxResponseBytes:262144};
  }
  if(a.operation==='llm'&&a.provider==='deepseek'&&a.model==='deepseek-flash'){
    exact(p,['model','max_tokens','messages','response_format']);
    if(p.model!==a.model||p.max_tokens!==256||a.outputUnits!==256||
       a.inputUnits<Buffer.byteLength(a.payload,'utf8')+1024||
       !Array.isArray(p.messages)||p.messages.length!==2)return bad();
    const system=record(p.messages[0]),user=record(p.messages[1]),fmt=record(p.response_format);
    exact(system,['role','content']);exact(user,['role','content']);exact(fmt,['type']);
    if(system.role!=='system'||user.role!=='user'||fmt.type!=='json_object'||
       typeof system.content!=='string'||!system.content||system.content.length>4000||
       typeof user.content!=='string'||!user.content.trim()||user.content.length>4000)return bad();
    return {endpoint:'https://api.deepseek.com/chat/completions',operation:'llm',authKind:'bearer',
      body:JSON.stringify({...p,thinking:{type:'disabled'},stream:false,n:1}),
      contentType:'application/json',accept:'application/json',maxResponseBytes:65536};
  }
  if(a.operation==='tts'&&a.provider==='elevenlabs'&&a.model===TURBO_MODEL){
    exact(p,['voice_id','output_format','body']);
    const body=record(p.body);exact(body,['text','model_id','language_code']);
    if(typeof p.voice_id!=='string'||!Object.values(TURBO_VOICES).some(v=>v===p.voice_id)||
       p.output_format!=='mp3_44100_128'||body.model_id!==TURBO_MODEL||
       (body.language_code!=='ru'&&body.language_code!=='en')||
       typeof body.text!=='string'||!body.text.trim()||body.text.length>4000||
       a.inputUnits!==Buffer.byteLength(body.text,'utf8')||a.outputUnits!==0)return bad();
    return {endpoint:'https://api.elevenlabs.io/v1/text-to-speech/'+p.voice_id+'/stream?output_format=mp3_44100_128',
      operation:'tts',authKind:'xi-api-key',body:JSON.stringify(body),contentType:'application/json',
      accept:'audio/mpeg',maxResponseBytes:2097152};
  }
  return bad();
}
export type WireDecoded=Readonly<{value:unknown;usage?:Readonly<{input:number;output:number}>}>;
/** A response is data, never a financial receipt. Reject unknown or incomplete
 * results, never auto-retry. The caller retains the pessimistic reservation.
 * No raw provider error, request body or transcript is logged here. */
export function decodeProviderWire(a:PreparedPaidAttempt,status:number,mime:string,bytes:Uint8Array):WireDecoded{
  const plan=prepareProviderWire(a);
  if(status!==200||!(bytes instanceof Uint8Array)||!bytes.byteLength||bytes.byteLength>plan.maxResponseBytes)return bad();
  const kind=mime.split(';',1)[0].trim().toLowerCase();
  if(kind!==plan.accept)return bad();
  if(a.operation==='tts'){
    const mp3=bytes.length>=4&&((bytes[0]===0x49&&bytes[1]===0x44&&bytes[2]===0x33)||
      (bytes[0]===0xff&&(bytes[1]&0xe0)===0xe0));
    if(!mp3)return bad();
    return {value:new Uint8Array(bytes)};
  }
  const r=parse(Buffer.from(bytes).toString('utf8'));
  if (a.operation === 'stt' && (a.provider === 'cloudru' || a.provider === 'sber')) {
    if (a.provider === 'sber' && (r.status !== 200 || !Array.isArray(r.result) || !r.result.length)) return bad();
    const speech = a.provider === 'sber' ? record((r.result as unknown[])[0]) : r;
    const text = speech.normalized_text ?? speech.text;
    if (typeof text !== 'string' || !text.trim() || text.length > 16000) return bad();
    return { value: { text: text.trim(), language: typeof r.language === 'string' ? r.language : undefined } };
  }
  if(a.operation==='stt'&&a.provider==='yandex'){
    if(typeof r.result!=='string'||!r.result.trim()||r.result.length>4000||
       'error_code' in r||'error_message' in r||'error' in r)return bad();
    return {value:{text:r.result.trim()}};
  }
  if(a.operation==='stt'){
    if(typeof r.text!=='string'||!r.text.trim()||r.text.length>4000||
       typeof r.language!=='string'||!r.language.trim()||r.language.length>60||
       typeof r.duration!=='number'||!Number.isFinite(r.duration)||r.duration<0||
       r.duration>a.inputUnits/1000+0.1)return bad();
    return {value:{text:r.text,language:r.language}};
  }
  if(!Array.isArray(r.choices)||r.choices.length!==1)return bad();
  const c=record(r.choices[0]),m=record(c.message),usage=record(r.usage);
  if(c.finish_reason!=='stop'||m.role!=='assistant'||typeof m.content!=='string'||
     m.tool_calls!=null||m.refusal||m.reasoning_content)return bad();
  const i=usage.prompt_tokens,o=usage.completion_tokens;
  if(typeof i!=='number'||!Number.isSafeInteger(i)||i<0||i>a.inputUnits||
     typeof o!=='number'||!Number.isSafeInteger(o)||o<0||o>a.outputUnits)return bad();
  return {value:parse(m.content),usage:{input:i,output:o}};
}

/** Derive actual bounded HTTP body bytes inside the trusted executor, never
 * accept a caller's URL, authorization header, multipart boundary or framing.
 * Constructing a Request does not perform I/O. This is not a network permit.
 * The executor must verify the hashes, own the bytes and pass them through the
 * existing financial transport fence before any external write.
 */
export async function serializeProviderWire(input:PreparedPaidAttempt){
  const a=Object.freeze({...input});
  const plan=prepareProviderWire(a);
  const headers:Record<string,string>={Accept:plan.accept};
  if(plan.contentType!=='multipart')headers['Content-Type']=plan.contentType;
  const request=new Request(plan.endpoint,{method:'POST',headers,body:plan.body,redirect:'error'});
  const media=request.headers.get('content-type');
  if(!media||(plan.contentType==='multipart'?!media.startsWith('multipart/form-data; boundary='):media!==plan.contentType))return bad();
  const body=new Uint8Array(await request.arrayBuffer());
  if(!body.byteLength||body.byteLength>2*1024*1024)return bad();
  const {createHash}=await import('node:crypto');
  const {hashPaidAttempt}=await import('./paid-provider-admission');
  return {endpoint:plan.endpoint,method:'POST' as const,authKind:plan.authKind,contentType:media,accept:plan.accept,
    maxResponseBytes:plan.maxResponseBytes,body,contentLength:body.byteLength,
    requestHash:hashPaidAttempt(a),wireBodySha256:createHash('sha256').update(body).digest('hex')};
}

/** Russian voice audition contract. Deliberately separate from HTTP POST:
 * the existing HTTP-only executor cannot dispatch WebSocket messages.
 * No network, credentials, rate approval or automatic fallback here.
 * The future protected executor must regenerate and hash these exact bytes,
 * and fence handshake and application frames using existing financial gates.
 */
export function prepareRussianSaluteSpeech(text:string,voice:unknown=DEFAULT_RUSSIAN_VOICE,language:unknown='ru') {
  if(language!=='ru'||typeof voice!=='string'||!Object.prototype.hasOwnProperty.call(SALUTESPEECH_VOICES,voice)||
     typeof text!=='string'||!text.trim()||text.length>4000||!/[А-Яа-яЁё]/.test(text))return bad();
  // Only synthesis text changes; never change the displayed brand or business reply.
  const spokenText=text.replace(/(^|[^A-Za-zА-Яа-яЁё0-9_])ASI(?=$|[^A-Za-zА-Яа-яЁё0-9_])/g,'$1эй эс ай');
  if(spokenText.length>4000)return bad();
  const selected=SALUTESPEECH_VOICES[voice as keyof typeof SALUTESPEECH_VOICES];
  const payload=JSON.stringify({type:'response.create',model:SALUTESPEECH_MODEL,response:{
    output_modalities:['audio'],audio:{output:{format:{type:'audio/pcm',rate:24000},voice:selected,speed:1}},
    input:[{type:'message',role:'user',content:[{type:'input_text',text:spokenText}]}]}});
  return Object.freeze({provider:SALUTESPEECH_PROVIDER,model:SALUTESPEECH_MODEL,operation:'tts' as const,
    endpoint:'wss://foundation-models.api.cloud.ru/v1/realtime',transport:'websocket' as const,
    authKind:'bearer' as const,voiceId:selected,language:'ru' as const,displayText:text,spokenText,
    payload,characters:Array.from(spokenText).length,utf8Bytes:Buffer.byteLength(spokenText,'utf8'),
    sampleRate:24000,channels:1,encoding:'pcm_s16le' as const});
}

export const SALUTE_MAX_PCM_BYTES=48000*90;
/** Recompute the exact approved event before either executor admission.
 * Units are a conservative UTF-8 byte upper bound on billed characters;
 * an independently approved matching tariff is still mandatory. */
export function prepareSaluteSpeechAttempt(a:PreparedPaidAttempt){
  if(a.provider!==SALUTESPEECH_PROVIDER||a.model!==SALUTESPEECH_MODEL||a.operation!=='tts'||
     a.outputUnits!==0||typeof a.payload!=='string'||a.payload.length>40000)return bad();
  const e=parse(a.payload), r=record(e.response), audio=record(record(r.audio).output);
  if(!Array.isArray(r.input)||r.input.length!==1)return bad();
  const m=record(r.input[0]);
  if(!Array.isArray(m.content)||m.content.length!==1)return bad();
  const c=record(m.content[0]);
  const voice=Object.entries(SALUTESPEECH_VOICES).find(([,id])=>id===audio.voice)?.[0];
  if(!voice||typeof c.text!=='string')return bad();
  const plan=prepareRussianSaluteSpeech(c.text,voice,'ru');
  if(plan.payload!==a.payload||a.inputUnits!==plan.utf8Bytes)return bad();
  return Object.freeze({...plan,maxResponseBytes:SALUTE_MAX_PCM_BYTES});
}
/** Provider event accumulator: no I/O, no retry. Only a completed response
 * with bounded canonical base64 PCM may be returned to the financial executor.
 * Caller must terminate on error, cancellation, deadline or disconnect. */
export function createSaluteSpeechAudioCollector(){
  const pieces:Buffer[]=[];let total=0,terminal=false,count=0;
  return {push(raw:string):Uint8Array|undefined {
    if(terminal)return bad();
    try{
      if(typeof raw!=='string'||raw.length>4*1024*1024||++count>4096)return bad();
      const e=parse(raw);
      if(e.type==='error')return bad();
      if(e.type==='response.output_audio.delta'){
        if(typeof e.delta!=='string'||!e.delta.length)return bad();
        const b=Buffer.from(e.delta,'base64');
        if(b.toString('base64')!==e.delta||!b.length||total+b.length>SALUTE_MAX_PCM_BYTES)return bad();
        pieces.push(b);total+=b.length;
      }else if(e.type==='response.done'){
        if(record(e.response).status!=='completed'||!total||total%2)return bad();
        terminal=true;return new Uint8Array(Buffer.concat(pieces,total));
      }else if(typeof e.type!=='string')return bad();
      return undefined;
    }catch{terminal=true;pieces.length=0;return bad();}
  }};
}
export function decodeSaluteSpeechPcm(a:PreparedPaidAttempt,pcm:Uint8Array):Uint8Array{
  prepareSaluteSpeechAttempt(a);
  return salutePcmToWav(pcm);
}
/** Pure audio codec shared by the product and the existing candidate. */
export function salutePcmToWav(pcm:Uint8Array):Uint8Array{
  if(!(pcm instanceof Uint8Array)||!pcm.length||pcm.length%2||pcm.length>SALUTE_MAX_PCM_BYTES)return bad();
  return new Uint8Array(wav(Buffer.from(pcm),24000));
}

/** Trusted executor exact WSS application bytes. No network or credential.
 * Transport independently checks PG/global reservations and fences Upgrade
 * and every masked frame write. Hash covers the canonical unmasked event. */
export async function serializeSaluteSpeechWire(input:PreparedPaidAttempt){
  const a=Object.freeze({...input});
  const plan=prepareSaluteSpeechAttempt(a);
  const bytes=new Uint8Array(Buffer.from(plan.payload,'utf8'));
  const {createHash}=await import('node:crypto');
  const {hashPaidAttempt}=await import('./paid-provider-admission');
  return {endpoint:plan.endpoint,transport:plan.transport,authKind:plan.authKind,
    requestHash:hashPaidAttempt(a),wireBodySha256:createHash('sha256').update(bytes).digest('hex'),
    body:bytes,contentLength:bytes.length,maxResponseBytes:plan.maxResponseBytes};
}

/** Product-only allowlist. The shared codecs enforce exact payload and units. */
export function prepareProductVoiceWire(a: PreparedPaidAttempt, purpose:'public_onboarding'|'regular'='public_onboarding') {
  if (a.purpose !== purpose || !['public_onboarding','regular'].includes(purpose)) return bad();
  if (a.provider === 'cloudru' && a.operation === 'tts') {
    const plan = prepareSaluteSpeechAttempt(a);
    if (plan.voiceId !== SALUTESPEECH_VOICES.Elena) return bad();
    return Object.freeze({
      route: 'saluteTts' as const, endpoint: plan.endpoint, authKind: plan.authKind,
      payload: plan.payload, maxResponseBytes: plan.maxResponseBytes,
    });
  }
  if (a.operation !== 'stt') return bad();
  if (a.provider === 'cloudru' && a.model === 'openai/whisper-large-v3') {
    return Object.freeze({ ...prepareProviderWire(a), route: 'cloudWhisper' as const });
  }
  if (a.provider === 'sber' && a.model === 'salutespeech-rest-v1') {
    return Object.freeze({ ...prepareProviderWire(a), route: 'saluteStt' as const });
  }
  return bad();
}
