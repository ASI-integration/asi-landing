import {describe,it,expect} from 'vitest';
import {mergeAnnualDraft} from '../LocationAnnualIncome';
describe('annual assumption overrides',()=>{
 const empty={adr:'',occ:'',specialAdr:'',specialOcc:''};
 const base={adr:'3000',occ:'60',specialAdr:'4500',specialOcc:'90'};
 it('inherits unedited fields from the latest base after an early monthly edit',()=>{
  const override={adr:'7000'};
  expect(mergeAnnualDraft(empty,override)).toEqual({...empty,adr:'7000'});
  expect(mergeAnnualDraft(base,override)).toEqual({...base,adr:'7000'});
  expect(mergeAnnualDraft({...base,occ:'80'},override)).toEqual({...base,adr:'7000',occ:'80'});
 });
 it('preserves explicit zero and empty values, and restores base when reset',()=>{
  expect(mergeAnnualDraft(base,{occ:'0',specialAdr:''})).toEqual({...base,occ:'0',specialAdr:''});
  expect(mergeAnnualDraft(base)).toEqual(base);
 });
});
