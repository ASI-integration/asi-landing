import { it, expect, vi, beforeEach, afterEach } from 'vitest';
import bcrypt from 'bcryptjs';
import { GET as start } from '@/app/api/auth/google/start/route';
import { GET as callback } from '@/app/api/auth/google/callback/route';
import { POST as signup } from '@/app/api/auth/signup/route';
import { POST as login } from '@/app/api/auth/login/route';
import { safeAuthRedirectPath, resolveSessionCookieDomain } from '../app-url';
const h=vi.hoisted(()=>({
  insert:vi.fn(),remove:vi.fn(),notice:vi.fn(),session:{save:vi.fn()} as Record<string,unknown>, account:vi.fn(), fetch:vi.fn(), verified:true, hash:'',
}));
const account={id:'test-id',email:'qa@example.invalid'};
vi.mock('@/lib/auth',()=>({getSession:async()=>h.session,isSessionSecretConfigured:()=>true}));
vi.mock('@/lib/accounts',()=>({ensureAccountForUser:h.account}));
vi.mock('@/lib/getIsRuHost',()=>({getIsRuHost:async()=>true}));
vi.mock('@/lib/telegram',()=>({sendTelegramMessage:h.notice}));
vi.mock('@/lib/supabase',()=>({supabase:{from:(table:string)=>({
  insert:(row:unknown)=>({select:()=>({single:()=>h.insert(table,row)})}),
  delete:()=>({eq:(key:string,id:string)=>h.remove(table,key,id)}),
  select:()=>({eq:(_:string,email:string)=>({
  single:async()=>({data:email===account.email?{...account,password_hash:h.hash}:null}),
  maybeSingle:async()=>({data:email===account.email?account:null}),
})})})}}));
vi.mock('google-auth-library',()=>({OAuth2Client:class {
  async verifyIdToken(){return {getPayload:()=>({email:account.email,aud:'qa-id',email_verified:h.verified})};}
}}));
const web='https://qa.example.invalid';
const dest='/dashboard/channel-connections';
const begin=async()=>new URL((await start(new Request(web+'/api/auth/google/start?redirect='+dest))).headers.get('location')!);
const finish=async(s:string)=>new URL((await callback(new Request(web+'/api/auth/google/callback?'+s))).headers.get('location')!);
beforeEach(()=>{
  vi.clearAllMocks(); h.session={save:vi.fn()};h.verified=true;
  vi.stubEnv('HOST_VARIANT','ru');vi.stubEnv('NEXT_PUBLIC_APP_URL',web);
  vi.stubEnv('GOOGLE_CLIENT_ID','qa-id');vi.stubEnv('GOOGLE_CLIENT_SECRET','offline-test');
  vi.stubGlobal('fetch',h.fetch.mockImplementation(async()=>Response.json({id_token:'mock'})));
});
afterEach(()=>{vi.unstubAllEnvs();vi.unstubAllGlobals();});
it('host-only session and approved local return path',()=>{
  expect(resolveSessionCookieDomain({NEXT_PUBLIC_APP_URL:web},'production')).toBeUndefined();
  for(const path of ['//off.invalid','/\\off.invalid','https://off.invalid']) expect(safeAuthRedirectPath(path)).toBe('/dashboard');
  expect(safeAuthRedirectPath(dest)).toBe(dest);
});
it('missing credentials keep the user on the RU login page',async()=>{
  vi.stubEnv('GOOGLE_CLIENT_SECRET','');const u=await begin();
  expect(u.origin+u.pathname).toBe(web+'/ru/connect');expect(u.searchParams.get('mode')).toBe('login');
  expect(u.searchParams.get('redirect')).toBe(dest);expect(h.fetch).not.toHaveBeenCalled();
});
it('wrong state or cancellation consumes the challenge without exchange',async()=>{
  for(const result of ['bad_state','cancelled']){
    const s=(await begin()).searchParams.get('state');
    const u=await finish(result==='cancelled'?'error=access_denied&state='+s:'code=test&state=bad');
    expect(u.searchParams.get('google_error')).toBe(result);expect(h.session.googleOauthState).toBeUndefined();
  }
  expect(h.fetch).not.toHaveBeenCalled();
});
it('verified callback returns once to selected cabinet section',async()=>{
  const u=await begin(); expect(u.searchParams.get('redirect_uri')).toBe(web+'/api/auth/google/callback');
  const args='code=mock&state='+u.searchParams.get('state');
  expect((await finish(args)).href).toBe(web+dest);expect(h.session.userId).toBe(account.id);
  expect((await finish(args)).searchParams.get('google_error')).toBe('bad_state');
  expect(h.fetch).toHaveBeenCalledTimes(1);expect(h.account).toHaveBeenCalledTimes(1);
});
it('unverified address never authenticates',async()=>{
  h.verified=false;const u=await begin();
  expect((await finish('code=mock&state='+u.searchParams.get('state'))).searchParams.get('google_error')).toBe('email_unverified');
  expect(h.session.userId).toBeUndefined();expect(h.account).not.toHaveBeenCalled();
});
it('email route verifies real bcrypt, rejects wrong password, then saves session',async()=>{
  h.hash=await bcrypt.hash('test-only',5);
  const post=(password:string)=>login(new Request(web+'/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:account.email.toUpperCase(),password})}));
  expect((await post('incorrect')).status).toBe(401);expect(h.session.save).not.toHaveBeenCalled();
  expect((await post('test-only')).status).toBe(200);expect(h.session.userId).toBe(account.id);
  expect(h.session.save).toHaveBeenCalledOnce();expect(h.account).toHaveBeenCalledWith(expect.objectContaining({ruCommercial:true}));
  expect(h.fetch).not.toHaveBeenCalled();
});

const emailRequest=()=>new Request(web+'/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},
 body:JSON.stringify({email:account.email,password:'in-memory-test'})});
it('SWITCH email cannot save an authenticated session on account failure',async()=>{
 h.hash=await bcrypt.hash('in-memory-test',5);h.account.mockRejectedValueOnce(new Error('no_account'));
 expect((await login(emailRequest())).status).toBe(500);
 expect(h.session.save).not.toHaveBeenCalled();expect(h.session.userId).toBeUndefined();
});
it('SWITCH Google consumes state but does not grant a failed account or reflect details',async()=>{
 const state=(await begin()).searchParams.get('state');h.account.mockRejectedValueOnce(new Error('do_not_echo'));
 const destUrl=await finish('debug=1&code=mock&state='+state);
 expect(destUrl.searchParams.get('google_error')).toBe('callback_failed');
 expect(destUrl.href).not.toContain('do_not_echo');expect(destUrl.searchParams.get('redirect')).toBe(dest);
 expect(h.session.userId).toBeUndefined();expect(h.session.googleOauthState).toBeUndefined();
});
it('SWITCH signup saves a password hash then account before session',async()=>{
 h.insert.mockResolvedValueOnce({data:account});
 const result=await signup(emailRequest());
 expect(result.status).toBe(200);
 const row=h.insert.mock.calls[0][1];expect(row.email).toBe(account.email);
 expect(await bcrypt.compare('in-memory-test',row.password_hash)).toBe(true);
 expect(h.account.mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(h.session.save as ReturnType<typeof vi.fn>).mock.invocationCallOrder[0]);
 expect(h.session.userId).toBe(account.id);expect(h.fetch).not.toHaveBeenCalled();
});
it('SWITCH registration rollback cannot leave signed-in session',async()=>{
 h.insert.mockResolvedValueOnce({data:account});h.account.mockRejectedValueOnce(new Error('no_account'));
 expect((await signup(emailRequest())).status).toBe(500);
 expect(h.remove).toHaveBeenCalledWith('users','id',account.id);
 expect(h.session.save).not.toHaveBeenCalled();expect(h.session.userId).toBeUndefined();
});
it('SWITCH duplicate signup does not grant access or delete the current owner',async()=>{
 h.insert.mockResolvedValueOnce({error:{code:'23505'}});
 expect((await signup(emailRequest())).status).toBe(409);
 expect(h.remove).not.toHaveBeenCalled();expect(h.session.save).not.toHaveBeenCalled();
});
