import {describe,it,expect} from 'vitest';
import {resolveChannelImportPgUrl} from '../channel-import-transaction-runtime';
const dedicated='postgresql://service_role@fixture.invalid:5432/imports';
const fallback='postgresql://service_role@fixture.invalid:5432/staging';
describe('Sutochno transaction connection selection',()=>{
 it('requires explicit dedicated connection in production',()=>{
  expect(resolveChannelImportPgUrl({NODE_ENV:'production',ASI_CHANNEL_IMPORT_PG_URL:dedicated,DATABASE_URL:fallback})).toBe(dedicated);
  expect(()=>resolveChannelImportPgUrl({NODE_ENV:'production',DATABASE_URL:fallback})).toThrow('channel_import_database_unavailable');
  expect(()=>resolveChannelImportPgUrl({ASI_DEPLOY_ENV:'production',NODE_ENV:'development',DATABASE_URL:fallback})).toThrow('channel_import_database_unavailable');
 });
 it('permits explicit dev/staging fallback but not implicit runtime fallback',()=>{
  expect(resolveChannelImportPgUrl({NODE_ENV:'development',DATABASE_URL:fallback})).toBe(fallback);
  expect(resolveChannelImportPgUrl({NODE_ENV:'production',ASI_DEPLOY_ENV:'staging',DATABASE_URL:fallback})).toBe(fallback);
  expect(()=>resolveChannelImportPgUrl({DATABASE_URL:fallback})).toThrow('channel_import_database_unavailable');
  expect(()=>resolveChannelImportPgUrl({NODE_ENV:'development',ASI_CHANNEL_IMPORT_PG_URL:'https://fixture.invalid',DATABASE_URL:fallback})).toThrow('channel_import_database_invalid');
 });
});
