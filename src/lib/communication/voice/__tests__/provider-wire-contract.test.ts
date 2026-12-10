import {describe,it,expect} from 'vitest';
import {prepareProviderWire as prepare,decodeProviderWire as decode} from '../provider-wire-contract';
import type {PreparedPaidAttempt} from '../paid-provider-admission';
import {TURBO_MODEL,TURBO_VOICES} from '../admitted-voice-dialogue';
const base={requestId:'30000000-0000-4000-8000-000000000001',sessionId:'00000000-0000-4000-8000-000000000001',rateId:'fixture',purpose:'regular'} as const;
const stt:PreparedPaidAttempt={...base,provider:'openai',model:'whisper-1',operation:'stt',inputUnits:1000,outputUnits:0,
 payload:JSON.stringify({model:'whisper-1',encoding:'pcm_s16le',sample_rate:16000,channels:1,audio_base64:Buffer.alloc(32000).toString('base64')})};
const llmPayload=JSON.stringify({model:'deepseek-flash',max_tokens:256,messages:[{role:'system',content:'Reply JSON'},{role:'user',content:'Hello'}],response_format:{type:'json_object'}});
const llm:PreparedPaidAttempt={...base,provider:'deepseek',model:'deepseek-flash',operation:'llm',inputUnits:Buffer.byteLength(llmPayload)+1024,outputUnits:256,payload:llmPayload};
const text='Здравствуйте';
const tts:PreparedPaidAttempt={...base,provider:'elevenlabs',model:TURBO_MODEL,operation:'tts',inputUnits:Buffer.byteLength(text),outputUnits:0,
 payload:JSON.stringify({voice_id:TURBO_VOICES.Jade,output_format:'mp3_44100_128',body:{text,model_id:TURBO_MODEL,language_code:'ru'}})};
