import { spawn } from 'node:child_process';
import { PRODUCT_VOICE_MAX_SECONDS } from './product-salute-config';
const MAX_PCM = PRODUCT_VOICE_MAX_SECONDS * 32000;
const MAX_INPUT = 2 * 1024 * 1024;
function fail(): never { throw Error('PRODUCT_STT_AUDIO_INVALID'); }
/** Only canonical mono PCM16 16 kHz WAV bypasses local decoding. */
function canonicalWav(b:Buffer):Buffer|undefined {
  if(b.length<44||b.toString('ascii',0,4)!=='RIFF'||b.toString('ascii',8,16)!=='WAVEfmt '||b.readUInt32LE(4)!==b.length-8||b.readUInt32LE(16)!==16||b.readUInt16LE(20)!==1||b.readUInt16LE(22)!==1||b.readUInt32LE(24)!==16000||b.readUInt32LE(28)!==32000||b.readUInt16LE(32)!==2||b.readUInt16LE(34)!==16||b.toString('ascii',36,40)!=='data'||b.readUInt32LE(40)!==b.length-44)return undefined;
  return b.subarray(44);
}
export async function normalizeProductSttPcm(audio:ArrayBuffer):Promise<Buffer> {
  if(!audio.byteLength||audio.byteLength>MAX_INPUT)return fail();
  const b=Buffer.from(audio); const direct=canonicalWav(b);
  if(direct){if(!direct.length||direct.length>MAX_PCM||direct.length%2)return fail();return direct;}
  // Decode only audio bytes from stdin; no filesystem/network media protocols.
  const format=b.subarray(0,4).toString('ascii')==='OggS'?'ogg':b.subarray(0,4).toString('hex')==='1a45dfa3'?'webm':b.subarray(0,4).toString('ascii')==='RIFF'?'wav':null;
  if(!format)return fail();
  return new Promise((resolve,reject)=>{
    const child=spawn(process.env.FFMPEG_PATH?.trim()||'ffmpeg',['-nostdin','-v','error','-protocol_whitelist','pipe','-f',format,'-i','pipe:0','-map','0:a:0','-vn','-sn','-dn','-ac','1','-ar','16000','-f','s16le','pipe:1'],{stdio:['pipe','pipe','ignore']});
    let total=0,done=false;const chunks:Buffer[]=[];
    const finish=(value?:Buffer)=>{if(done)return;done=true;clearTimeout(timer);if(value)resolve(value);else{child.kill('SIGKILL');reject(Error('PRODUCT_STT_AUDIO_INVALID'));}};
    const timer=setTimeout(()=>finish(),10000);
    child.on('error',()=>finish());child.stdin.on('error',()=>finish());
    child.stdout.on('data',(chunk:Buffer)=>{if(done)return;total+=chunk.length;if(total>MAX_PCM)return finish();chunks.push(chunk);});
    child.on('close',code=>{if(code!==0||!total||total%2)return finish();finish(Buffer.concat(chunks,total));});
    child.stdin.end(b);
  });
}

/** Canonical mono 16 kHz PCM16 WAV. */
export function productSttPcmToWav(pcm:Buffer):Uint8Array {
  const b=Buffer.alloc(44+pcm.length);b.write('RIFF',0);b.writeUInt32LE(b.length-8,4);b.write('WAVEfmt ',8);b.writeUInt32LE(16,16);b.writeUInt16LE(1,20);b.writeUInt16LE(1,22);b.writeUInt32LE(16000,24);b.writeUInt32LE(32000,28);b.writeUInt16LE(2,32);b.writeUInt16LE(16,34);b.write('data',36);b.writeUInt32LE(pcm.length,40);pcm.copy(b,44);return new Uint8Array(b);
}
