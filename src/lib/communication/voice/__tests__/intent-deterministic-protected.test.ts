import {describe,it,expect,vi} from 'vitest';
vi.mock('@/lib/openai',()=>({callLLM:vi.fn(async()=>{throw new Error('LEGACY_CALL_FORBIDDEN');})}));
import {callLLM} from '@/lib/openai';
import {detectIntent} from '../../intent';
import {IntentCategory} from '../../types';
describe('protected deterministic intent with legacy credentials configured',()=>{
 it('does not call legacy LLM even when a synthetic API key is configured',async()=>{
   vi.stubEnv('LLM_API_KEY','fixture-only-not-a-real-key');
   try{
     expect(await detectIntent('Как заселиться?',{deterministicOnly:true})).toMatchObject({intent:IntentCategory.CheckInInfo});
     expect(callLLM).not.toHaveBeenCalled();
   }finally{vi.unstubAllEnvs();}
 });
});