const bytes=(v:unknown)=>Buffer.from(JSON.stringify(v));
const result={choices:[{finish_reason:'stop',message:{role:'assistant',content:'{"safeToAnswer":true}'}}],usage:{prompt_tokens:100,completion_tokens:10}};
describe('provider protocol contract (no network)',()=>{
 it('builds exact mono PCM WAV and multipart for Whisper',async()=>{
   const p=prepare(stt);expect(p.endpoint).toBe('https://api.openai.com/v1/audio/transcriptions');
   const f=p.body as FormData;expect(f.get('model')).toBe('whisper-1');expect(f.get('response_format')).toBe('verbose_json');
   const b=Buffer.from(await (f.get('file') as Blob).arrayBuffer());
   expect(b.toString('ascii',0,4)).toBe('RIFF');expect(b.readUInt32LE(24)).toBe(16000);
   expect(b.readUInt16LE(22)).toBe(1);expect(b.readUInt16LE(34)).toBe(16);expect(b.readUInt32LE(40)).toBe(32000);
 });
 it('rejects understated audio and invalid base64',()=>{
   expect(()=>prepare({...stt,inputUnits:999})).toThrow();
   expect(()=>prepare({...stt,payload:JSON.stringify({...JSON.parse(stt.payload),audio_base64:'AA==!'})})).toThrow();
 });
 it('decodes supported STT response without fabricated confidence',()=>{
   expect(decode(stt,200,'application/json',bytes({text:'Привет',language:'russian',duration:1})).value).toEqual({text:'Привет',language:'russian'});
 });
 it('rejects excessive STT response duration',()=>expect(()=>decode(stt,200,'application/json',bytes({text:'Hello',language:'en',duration:10}))).toThrow());
 it('pins DeepSeek JSON and non-thinking mode',()=>{
   const p=prepare(llm);expect(p.endpoint).toBe('https://api.deepseek.com/chat/completions');
   expect(JSON.parse(p.body as string)).toMatchObject({model:'deepseek-flash',max_tokens:256,thinking:{type:'disabled'},stream:false,n:1});
 });
 it('rejects injected tools, extra messages or understated LLM budget',()=>{
   for(const p of [{tools:[]},{max_tokens:999},{messages:[]}])expect(()=>prepare({...llm,payload:JSON.stringify({...JSON.parse(llm.payload),...p})})).toThrow();
   expect(()=>prepare({...llm,inputUnits:1})).toThrow();
 });
 it('decodes one complete JSON model reply and bounded usage',()=>{
   expect(decode(llm,200,'application/json',bytes(result))).toEqual({value:{safeToAnswer:true},usage:{input:100,output:10}});
 });
 it('rejects truncated output, excessive usage and tool calls',()=>{
   for(const r of [{...result,choices:[{...result.choices[0],finish_reason:'length'}]},
      {...result,usage:{prompt_tokens:100,completion_tokens:257}},
      {...result,choices:[{...result.choices[0],message:{...result.choices[0].message,tool_calls:[]}}]}])
     expect(()=>decode(llm,200,'application/json',bytes(r))).toThrow();
 });
 it('pins only Turbo selected voices and exact language',()=>{
   const p=prepare(tts);expect(p.endpoint).toContain(TURBO_VOICES.Jade+'/stream?output_format=mp3_44100_128');
   expect(JSON.parse(p.body as string)).toEqual({text,model_id:TURBO_MODEL,language_code:'ru'});
   expect(()=>prepare({...tts,model:'eleven_flash_v2_5'})).toThrow();
   expect(()=>prepare({...tts,payload:JSON.stringify({...JSON.parse(tts.payload),voice_id:'other'})})).toThrow();
   expect(()=>prepare({...tts,inputUnits:1})).toThrow();
 });
 it('rejects alternate destinations and unexpected fields',()=>{
   expect(()=>prepare({...tts,payload:JSON.stringify({...JSON.parse(tts.payload),url:'https://example.com'})})).toThrow();
   expect(()=>prepare({...llm,provider:'other'})).toThrow();
 });
 it('rejects errors, redirects, wrong MIME and oversized data',()=>{
   for(const status of [301,403,429,500])expect(()=>decode(llm,status,'application/json',bytes(result))).toThrow();
   expect(()=>decode(tts,200,'application/json',bytes({}))).toThrow();
   expect(()=>decode(tts,200,'audio/mpeg',new Uint8Array(2097153))).toThrow();
 });
 it('recognizes MP3 header only, never treats an arbitrary JSON result as audio',()=>{
   const audio=new Uint8Array([0x49,0x44,0x33,4]);
   expect(decode(tts,200,'audio/mpeg',audio).value).toEqual(audio);
   expect(()=>decode(tts,200,'audio/mpeg',bytes({error:'failed'}))).toThrow();
 });
});

import {serializeProviderWire} from '../provider-wire-contract';
import {hashPaidAttempt} from '../paid-provider-admission';
import {createHash} from 'node:crypto';
describe('trusted executor HTTP byte serialization (no network)',()=>{
 it('serializes the bounded Whisper multipart body with exact WAV and media boundary',async()=>{
   const p=await serializeProviderWire(stt);
   expect(p.method).toBe('POST');expect(p.contentType).toMatch(/^multipart\/form-data; boundary=/);
   const form=await new Response(p.body,{headers:{'Content-Type':p.contentType}}).formData();
   expect(form.get('model')).toBe('whisper-1');expect(form.get('response_format')).toBe('verbose_json');
   const wav=Buffer.from(await (form.get('file') as Blob).arrayBuffer());expect(wav.readUInt32LE(40)).toBe(32000);
   expect(p.contentLength).toBe(p.body.byteLength);expect(p.requestHash).toBe(hashPaidAttempt(stt));
   expect(p.wireBodySha256).toBe(createHash('sha256').update(p.body).digest('hex'));
 });
 it('serializes only the pinned bounded DeepSeek JSON',async()=>{
   const p=await serializeProviderWire(llm);expect(p.contentType).toBe('application/json');expect(p.authKind).toBe('bearer');
   expect(JSON.parse(Buffer.from(p.body).toString('utf8'))).toMatchObject({model:'deepseek-flash',max_tokens:256,stream:false,n:1,thinking:{type:'disabled'}});
   expect(p.requestHash).toBe(hashPaidAttempt(llm));
 });
 it('serializes exact Turbo UTF-8 bytes with selected voice and no supplied credential',async()=>{
   const p=await serializeProviderWire(tts);expect(p.authKind).toBe('xi-api-key');expect(p.accept).toBe('audio/mpeg');
   expect(JSON.parse(Buffer.from(p.body).toString('utf8'))).toEqual({text,model_id:TURBO_MODEL,language_code:'ru'});
   expect(p.endpoint).toContain(TURBO_VOICES.Jade);expect(p.requestHash).toBe(hashPaidAttempt(tts));
   expect(p.contentLength).toBe(Buffer.from(p.body).length);
 });
 it('rejects invalid provider or input accounting before serialization',async()=>{
   await expect(serializeProviderWire({...stt,inputUnits:1})).rejects.toThrow();
   await expect(serializeProviderWire({...tts,provider:'other'})).rejects.toThrow();
 });
});

