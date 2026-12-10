import { beforeEach, describe, expect, it, vi } from 'vitest';

const mockProcessMessage = vi.fn().mockResolvedValue({ outcome: 'replied' });

vi.mock('@/lib/communication/orchestrator', () => ({
  processMessage: (...args: unknown[]) => mockProcessMessage(...args),
}));

describe('MAX webhook route', () => {
  beforeEach(() => {
    process.env.ASI_MAX_ACCOUNT_ID='10000000-0000-4000-8000-000000000001';
    mockProcessMessage.mockClear();
    delete process.env.MAX_WEBHOOK_SECRET;
  });

  it('rejects webhook requests with invalid secret', async () => {
    process.env.MAX_WEBHOOK_SECRET = 'max-secret-1';
    const { POST } = await import('../route');
    const req = new Request('http://localhost/api/max/webhook', {
      method: 'POST',
      body: JSON.stringify({ update_type: 'message_created' }),
      headers: {
        'Content-Type': 'application/json',
        'X-Max-Bot-Api-Secret': 'wrong-secret',
      },
    });

    const res = await POST(req);

    expect(res.status).toBe(403);
    expect(mockProcessMessage).not.toHaveBeenCalled();
  });

  it('ignores unsupported webhook events safely', async () => {
    process.env.MAX_WEBHOOK_SECRET = 'max-secret-1';
    const { POST } = await import('../route');
    const req = new Request('http://localhost/api/max/webhook', {
      method: 'POST',
      body: JSON.stringify({ update_type: 'bot_started', update_id: 'event-1' }),
      headers: {
        'Content-Type': 'application/json',
        'X-Max-Bot-Api-Secret': 'max-secret-1',
      },
    });

    const res = await POST(req);
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body).toMatchObject({ ok: true, ignored: true, reason: 'unsupported_event' });
    expect(mockProcessMessage).not.toHaveBeenCalled();
  });

  it('ignores empty message_created events safely', async () => {
    process.env.MAX_WEBHOOK_SECRET = 'max-secret-1';
    const { POST } = await import('../route');
    const req = new Request('http://localhost/api/max/webhook', {
      method: 'POST',
      body: JSON.stringify({
        update_type: 'message_created',
        update_id: 'event-empty',
        message: {
          id: 'msg-empty',
          sender: { user_id: '112233', is_bot:false },
          recipient: { chat_id: '99001', chat_type:'dialog' as const },
          body: { text: '' },
        },
      }),
      headers: {
        'Content-Type': 'application/json',
        'X-Max-Bot-Api-Secret': 'max-secret-1',
      },
    });

    const res = await POST(req);
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body).toMatchObject({ ok: true, ignored: true, reason: 'empty_message' });
    expect(mockProcessMessage).not.toHaveBeenCalled();
  });

  it('sends message_created events into the shared orchestrator path', async () => {
    process.env.MAX_WEBHOOK_SECRET = 'max-secret-1';
    const { POST } = await import('../route');
    const req = new Request('http://localhost/api/max/webhook', {
      method: 'POST',
      body: JSON.stringify({
        update_type: 'message_created',
        update_id: 'event-11',
        timestamp: 1715158800,
        message: {
          id: 'msg-11',
          sender: { user_id: '112233', is_bot:false },
          recipient: { chat_id: '99001', chat_type:'dialog' as const },
          body: { text: 'вафля?' },
          timestamp: 1715158800,
        },
      }),
      headers: {
        'Content-Type': 'application/json',
        'X-Max-Bot-Api-Secret': 'max-secret-1',
      },
    });

    const res = await POST(req);
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body).toMatchObject({ ok: true });
    expect(mockProcessMessage).toHaveBeenCalledTimes(1);
    expect(mockProcessMessage.mock.calls[0][1]).toEqual({accountId:'10000000-0000-4000-8000-000000000001',authenticatedExternalRef:'112233'});
    expect(mockProcessMessage.mock.calls[0][0]).toEqual(
      expect.objectContaining({
        channel: 'max',
        externalUserId: '112233',
        chatId: '99001',
        messageText: 'вафля?',
      }),
    );
  });
});

describe('MAX private verified account boundary', () => {
  it.each(['chat','channel','no-sender','bot','missing-account','conflicting-chat','forged-body-account'])('checks %s', async mode => {
    mockProcessMessage.mockClear();
    process.env.MAX_WEBHOOK_SECRET='fixture-secret';
    process.env.ASI_MAX_ACCOUNT_ID='10000000-0000-4000-8000-000000000001';
    if(mode==='missing-account') delete process.env.ASI_MAX_ACCOUNT_ID;
    const payload={update_type:'message_created',account_id:'foreign',
      message:{sender:mode==='no-sender'?undefined:{user_id:'112233',is_bot:mode==='bot'},
        chat_id:mode==='conflicting-chat'?'99002':undefined,
        recipient:{chat_type:mode==='chat'?'chat':mode==='channel'?'channel':'dialog',chat_id:'99001',user_id:'112233'},
        body:{mid:'msg-1',text:'hello'}}};
    const {POST}=await import('../route');
    const res=await POST(new Request('http://localhost/api/max/webhook',{method:'POST',headers:{'X-Max-Bot-Api-Secret':'fixture-secret'},body:JSON.stringify(payload)}));
    expect(res.status).toBe(200);
    if(mode==='forged-body-account') expect(mockProcessMessage).toHaveBeenCalledWith(expect.anything(),{accountId:'10000000-0000-4000-8000-000000000001',authenticatedExternalRef:'112233'});
    else expect(mockProcessMessage).not.toHaveBeenCalled();
  });
});
