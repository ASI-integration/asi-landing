import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { chmodSync, mkdtempSync, rmSync, symlinkSync, statSync } from 'node:fs';
import { spawn, execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { reservePublicSttAttempt, initializePublicSttBudget, reserveProductVoiceIntent } from '../public-stt-budget';
let root:string;
const date=new Date('2026-12-07T12:00:00Z');
const code="const {reservePublicSttAttempt}=require('./src/lib/communication/voice/public-stt-budget.ts');process.stdout.write(reservePublicSttAttempt(process.argv[1],new Date(process.argv[2])));";
const args=(d=date)=>['--import','tsx','-e',code,root,d.toISOString()];
function child(){return new Promise<string>((resolve,reject)=>{const p=spawn(process.execPath,args(),{stdio:['ignore','pipe','pipe']});let out='',err='';p.stdout.on('data',x=>out+=x);p.stderr.on('data',x=>err+=x);p.on('error',reject);p.on('close',c=>c===0?resolve(out):reject(Error(err)));});}
beforeEach(()=>{root=mkdtempSync(join(tmpdir(),'asi-stt-budget-'));});
afterEach(()=>rmSync(root,{recursive:true,force:true}));
describe('durable daily public STT budget',()=>{
 it('preserves consumed slots across fresh OS processes and rolls only at UTC day boundary',()=>{for(let i=0;i<8;i++)expect(execFileSync(process.execPath,args(),{encoding:'utf8'})).toBe('allowed');expect(execFileSync(process.execPath,args(),{encoding:'utf8'})).toBe('limit');expect(execFileSync(process.execPath,args(new Date('2026-12-08T00:00:00Z')),{encoding:'utf8'})).toBe('allowed');},20000);
 it('concurrent processes cannot exceed the eight slots',async()=>{const r=await Promise.all(Array.from({length:12},child));expect(r.filter(x=>x==='allowed')).toHaveLength(8);expect(r.filter(x=>x==='limit')).toHaveLength(4);},20000);
 it('initializes a private leaf at startup without resetting existing quota',()=>{const leaf=join(root,'quota');expect(initializePublicSttBudget(leaf,true)).toBe(true);expect(statSync(leaf).mode&0o777).toBe(0o700);for(let i=0;i<8;i++)expect(reservePublicSttAttempt(leaf,date)).toBe('allowed');expect(initializePublicSttBudget(leaf,true)).toBe(true);expect(reservePublicSttAttempt(leaf,date)).toBe('limit');expect(initializePublicSttBudget(join(root,'missing'),false)).toBe(false);chmodSync(root,0o755);expect(initializePublicSttBudget(leaf,true)).toBe(false);});
 it('fails closed on absent, insecure, symlinked storage',()=>{expect(reservePublicSttAttempt(join(root,'missing'),date)).toBe('unavailable');chmodSync(root,0o755);expect(reservePublicSttAttempt(root,date)).toBe('unavailable');chmodSync(root,0o700);const link=join(root,'link');symlinkSync(root,link);expect(reservePublicSttAttempt(link,date)).toBe('unavailable');});
});

 it('admits eight independent slots per operation and retains legacy STT slots',()=>{
   for(let i=0;i<8;i++)expect(reservePublicSttAttempt(root,date)).toBe('allowed');
   expect(reservePublicSttAttempt(root,date)).toBe('limit');
   for(let i=0;i<8;i++)expect(reservePublicSttAttempt(root,date,'tts')).toBe('allowed');
   expect(reservePublicSttAttempt(root,date,'tts')).toBe('limit');
 });

it('persists one-shot intent across fresh processes and rejects reuse after restart',()=>{
 const id='00000000-0000-4000-8000-000000000123';
 expect(reserveProductVoiceIntent(root,id)).toBe(true);
 const script="const {reserveProductVoiceIntent}=require('./src/lib/communication/voice/public-stt-budget.ts');process.stdout.write(String(reserveProductVoiceIntent(process.argv[1],process.argv[2])));";
 expect(execFileSync(process.execPath,['--import','tsx','-e',script,root,id],{encoding:'utf8'})).toBe('false');
});