import {prepareRussianSaluteSpeech} from '../provider-wire-contract';
describe('owner-selected Russian SaluteSpeech (offline WSS request contract)',()=>{
 it('selects Elena by default and maps Anna to the tested provider ID',()=>{
  expect(prepareRussianSaluteSpeech('Здравствуйте, ASI.').voiceId).toBe('Bab-Debate');
  expect(prepareRussianSaluteSpeech('Здравствуйте, ASI.','Anna').voiceId).toBe('Bab-Freespeech');
 });
 it('retains the visible text and adapts only the standalone brand for audio',()=>{
  const original='Здравствуйте! Меня зовут ASI. ASI_2 и ASIX.';
  const p=prepareRussianSaluteSpeech(original);
  expect(p.displayText).toBe(original);expect(p.spokenText).toBe('Здравствуйте! Меня зовут эй эс ай. ASI_2 и ASIX.');
  expect(p.characters).toBe(Array.from(p.spokenText).length);expect(p.utf8Bytes).toBe(Buffer.byteLength(p.spokenText));
 });
 it('derives exactly the tested WSS event and fixed output format',()=>{
  const p=prepareRussianSaluteSpeech('Меня зовут ASI.','Elena');
  expect(p).toMatchObject({provider:'cloudru',model:'GigaChat/SaluteSpeech',endpoint:'wss://foundation-models.api.cloud.ru/v1/realtime',transport:'websocket',authKind:'bearer',sampleRate:24000,channels:1,encoding:'pcm_s16le'});
  expect(JSON.parse(p.payload)).toEqual({type:'response.create',model:p.model,response:{output_modalities:['audio'],audio:{output:{format:{type:'audio/pcm',rate:24000},voice:'Bab-Debate',speed:1}},input:[{type:'message',role:'user',content:[{type:'input_text',text:'Меня зовут эй эс ай.'}]}]}});
 });
 it('rejects unapproved voices and English until separate acceptance',()=>{
  for(const v of ['Gli-Freespeech','Bab-Energetic','__proto__','Jade',null])expect(()=>prepareRussianSaluteSpeech('Здравствуйте',v)).toThrow();
  expect(()=>prepareRussianSaluteSpeech('Hello ASI','Elena','en')).toThrow();
  expect(()=>prepareRussianSaluteSpeech('Hello ASI')).toThrow();
 });
 it('bounds actual synthesis text after brand substitution',()=>{
  expect(()=>prepareRussianSaluteSpeech('')).toThrow();expect(()=>prepareRussianSaluteSpeech('я'.repeat(4001))).toThrow();
  expect(()=>prepareRussianSaluteSpeech('я '+ 'ASI '.repeat(990))).toThrow();
 });
 it('does not silently route WSS through the old HTTP serializer',async()=>{
  const p=prepareRussianSaluteSpeech('Меня зовут ASI.');
  await expect(serializeProviderWire({...tts,provider:p.provider,model:p.model,payload:p.payload,inputUnits:p.utf8Bytes})).rejects.toThrow();
 });
});

