import {describe,it,expect} from 'vitest';
import {resolveOperationalPaymentPgUrl} from '../db';
const dedicated='postgresql://service_role@fixture.invalid:5432/payments';
const fallback='postgresql://service_role@fixture.invalid:5432/staging';
describe('Operational payment connection selection',()=>{
 it('requires a dedicated URL in production and gives it precedence',()=>{
  expect(resolveOperationalPaymentPgUrl({NODE_ENV:'production',ASI_OPERATIONAL_PAYMENT_PG_URL:dedicated,DATABASE_URL:fallback})).toBe(dedicated);
  expect(()=>resolveOperationalPaymentPgUrl({NODE_ENV:'production',DATABASE_URL:fallback})).toThrow('payment_dispatch_database_unavailable');
 });
 it('accepts a fallback only for explicitly declared dev or staging',()=>{
  expect(resolveOperationalPaymentPgUrl({NODE_ENV:'development',DATABASE_URL:fallback})).toBe(fallback);
  expect(resolveOperationalPaymentPgUrl({NODE_ENV:'production',ASI_DEPLOY_ENV:'staging',DATABASE_URL:fallback})).toBe(fallback);
  expect(()=>resolveOperationalPaymentPgUrl({DATABASE_URL:fallback})).toThrow('payment_dispatch_database_unavailable');
  expect(()=>resolveOperationalPaymentPgUrl({NODE_ENV:'development',VERCEL_ENV:'production',DATABASE_URL:fallback})).toThrow('payment_dispatch_database_unavailable');
  expect(()=>resolveOperationalPaymentPgUrl({NODE_ENV:'development',ASI_DEPLOY_ENV:'production',DATABASE_URL:fallback})).toThrow('payment_dispatch_database_unavailable');
 });
 it('does not silently replace an invalid dedicated URL with fallback',()=>{
  expect(()=>resolveOperationalPaymentPgUrl({NODE_ENV:'development',ASI_OPERATIONAL_PAYMENT_PG_URL:'https://fixture.invalid',DATABASE_URL:fallback})).toThrow('payment_dispatch_database_invalid');
 });
});
