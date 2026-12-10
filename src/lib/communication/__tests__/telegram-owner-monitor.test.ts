import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ownerMonitorCommand, readOwnerMonitorCommand } from '../telegram-owner-monitor';
import type { TelegramUpdate } from '../types';
const owner = 123456;
const update = (text: string, sender = owner, chatId = owner, chatType = 'private', isBot = false): TelegramUpdate => ({
  update_id: 1, message: { message_id: 1, text, from: { id: sender, is_bot: isBot }, chat: { id: chatId, type: chatType } as { id: number } }
});
beforeEach(() => {
  vi.stubEnv('ASI_OWNER_TELEGRAM_ID', String(owner));
  vi.stubEnv('ASI_OWNER_MONITOR_ORIGIN', 'http://127.0.0.1:8766');
});
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });
describe('owner-only monitor boundary', () => {
  it.each(['/status','/tasks','/report'])('accepts the exact owner command %s', text => {
    expect(ownerMonitorCommand(update(text))).toEqual({ command: text, ownerChatId: owner });
  });
  it.each([
    update('/status', 123457),
    update('/tasks', owner, 123457),
    update('/report', owner, owner, 'group'),
    update('/status', owner, owner, 'private', true),
  ])('denies nonowner, mismatched chat, group or bot sender', event => {
    expect(ownerMonitorCommand(event)?.ownerChatId).toBeNull();
  });
  it('fails closed without explicit owner ID', () => {
    vi.stubEnv('ASI_OWNER_TELEGRAM_ID', '');
    expect(ownerMonitorCommand(update('/status'))?.ownerChatId).toBeNull();
  });
  it('leaves normal guest text and edited updates out of the owner handler', () => {
    expect(ownerMonitorCommand(update('hello'))).toBeNull();
    expect(ownerMonitorCommand({ update_id: 1, edited_message: update('/status').message })).toBeNull();
  });
  it('reads fixed existing endpoint with no redirects', async () => {
    const fetchMock = vi.fn(async () => new Response('one.com reachable\nHEAD 123', { headers: { 'content-type': 'text/plain' } }));
    vi.stubGlobal('fetch', fetchMock);
    expect(await readOwnerMonitorCommand('/status')).toBe('one.com reachable\nHEAD 123');
    expect(fetchMock).toHaveBeenCalledWith('http://127.0.0.1:8766/status', expect.objectContaining({ method:'GET', redirect:'error', cache:'no-store' }));
  });
  it('does not fetch an arbitrary configured origin', async () => {
    vi.stubEnv('ASI_OWNER_MONITOR_ORIGIN', 'https://untrusted.invalid');
    const f = vi.fn(); vi.stubGlobal('fetch', f);
    expect(await readOwnerMonitorCommand('/tasks')).toContain('unavailable');
    expect(f).not.toHaveBeenCalled();
  });
  it('does not invent a status if the monitor is down', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('down', { status: 503 })));
    expect(await readOwnerMonitorCommand('/report')).toContain('unavailable');
  });
});
