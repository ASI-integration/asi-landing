import type { TelegramUpdate } from './types';

const COMMANDS = ['/status', '/tasks', '/report'] as const;
type Command = typeof COMMANDS[number];
const PRIVATE_MONITOR_ORIGIN = 'https://cloud-server-10718019.tail2807c3.ts.net:8443';
const ALLOWED_ORIGINS = new Set(['http://127.0.0.1:8766', PRIVATE_MONITOR_ORIGIN]);

export type OwnerMonitorCommand = { command: Command; ownerChatId: number | null };

/** Call only after Telegram webhook authentication. The owner ID is server-only.
 * Ordinary guest messages continue through the existing pipeline. */
export function ownerMonitorCommand(update: TelegramUpdate): OwnerMonitorCommand | null {
  const message = update.message;
  if (!message || update.edited_message || update.callback_query) return null;
  const text = message.text?.trim();
  if (!COMMANDS.includes(text as Command)) return null;
  const expected = process.env.ASI_OWNER_TELEGRAM_ID?.trim() ?? '';
  const id = Number(expected);
  const chat = message.chat as { id: number; type?: string } | undefined;
  const verified = /^[1-9]\d*$/.test(expected) && Number.isSafeInteger(id)
    && chat?.type === 'private' && chat.id === id
    && message.from?.id === id && message.from.is_bot === false;
  return { command: text as Command, ownerChatId: verified ? id : null };
}

/** No URL supplied by Telegram can influence the destination. The deployment
 * must configure the existing private monitor's allowed origin explicitly.
 * Missing connectivity is reported as unavailable, not guessed status. */
export async function readOwnerMonitorCommand(command: Command): Promise<string> {
  const origin = process.env.ASI_OWNER_MONITOR_ORIGIN?.trim() ?? '';
  const link = PRIVATE_MONITOR_ORIGIN + command;
  const unavailable = 'ASI monitor unavailable from the webhook host. Private monitor: ' + link;
  if (!COMMANDS.includes(command) || !ALLOWED_ORIGINS.has(origin)) return unavailable;
  try {
    const response = await fetch(origin + command, {
      method: 'GET', cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(3500),
    });
    if (!response.ok || !response.headers.get('content-type')?.toLowerCase().startsWith('text/plain')) return unavailable;
    const reader = response.body?.getReader();
    if (!reader) return unavailable;
    const decoder = new TextDecoder();
    let data = '';
    let bytes = 0;
    try {
      while (true) {
        const part = await reader.read();
        if (part.done) break;
        bytes += part.value.byteLength;
        if (bytes > 16000) { await reader.cancel(); return unavailable; }
        data += decoder.decode(part.value, { stream: true });
      }
      data += decoder.decode();
    } finally { reader.releaseLock(); }
    const value = data.trim();
    if (!value) return unavailable;
    return value.length > 3600 ? value.slice(0, 3600) + '\n\nFull report: ' + link : value;
  } catch {
    return unavailable;
  }
}
