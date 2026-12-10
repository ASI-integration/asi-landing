import type { PoolClient } from 'pg';
import { currentChannelImportWriteFence } from './channel-manager-write-fence';
import { currentImportTransaction, runInImportTransaction, type ImportTransactionContext } from './channel-import-transaction-context';

// Explicit domain allowlists; this is not a public SQL endpoint or a generic
// PostgREST emulator. Unsupported operations abort the enclosing transaction.
const TABLES = new Set(`object_knowledge_entries properties accounts account_members property_access_grants tg_property_knowledge tg_guest_reservations booking_property_setup_profiles booking_owner_setup_profiles booking_channel_manager_connections booking_channel_import_runs booking_channel_imported_objects booking_channel_imported_bookings booking_channel_calendar_snapshots booking_availability_blocks booking_availability_holds booking_overbooking_conflict_checks booking_ops_records booking_ops_tasks booking_ops_events booking_ops_guest_intake_sessions booking_ops_guest_intake_events booking_ops_guest_intake_submissions booking_ops_telegram_drafts booking_ops_communication_intents booking_ops_communication_policies booking_ops_communication_auto_send_attempts booking_ops_communication_deliveries booking_guest_documents booking_contracts booking_deposits booking_mvd_reports booking_guest_legal_readiness booking_legal_execution_events booking_cleaning_tasks booking_linen_tasks booking_supplies_tasks booking_maintenance_tickets booking_physical_readiness booking_physical_coordination_drafts booking_lifecycle_gates booking_lifecycle_exceptions booking_checkin_execution booking_instay_checkout booking_guest_stay_issues booking_ops_checkin_release_drafts booking_ops_lifecycle_runs booking_ops_lifecycle_states booking_ops_lifecycle_events booking_ops_lifecycle_drafts booking_ops_sla_items booking_ops_domain_events booking_ops_autopilot_states booking_ops_worker_tasks booking_ops_lifecycle_decisions booking_inbound_intake_events booking_ops_inbound_intake_events reservation_source_links reservation_ledger_audit`.split(' '));
const READ_ONLY = new Set(`object_knowledge_entries booking_ops_communication_auto_send_attempts booking_ops_communication_policies properties accounts account_members property_access_grants tg_property_knowledge booking_property_setup_profiles booking_owner_setup_profiles booking_channel_manager_connections booking_channel_import_runs booking_channel_imported_objects booking_channel_imported_bookings booking_channel_calendar_snapshots`.split(' '));
// These are the only mutable domain relations. Check both the old target
// and returned row against the canonical booking/property before commit.
const ACCOUNT_SCOPED=new Set(['booking_ops_records','booking_inbound_intake_events','booking_availability_holds']);
const RECORD_SCOPED:Readonly<Record<string,string>>=Object.freeze(Object.fromEntries([
 ...`booking_ops_tasks booking_ops_events booking_ops_guest_intake_sessions booking_ops_guest_intake_submissions booking_ops_telegram_drafts booking_ops_communication_intents reservation_source_links reservation_ledger_audit`.split(' ').map(t=>[t,'booking_ops_record_id']),
 ...`booking_guest_documents booking_contracts booking_deposits booking_mvd_reports booking_guest_legal_readiness booking_legal_execution_events booking_cleaning_tasks booking_linen_tasks booking_supplies_tasks booking_maintenance_tickets booking_physical_readiness booking_physical_coordination_drafts booking_lifecycle_gates booking_lifecycle_exceptions booking_checkin_execution booking_instay_checkout booking_guest_stay_issues booking_ops_guest_intake_events booking_ops_checkin_release_drafts booking_ops_lifecycle_runs booking_ops_lifecycle_states booking_ops_lifecycle_events booking_ops_lifecycle_drafts booking_ops_sla_items booking_ops_domain_events booking_ops_autopilot_states booking_ops_worker_tasks booking_ops_lifecycle_decisions`.split(' ').map(t=>[t,'booking_id'])
]));
const RPC = new Set(`booking_cm_fill_avito_initial_nights_v1 booking_cm_begin_manual_booking_v1 booking_cm_end_manual_booking_v1 booking_cm_assert_record_lease_v1 booking_cm_assert_import_match_v1 booking_cm_project_import_revisions_v1 booking_cm_write_record_fenced_v1 booking_cm_mutate_import_entities_v1 booking_cm_create_hold_fenced_v1 booking_cm_release_holds_fenced_v1 booking_cm_persist_availability_check_fenced_v1 booking_cm_replace_sutochno_import_atomic_v1 booking_cm_replace_calendar_atomic_v1 booking_cm_publish_offline_fence_v1 booking_cm_renew_live_lease_v1 channel_manager_update_import_run_scoped_v1 channel_manager_update_live_connection_scoped_v1 channel_manager_commit_incremental_sync_scoped_v1 channel_manager_acquire_live_sync_guard_scoped_v1 channel_manager_set_live_sync_lease_scoped_v1 channel_manager_live_core_schema_state channel_manager_live_scope_guard_state_v1 channel_manager_complete_incremental_replay_scoped_v1 acquire_booking_ops_alert_run_lock release_booking_ops_alert_run_lock g0_begin_automation g0_end_automation`.split(' '));
const ident = (v: string) => { if (!/^[a-z_][a-z0-9_]*$/.test(v)) throw Error('import_tx_identifier_denied'); return '"' + v + '"'; };
const projection = (v: string) => v === '*' ? '*' : v.split(',').map(x => ident(x.trim())).join(',');
type Row = Record<string, unknown>;
type Result = { data: any; error: null|{code:string;message:string}; count: number | null };
// The domain explicitly treats these exact durable dedupe keys as no-ops.
const DEDUPE:Readonly<Record<string,string>>=Object.freeze({booking_ops_events:"(booking_ops_record_id,dedupe_key) WHERE dedupe_key IS NOT NULL",booking_ops_lifecycle_events:"(booking_id,dedupe_key) WHERE dedupe_key IS NOT NULL",booking_ops_lifecycle_drafts:"(booking_id,dedupe_key)"});
type State = { active: boolean; failed: unknown; pending: number; tail: Promise<unknown> };
async function executeQuery(client:PoolClient,state:State,sql:string,params:unknown[]=[]){
 const run=state.tail.then(()=>{if(!state.active||state.failed)throw state.failed??Error('import_tx_closed_or_failed');return client.query(sql,params);});state.tail=run.catch(()=>undefined);return run;
}
async function assertDomainLease(client:PoolClient,state:State){
 const f=currentChannelImportWriteFence();if(!f)throw Error('import_tx_domain_lease_required');
 await executeQuery(client,state,'SELECT public.booking_cm_assert_record_lease_v1($1::jsonb,$2::uuid)',[JSON.stringify(f.scope),f.runId]);
 await executeQuery(client,state,"SELECT set_config('app.lease_token',$1,true),set_config('app.lease_owner',$1,true),set_config('app.lease_connection',$2,true),set_config('app.lease_kind','live',true)",[f.runId,f.scope.connectionId]);
 return f;
}
const scalar = (v: unknown) => { if (v === null || typeof v === 'string' || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v))) return v; throw Error('import_tx_invalid_filter'); };
class DomainQuery implements PromiseLike<Result> {
 private action: 'select'|'insert'|'upsert'|'update'|'delete' = 'select';
 private columns = '*'; private returning = false; private countExact = false; private head = false;
 private predicates: string[] = []; private params: unknown[] = []; private orders: string[] = [];
 private maxRows?: number; private cardinality: 'many'|'one'|'maybe' = 'many'; private payload: Row[] = [];
 private conflict?: string; private ignore = false; private started?: Promise<Result>;
 constructor(private readonly table: string, private readonly client: PoolClient, private readonly state: State) {}
 private assert() { if (!this.state.active || this.state.failed) throw Error('import_tx_closed_or_failed'); if (this.started) throw Error('import_tx_query_already_started'); }
 private bind(v: unknown) { this.params.push(v); return '$' + this.params.length; }
 private predicate(col: string, op: string, value: unknown): string {
  const c = ident(col); const ops: Record<string,string> = {eq:'=',neq:'<>',gt:'>',gte:'>=',lt:'<',lte:'<=',like:'LIKE',ilike:'ILIKE'};
  if (op === 'is') { if (value === null || value === 'null') return c + ' IS NULL'; if (value === true || value === 'true') return c + ' IS TRUE'; if (value === false || value === 'false') return c + ' IS FALSE'; throw Error('import_tx_invalid_is'); }
  if (!Object.prototype.hasOwnProperty.call(ops,op)) throw Error('import_tx_filter_denied'); return c + ' ' + ops[op] + ' ' + this.bind(scalar(value));
 }
 private add(col:string,op:string,v:unknown){this.assert();this.predicates.push(this.predicate(col,op,v));return this;}
 eq(c:string,v:unknown){return this.add(c,'eq',v);} neq(c:string,v:unknown){return this.add(c,'neq',v);} gt(c:string,v:unknown){return this.add(c,'gt',v);} gte(c:string,v:unknown){return this.add(c,'gte',v);} lt(c:string,v:unknown){return this.add(c,'lt',v);} lte(c:string,v:unknown){return this.add(c,'lte',v);} like(c:string,v:unknown){return this.add(c,'like',v);} ilike(c:string,v:unknown){return this.add(c,'ilike',v);} is(c:string,v:unknown){return this.add(c,'is',v);}
 in(c:string,v:unknown[]){this.assert();if(!Array.isArray(v)||v.length>1000)throw Error('import_tx_filter_denied');this.predicates.push(v.length?ident(c)+' IN ('+v.map(x=>this.bind(scalar(x))).join(',')+')':'FALSE');return this;}
 not(c:string,op:string,v:unknown){this.assert();this.predicates.push('NOT ('+this.predicate(c,op,v)+')');return this;}
 or(expression:string){this.assert();if(typeof expression!=='string'||expression.length>4000)throw Error('import_tx_filter_denied');const terms=expression.split(',').map(x=>{const m=/^([a-z_][a-z0-9_]*)\.(eq|neq|gt|gte|lt|lte|is|like|ilike)\.(.+)$/.exec(x);if(!m||/[()"\\]/.test(m[3]))throw Error('import_tx_filter_denied');return this.predicate(m[1],m[2],m[3]);});this.predicates.push('('+terms.join(' OR ')+')');return this;}
 select(cols='*',options?:{count?:string;head?:boolean}){this.assert();this.columns=projection(cols);this.returning=true;if(options?.count&&options.count!=='exact')throw Error('import_tx_count_denied');this.countExact=options?.count==='exact';this.head=options?.head===true;return this;}
 order(c:string,options?:{ascending?:boolean;nullsFirst?:boolean}){this.assert();this.orders.push(ident(c)+(options?.ascending===false?' DESC':' ASC')+(options?.nullsFirst===true?' NULLS FIRST':options?.nullsFirst===false?' NULLS LAST':''));return this;}
 limit(n:number){this.assert();if(!Number.isSafeInteger(n)||n<0||n>5000)throw Error('import_tx_limit_denied');this.maxRows=n;return this;}
 single(){this.assert();this.cardinality='one';return this;} maybeSingle(){this.assert();this.cardinality='maybe';return this;}
 private mutation(action:typeof this.action,rows?:Row|Row[]){this.assert();if(READ_ONLY.has(this.table)||!ACCOUNT_SCOPED.has(this.table)&&!Object.prototype.hasOwnProperty.call(RECORD_SCOPED,this.table)||this.table==='booking_ops_records'&&action!=='update')throw Error('import_tx_direct_write_denied');this.action=action;if(rows!==undefined){this.payload=JSON.parse(JSON.stringify(Array.isArray(rows)?rows:[rows]));if(!this.payload.length||this.payload.length>500||this.payload.some(r=>!r||typeof r!=='object'||Array.isArray(r)||!Object.keys(r).length))throw Error('import_tx_invalid_payload');}return this;}
 insert(rows:Row|Row[]){return this.mutation('insert',rows);} update(row:Row){return this.mutation('update',row);} delete(){return this.mutation('delete');}
 upsert(rows:Row|Row[],options?:{onConflict?:string;ignoreDuplicates?:boolean}){this.mutation('upsert',rows);if(!options?.onConflict)throw Error('import_tx_conflict_target_required');this.conflict=projection(options.onConflict);if(this.conflict==='*')throw Error('import_tx_conflict_target_required');this.ignore=options.ignoreDuplicates===true;return this;}
 private async execute():Promise<Result>{
  if(!this.state.active||this.state.failed)throw Error('import_tx_closed_or_failed');this.state.pending++;
  try {
   const t='public.'+ident(this.table);let where=this.predicates.length?' WHERE '+this.predicates.join(' AND '):'';
   let scope:ReturnType<typeof currentChannelImportWriteFence>=undefined;
   const order=this.orders.length?' ORDER BY '+this.orders.join(','):'', limit=this.maxRows===undefined?'':' LIMIT '+this.maxRows;
   let sql:string;let dedupeInsert=false;
   if(this.action==='select'){
    if(this.head){if(!this.countExact)throw Error('import_tx_head_denied');const r=await executeQuery(this.client,this.state,'SELECT count(*)::int AS n FROM '+t+where,this.params);return {data:null,error:null,count:r.rows[0].n};}
    sql='SELECT '+this.columns+' FROM '+t+where+order+limit;
   }else{
    scope=await assertDomainLease(this.client,this.state);
    if(this.action==='update'||this.action==='delete'){
     if(!where)throw Error('import_tx_unfiltered_write');
     const account=this.bind(scope.scope.accountId),property=this.bind(scope.scope.propertyId);
     if(ACCOUNT_SCOPED.has(this.table))where+=' AND '+ident(this.table)+'.account_id::text='+account+' AND '+ident(this.table)+'.property_id::text='+property;
     else where+=' AND EXISTS (SELECT 1 FROM public.booking_ops_records sr WHERE sr.id::text='+ident(this.table)+'.'+ident(RECORD_SCOPED[this.table])+'::text AND sr.account_id::text='+account+' AND sr.property_id::text='+property+')';
    }
    if(this.orders.length||this.maxRows!==undefined||this.head||this.countExact)throw Error('import_tx_mutation_modifier_denied');
    let write:string;
    if(this.action==='delete'){if(!where)throw Error('import_tx_unfiltered_write');write='DELETE FROM '+t+where;}
    else {
     const keys=Object.keys(this.payload[0]).sort();const cols=keys.map(ident).join(',');
     if(this.payload.some(r=>Object.keys(r).sort().join(',')!==keys.join(',')||Object.values(r).some(v=>v===undefined)))throw Error('import_tx_mixed_payload');
     if(this.action==='update'){if(!where||this.payload.length!==1)throw Error('import_tx_unfiltered_write');const v=this.bind(JSON.stringify(this.payload[0]));write='UPDATE '+t+' SET ('+cols+')=(SELECT '+cols+' FROM jsonb_populate_record(NULL::'+t+','+v+'::jsonb))'+where;}
     else {if(where)throw Error('import_tx_insert_filter_denied');const v=this.bind(JSON.stringify(this.payload));write='INSERT INTO '+t+' ('+cols+') SELECT '+cols+' FROM jsonb_populate_recordset(NULL::'+t+','+v+'::jsonb)';if(this.action==='upsert')write+=' ON CONFLICT ('+this.conflict+') '+(this.ignore?'DO NOTHING':'DO UPDATE SET '+keys.map(k=>ident(k)+'=EXCLUDED.'+ident(k)).join(','));else if(this.payload.length===1&&Object.prototype.hasOwnProperty.call(DEDUPE,this.table)&&this.payload[0].dedupe_key){write+=' ON CONFLICT '+DEDUPE[this.table]+' DO NOTHING';dedupeInsert=true;}}
    }
    sql='WITH changed AS ('+write+' RETURNING *) SELECT to_jsonb(projected) AS row,to_jsonb(changed) AS raw FROM changed CROSS JOIN LATERAL (SELECT '+this.columns.replace(/^\*$/,'changed.*')+') projected';
   }
   const result=await executeQuery(this.client,this.state,this.action==='select'?'SELECT to_jsonb(q) AS row FROM ('+sql+') q':sql,this.params);
   if(scope&&result.rows.length){
    const raw=result.rows.map(r=>r.raw as Row);
    if(ACCOUNT_SCOPED.has(this.table)){if(raw.some(r=>String(r.account_id)!==scope!.scope.accountId||String(r.property_id)!==scope!.scope.propertyId))throw Error('import_tx_mutation_scope_mismatch');}
    else{
     const ids=[...new Set(raw.map(r=>r[RECORD_SCOPED[this.table]]))];
     if(ids.some(id=>typeof id!=='string'||!id))throw Error('import_tx_mutation_scope_mismatch');
     const validated=await executeQuery(this.client,this.state,'SELECT count(*)::int AS n FROM public.booking_ops_records WHERE id::text=ANY($1::text[]) AND account_id::text=$2 AND property_id::text=$3',[ids,scope.scope.accountId,scope.scope.propertyId]);
     if(validated.rows[0].n!==ids.length)throw Error('import_tx_mutation_scope_mismatch');
    }
    await assertDomainLease(this.client,this.state);
   }
   const rows=result.rows.map(r=>r.row);if(dedupeInsert&&rows.length===0)return {data:null,error:{code:'23505',message:'deduplicated_known_event'},count:null};if(this.cardinality==='one'&&rows.length!==1||this.cardinality==='maybe'&&rows.length>1)throw Error('import_tx_cardinality');
   return {data:this.action!=='select'&&!this.returning?null:this.cardinality==='many'?rows:rows[0]??null,error:null,count:this.countExact?rows.length:null};
  }catch(error){this.state.failed??=Object.assign(new Error('import_tx_'+this.table+'_'+this.action+': '+(error instanceof Error?error.message:'query_failed')),{cause:error});throw this.state.failed;}finally{this.state.pending--;}
 }
 then<A=Result,B=never>(ok?:((value:Result)=>A|PromiseLike<A>)|null,bad?:((reason:unknown)=>B|PromiseLike<B>)|null):Promise<A|B>{if(!this.started)this.started=this.execute();return this.started.then(ok,bad);}
}

/** Caller owns the PoolClient; no commit/rollback or connection switching inside domain code. */
export async function withBookingImportTransaction<T>(client:PoolClient,work:(tx:PoolClient)=>Promise<T>):Promise<T>{
 if(currentImportTransaction())throw Error('import_tx_nested_denied');
 const state:State={active:false,failed:null,pending:0,tail:Promise.resolve()};
 const fail=(error:unknown):never=>{state.failed??=error;throw state.failed;};
 const assertActive=()=>{if(!state.active||state.failed)fail(Error('import_tx_closed_or_failed'));};
 const context:ImportTransactionContext={assertActive,fail,database:{
  from(table){assertActive();if(!TABLES.has(table))return fail(Error('import_tx_table_denied:'+String(table).slice(0,100)));const q=new DomainQuery(table,client,state);const methods=new Set('select eq neq gt gte lt lte like ilike is in not or order limit single maybeSingle insert update upsert delete then'.split(' '));const proxy=new Proxy(q,{get(target,key){if(typeof key!=='string'||!methods.has(key))return fail(Error('import_tx_operation_denied'));const method=Reflect.get(target,key);return (...args:unknown[])=>{try{const result=method.apply(target,args);return result===target?proxy:result;}catch(e){return fail(e);}};}});return proxy;},
  async rpc(name,args={}){assertActive();if(!RPC.has(name))return fail(Error('import_tx_rpc_denied'));state.pending++;try{if(name==='g0_begin_automation'||name==='g0_end_automation')await assertDomainLease(client,state);const entries=Object.entries(args);const values=entries.map(([,v])=>v!==null&&typeof v==='object'?JSON.stringify(v):scalar(v));const named=entries.map(([key],i)=>ident(key)+'=> $'+(i+1)).join(',');const result=await executeQuery(client,state,'SELECT to_jsonb(public.'+ident(name)+'('+named+')) AS data',values);return {data:result.rows[0]?.data??null,error:null};}catch(e){return fail(Object.assign(new Error('import_tx_rpc_'+name+': '+(e instanceof Error?e.message:'rpc_failed')),{cause:e}));}finally{state.pending--;}}
 }};
 await client.query('BEGIN');state.active=true;
 try {
  await client.query("SET LOCAL lock_timeout='5s'; SET LOCAL statement_timeout='60s'; SET LOCAL idle_in_transaction_session_timeout='60s'; SET LOCAL search_path=pg_catalog,public");
  const role=await client.query('SELECT current_user::text AS role');if(role.rows[0]?.role!=='service_role')throw Error('import_tx_role_denied');
  const result=await runInImportTransaction(context,()=>work(client));
  if(state.failed)throw state.failed;if(state.pending)throw Error('import_tx_incomplete');
  if(result&&typeof result==='object'&&('ok' in result&&result.ok===false||'status' in result&&result.status==='failed'||'intakeStatus' in result&&result.intakeStatus==='failed'))throw Error('import_tx_domain_failed');
  state.active=false;const committed=await client.query('COMMIT');if(committed.command!=='COMMIT')throw Error('import_tx_commit_uncertain');return result;
 }catch(error){state.active=false;await state.tail;try{await client.query('ROLLBACK');}catch{/* caller must discard this connection */}throw state.failed??error;}
}
