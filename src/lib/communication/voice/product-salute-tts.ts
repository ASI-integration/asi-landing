import { guardExternalEffect } from '@/lib/safety/no-external-effects';
import WebSocket from 'ws';
import { productSaluteConfig } from './product-salute-config';
import { prepareRussianSaluteSpeech, createSaluteSpeechAudioCollector, salutePcmToWav } from './provider-wire-contract';

/** Existing Cloud.ru voice contract, called by the product, not the Engine.
 * The caller's existing communication policy decides whether to speak.
 * One connection, fixed TLS destination, no retries, redirects or fallback.
 */
export async function synthesizeProductSalute(text: string): Promise<ArrayBuffer> {
  guardExternalEffect('voice.saluteTts');
  const config = productSaluteConfig();
  if (!config) throw new Error('PRODUCT_SALUTE_NOT_CONFIGURED');
  const plan = prepareRussianSaluteSpeech(text, config.voice, 'ru');
  const collect = createSaluteSpeechAudioCollector();
  return new Promise<ArrayBuffer>((resolve, reject) => {
    const socket = new WebSocket(plan.endpoint, {
      headers: { Authorization: `Bearer ${config.key}` },
      followRedirects: false, rejectUnauthorized: true, handshakeTimeout: 10000,
      maxPayload: 4 * 1024 * 1024, perMessageDeflate: false,
    });
    let settled = false;
    const finish = (audio?: ArrayBuffer) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (audio) { socket.close(); resolve(audio); }
      else { socket.terminate(); reject(new Error('PRODUCT_SALUTE_UNAVAILABLE')); }
    };
    const timer = setTimeout(() => finish(), 30000);
    socket.on('unexpected-response', (_request, response) => {
      response.resume();
      finish();
    });
    socket.on('error', () => finish());
    socket.on('close', () => finish());
    socket.once('open', () => {
      if (!settled) {
        try {
          guardExternalEffect('voice.saluteTts');
          socket.send(plan.payload, (error) => { if (error) finish(); });
        } catch { finish(); }
      }
    });
    socket.on('message', (data, binary) => {
      if (settled) return;
      try {
        if (binary) return finish();
        const raw = Buffer.isBuffer(data) ? data : Array.isArray(data) ? Buffer.concat(data) : Buffer.from(data);
        const pcm = collect.push(raw.toString('utf8'));
        if (pcm) finish(salutePcmToWav(pcm).buffer as ArrayBuffer);
      } catch { finish(); }
    });
  });
}
