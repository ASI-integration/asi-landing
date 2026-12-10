import { constants, openSync, fstatSync, readFileSync, closeSync } from 'node:fs';
import { DEFAULT_RUSSIAN_VOICE, SALUTESPEECH_VOICES } from './voice-provider-selection';

// Server-side product configuration only. No Engine policy or agent credentials.
export function productSaluteSelected(): boolean {
  return process.env.COMM_SALUTESPEECH_TTS_ENABLED === '1';
}
export function productSaluteConfig() {
  const key = process.env.COMM_SALUTESPEECH_API_KEY?.trim() ?? '';
  const voice = process.env.COMM_SALUTESPEECH_VOICE?.trim() || DEFAULT_RUSSIAN_VOICE;
  if (!productSaluteSelected() || !key || /\s/.test(key) || key === productCloudWhisperConfig()?.key || !Object.prototype.hasOwnProperty.call(SALUTESPEECH_VOICES, voice)) return null;
  return { key, voice };
}
export const PRODUCT_VOICE_MAX_SECONDS = 60;

export function productSaluteSttSelected(): boolean {
  return process.env.COMM_SALUTESPEECH_STT_ENABLED === '1';
}
export function productSaluteSttConfig() {
  const credentials = process.env.SALUTESPEECH_CLIENT_CREDENTIALS?.trim() ?? '';
  const scope = process.env.SALUTESPEECH_SCOPE?.trim() ?? '';
  if (productCloudWhisperSelected() || !productSaluteSttSelected() || !/^[A-Za-z0-9+/]+={0,2}$/.test(credentials) || credentials.length > 4096 ||
    !['SALUTE_SPEECH_PERS','SALUTE_SPEECH_CORP','SALUTE_SPEECH_B2B','SBER_SPEECH'].includes(scope)) return null;
  const decoded = Buffer.from(credentials,'base64');
  if (decoded.toString('base64') !== credentials || !/^[^:\s]+:[^\s]+$/.test(decoded.toString('utf8'))) return null;
  if (credentials === process.env.COMM_SALUTESPEECH_API_KEY?.trim()) return null;
  return { credentials, scope };
}

// Independent Cloud.ru Whisper-only credential, never sent to Sber OAuth or TTS.
export function productCloudWhisperSelected():boolean { return process.env.COMM_CLOUD_WHISPER_STT_ENABLED==='1'; }
export function productCloudWhisperConfig() {
  if(!productCloudWhisperSelected()||productSaluteSttSelected())return null;
  let key=process.env.COMM_CLOUD_WHISPER_API_KEY?.trim()??'';
  const path=process.env.COMM_CLOUD_WHISPER_API_KEY_FILE?.trim();
  if(path){
    if(key||!path.startsWith('/'))return null;
    let fd:number|undefined;
    try {
      fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
      const st=fstatSync(fd);
      if(!st.isFile()||st.size<1||st.size>4096||(st.mode&0o077)!==0||st.uid!==process.getuid?.())return null;
      key=readFileSync(fd,'utf8').trim();
    } catch {return null;} finally {if(fd!==undefined)closeSync(fd);}
  }
  if(!key||key.length>4096||/\s/.test(key))return null;
  return {key};
}
export function productSttSelected():boolean {return productCloudWhisperSelected()||productSaluteSttSelected();}
export function productSttConfigured():boolean {return productCloudWhisperSelected()?!!productCloudWhisperConfig():!!productSaluteSttConfig();}

// Product STT must not silently activate legacy TTS credentials.
export function productTtsManaged():boolean { return productSttSelected() || productSaluteSelected(); }
