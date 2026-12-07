import {describe,expect,it,vi} from 'vitest';
import {runAdmittedProviderAttempt as run, hashPaidAttempt, type PreparedPaidAttempt,type AdmissionRequest} from '../paid-provider-admission';
const attempt: PreparedPaidAttempt={
  requestId:'30000000-0000-4000-8000-000000000001',sessionId:'00000000-0000-4000-8000-000000000001',
  rateId:'test-rate',provider:'fixture',model:'turbo',operation:'tts',purpose:'regular',inputUnits:5,outputUnits:0,payload:'{"text":"hello"}',
};
const grant=(r:AdmissionRequest)=>({allowed:true,request_id:r.requestId,request_hash:r.requestHash,currency:'RUB',
  provider:attempt.provider,model:attempt.model,operation:attempt.operation,maximum_micros:50});
function deps(){return {readEngineHold:vi.fn<()=>Promise<boolean|null>>().mockResolvedValue(false),
  authorizeOnce:vi.fn(async (r:AdmissionRequest)=>grant(r) as unknown),
  dispatchOnce:vi.fn(async (a:PreparedPaidAttempt)=>a.payload)};}
describe('paid provider admission',()=>{
  it('reserves then dispatches one exact bound request',async()=>{
    const d=deps();
    expect(await run(attempt,d)).toMatchObject({status:'completed',maximumMicros:50,value:attempt.payload});
    expect(d.authorizeOnce).toHaveBeenCalledWith(expect.objectContaining({requestHash:hashPaidAttempt(attempt),inputUnits:5}));
    expect(d.dispatchOnce).toHaveBeenCalledTimes(1);
    expect(d.authorizeOnce.mock.invocationCallOrder[0]).toBeLessThan(d.dispatchOnce.mock.invocationCallOrder[0]);
  });
  it('never asks the ledger or provider during global HOLD or failed global read',async()=>{
    for(const hold of [true,null]){
      const d=deps();d.readEngineHold.mockResolvedValue(hold);
      expect((await run(attempt,d)).status).toBe('denied');expect(d.authorizeOnce).not.toHaveBeenCalled();expect(d.dispatchOnce).not.toHaveBeenCalled();
    }
    const d=deps();d.readEngineHold.mockRejectedValue(new Error('unavailable'));
    expect((await run(attempt,d)).status).toBe('denied');expect(d.dispatchOnce).not.toHaveBeenCalled();
  });
  it('does not dispatch after HOLD returns during reservation',async()=>{
    const d=deps();d.readEngineHold.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    expect(await run(attempt,d)).toMatchObject({status:'denied',reason:'engine_hold_after_reservation'});
    expect(d.authorizeOnce).toHaveBeenCalledTimes(1);expect(d.dispatchOnce).not.toHaveBeenCalled();
  });
  it('denies a duplicate or exhausted budget',async()=>{
    const d=deps();d.authorizeOnce.mockResolvedValue({allowed:false,reason:'already_authorized_no_replay'});
    expect((await run(attempt,d)).status).toBe('denied');expect(d.dispatchOnce).not.toHaveBeenCalled();
  });
  it('does not trust a mismatched or malformed grant',async()=>{
    for(const patch of [{request_hash:'wrong'},{model:'wrong'},{provider:'other'},{operation:'llm'},
      {currency:'USD'},{maximum_micros:0},{maximum_micros:NaN},{request_id:'other'}]){
      const d=deps();d.authorizeOnce.mockImplementation(async r=>({...grant(r),...patch}));
      expect((await run(attempt,d)).status).toBe('denied');expect(d.dispatchOnce).not.toHaveBeenCalled();
    }
  });
  it('fails closed on a lost grant response, no retry',async()=>{
    const d=deps();d.authorizeOnce.mockRejectedValue(new Error('response lost'));
    expect(await run(attempt,d)).toMatchObject({status:'unknown',reason:'grant_result_unknown_no_replay'});
    expect(d.authorizeOnce).toHaveBeenCalledTimes(1);expect(d.dispatchOnce).not.toHaveBeenCalled();
  });
  it('does not retry or fall back on ambiguous provider failure',async()=>{
    const d=deps();d.dispatchOnce.mockRejectedValue(new Error('timeout'));
    expect(await run(attempt,d)).toMatchObject({status:'unknown',reason:'provider_result_unknown_no_replay'});
    expect(d.dispatchOnce).toHaveBeenCalledTimes(1);expect(d.authorizeOnce).toHaveBeenCalledTimes(1);
  });
  it('rejects invalid bounds before any dependency runs',async()=>{
    for(const patch of [{inputUnits:0},{outputUnits:-1},{inputUnits:Infinity},{operation:'llm',outputUnits:0},{requestId:'bad'},{payload:''}]){
      const d=deps();
      expect((await run({...attempt,...patch} as PreparedPaidAttempt,d)).status).toBe('denied');
      expect(d.readEngineHold).not.toHaveBeenCalled();expect(d.dispatchOnce).not.toHaveBeenCalled();
    }
  });
  it('retains the exact prepared payload across asynchronous reservation',async()=>{
    const d=deps();const mutable={...attempt};
    d.authorizeOnce.mockImplementation(async r=>{mutable.payload='changed';return grant(r);});
    expect(await run(mutable,d)).toMatchObject({status:'completed',value:attempt.payload});
  });
});