describe('documented SpeechKit v1 RU candidate (offline, not activated)',()=>{
 const audio=Buffer.alloc(96000,4);
 const a:PreparedPaidAttempt={...stt,provider:'yandex',model:'speechkit-v1-general-ru',inputUnits:1,
   payload:JSON.stringify({model:'speechkit-v1-general-ru',encoding:'pcm_s16le',sample_rate:16000,channels:1,audio_base64:audio.toString('base64'),language:'ru-RU'})};
 it('pins Russian sync recognition and serializes the exact raw 3-second PCM without WAV or base64 framing',async()=>{
   const p=await serializeProviderWire(a);
   expect(p.endpoint).toBe('https://stt.api.cloud.yandex.net/speech/v1/stt:recognize?topic=general&lang=ru-RU&format=lpcm&sampleRateHertz=16000');
   expect(p.authKind).toBe('api-key');expect(p.contentType).toBe('application/octet-stream');
   expect(Buffer.from(p.body)).toEqual(audio);expect(p.requestHash).toBe(hashPaidAttempt(a));
   expect(p.wireBodySha256).toBe(createHash('sha256').update(audio).digest('hex'));
 });
 it('rejects unsupported language, altered format, extra endpoint fields and understated duration',()=>{
   for(const patch of [{language:'en-US'},{sample_rate:8000},{channels:2},{url:'https://example.com'},{audio_base64:'AA==!'}])
     expect(()=>prepare({...a,payload:JSON.stringify({...JSON.parse(a.payload),...patch})})).toThrow();
   expect(()=>prepare({...a,inputUnits:0})).toThrow();
   expect(()=>prepare({...a,inputUnits:3000})).toThrow();
 });
 it('reserves one full 15-second unit even for a short clip and two for 15s plus one sample',()=>{
   for(const [length,units] of [[2,1],[480000,1],[480002,2],[640000,2]]){
     const x={...a,inputUnits:units,payload:JSON.stringify({...JSON.parse(a.payload),audio_base64:Buffer.alloc(length).toString('base64')})};
     expect(()=>prepare(x)).not.toThrow();
     expect(()=>prepare({...x,inputUnits:units-1})).toThrow();
   }
 });
 it('accepts only successful bounded transcription without fabricated language or billing',()=>{
   expect(decode(a,200,'application/json',bytes({result:' Здравствуйте '}))).toEqual({value:{text:'Здравствуйте'}});
   for(const r of [{result:'',error_code:'bad'},{result:'ok',error_code:'bad'},{result:'x'.repeat(4001)},{text:'wrong protocol'}])
     expect(()=>decode(a,200,'application/json',bytes(r))).toThrow();
   expect(()=>decode(a,429,'application/json',bytes({result:'ok'}))).toThrow();
 });
});

import {serializeSaluteSpeechWire} from '../provider-wire-contract';
it('serializes exact owner-selected WSS application bytes and binds both hashes',async()=>{
 const p=prepareRussianSaluteSpeech('Здравствуйте, ASI.','Elena');
 const a={...tts,provider:p.provider,model:p.model,payload:p.payload,inputUnits:p.utf8Bytes};
 const wire=await serializeSaluteSpeechWire(a);
 expect(wire.transport).toBe('websocket');expect(wire.authKind).toBe('bearer');
 expect(Buffer.from(wire.body).toString('utf8')).toBe(p.payload);
 expect(wire.wireBodySha256).toBe(createHash('sha256').update(wire.body).digest('hex'));
 expect(wire.requestHash).toBe(hashPaidAttempt(a));
 await expect(serializeSaluteSpeechWire({...a,inputUnits:a.inputUnits-1})).rejects.toThrow();
});
