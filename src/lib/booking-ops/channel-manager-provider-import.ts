/**
 * ASI-owned offline interchange v1. This is NOT a provider's wire schema.
 * Raw exports require a reviewed mapping against the actual provider format.
 * This boundary never resolves secret references, calls an API, or writes OTA.
 */
import type {
  ChannelLiveExternalProperty, ChannelLiveExternalBooking, ChannelLiveCalendarDay,
  ChannelLiveInitialSnapshot, ChannelManagerLiveCoreAdapter, ChannelLiveProviderCursor,
  NormalizedExternalBookingStatus, ChannelLiveBookingChangeKind,
} from './channel-manager-live-core';
import type { ChannelManagerProvider, ManualChannelSnapshot } from './channel-manager-access-import';

export const CM02_SOURCES = ['avito','sutochno','yandex_travel','ostrovok','ozon_travel','bnovo','realtycalendar','travelline'] as const;
export type Cm02Source = typeof CM02_SOURCES[number];
export const CM02_FORMAT = 'asi-normalized-export-v1' as const;
export const CM02_SOURCE_CONTRACTS = Object.freeze({
  avito: { role:'ota', wireContract:'existing_offline_avito', rates:'existing_offline' },
  sutochno: { role:'ota', wireContract:'existing_offline_ical', rates:'normalized_export_only' },
  yandex_travel: { role:'ota', wireContract:'partner_spec_required', rates:'normalized_export_only' },
  ostrovok: { role:'ota', wireContract:'partner_spec_required', rates:'normalized_export_only' },
  ozon_travel: { role:'ota', wireContract:'partner_spec_required', rates:'normalized_export_only' },
  bnovo: { role:'transition', wireContract:'partner_spec_required', rates:'normalized_export_only' },
  realtycalendar: { role:'transition', wireContract:'partner_spec_required', rates:'normalized_export_only' },
  travelline: { role:'transition', wireContract:'partner_spec_required', rates:'normalized_export_only' },
} as const);

export type Cm02ConnectionConfig = Readonly<{
  source: Cm02Source;
  accountId: string;
  connectionId: string;
  providerAccountRef: string;
  // Trusted, reviewed mapping, not supplied by an external export.
  mappings: readonly Readonly<{externalObjectId: string; propertySetupId: string}>[];
  access: Readonly<{kind:'normalized_export'} | {kind:'official_read_only'; safeAccessRef:string}>;
}>;
export type Cm02Export = {
  format: typeof CM02_FORMAT;
  source: Cm02Source;
  providerAccountRef: string;
  objects: {externalObjectId:string; title?:string; city?:string; capacity?:number; status:'active'|'inactive'|'draft'|'blocked'}[];
  bookings: {externalBookingId:string; externalObjectId:string; checkInDate:string; checkOutDate:string; guestCount?:number; guestSafeName?:string; guestContactRef?:string; externalRevision?:number; contactRevision?:number; status:'new'|'confirmed'|'modified'|'cancelled'|'restored'}[];
  calendar: {externalObjectId:string; date:string; availabilityStatus:'available'|'blocked'|'booked'|'unknown'; minStay?:number}[];
  // Explicit RUB minor units, no guessed conversions or rates.
  pricing: {externalObjectId:string; date:string; priceMinor:number; currency:'RUB'; minStay?:number}[];
};
export type Cm02ImportInput = {config:Cm02ConnectionConfig; snapshot:unknown};

type Code = 'invalid_connection_config'|'account_scope_mismatch'|'invalid_normalized_export'|'official_api_not_admitted';
function reject(code:Code):never {
  // Fixed error text, no raw payload, credentials, IDs or provider response.
  throw Object.assign(new Error(code),{code,retryable:false});
}
function plain(v:unknown,keys:readonly string[],code:Code):Record<string,unknown> {
  if (!v || typeof v !== 'object' || Array.isArray(v) || ![Object.prototype,null].includes(Object.getPrototypeOf(v))) reject(code);
  const rec=v as Record<string,unknown>;
  if(Object.keys(rec).some(k=>!keys.includes(k))) reject(code);
  return rec;
}
function id(v:unknown,code:Code):string {
  if(typeof v!=='string'||!/^[A-Za-z0-9][A-Za-z0-9_.:@-]{0,119}$/.test(v) || /^(?:bearer|password|token|secret|api[_-]?key)[:=]/i.test(v)) reject(code);
  return v;
}
function rows(v:unknown,code:Code):unknown[] {
  if(!Array.isArray(v)||v.length>500) reject(code);
  return v;
}
function integer(v:unknown,min:number,max:number,code:Code):number {
  if(typeof v!=='number'||!Number.isSafeInteger(v)||v<min||v>max) reject(code);
  return v;
}
function optionalInt(v:unknown,min:number,max:number,code:Code):number|null {
  return v===undefined ? null : integer(v,min,max,code);
}
function choice<T extends string>(v:unknown,allowed:readonly T[],code:Code):T {
  if(typeof v!=='string'||!allowed.includes(v as T)) reject(code);
  return v as T;
}
function date(v:unknown,code:Code):string {
  if(typeof v!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(v)) reject(code);
  const ms=Date.parse(v+'T00:00:00Z');
  if(!Number.isFinite(ms)||new Date(ms).toISOString().slice(0,10)!==v) reject(code);
  return v;
}
function label(v:unknown,code:Code):string|null {
  if(v===undefined)return null;
  if(typeof v!=='string'||v.length>200||!v.trim()||/[\u0000-\u001f]|https?:\/\/|bearer\s|(?:token|secret|password|api[_-]?key|пароль)\s*[:=]/iu.test(v))reject(code);
  return v.trim();
}
function unique<T>(items:T[],key:(item:T)=>string,code:Code):T[] {
  if(new Set(items.map(key)).size!==items.length)reject(code);
  return items;
}

export function cm02StorageProvider(source:Cm02Source):ChannelManagerProvider {
  return source==='bnovo'||source==='realtycalendar'||source==='travelline'?source:'other';
}

export function validateCm02Config(value:unknown):Cm02ConnectionConfig {
  const c:Code='invalid_connection_config';
  const o=plain(value,['source','accountId','connectionId','providerAccountRef','mappings','access'],c);
  const source=choice(o.source,CM02_SOURCES,c);
  const access=plain(o.access,['kind','safeAccessRef'],c);
  const kind=choice(access.kind,['normalized_export','official_read_only'] as const,c);
  let safeAccess:Cm02ConnectionConfig['access'];
  if(kind==='official_read_only'){
    const ref=access.safeAccessRef;
    // ASI vault reference only. Actual provider key syntax is unknown until spec.
    if(typeof ref!=='string'||!/^vault:cm\/[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+){0,4}$/.test(ref)||ref.length>180)reject(c);
    safeAccess=Object.freeze({kind,safeAccessRef:ref});
  }else{
    if('safeAccessRef' in access)reject(c);
    safeAccess=Object.freeze({kind});
  }
  const mappings=unique(rows(o.mappings,c).map(v=>{
    const m=plain(v,['externalObjectId','propertySetupId'],c);
    return Object.freeze({externalObjectId:id(m.externalObjectId,c),propertySetupId:id(m.propertySetupId,c)});
  }),m=>m.externalObjectId,c);
  // One provider listing per ASI setup within this import contract.
  unique(mappings,m=>m.propertySetupId,c);
  if(!mappings.length)reject(c);
  return Object.freeze({source,accountId:id(o.accountId,c),connectionId:id(o.connectionId,c),
    providerAccountRef:id(o.providerAccountRef,c),mappings:Object.freeze(mappings),access:safeAccess});
}

/** Monotonic revision supplied by the source export, never by arrival time. */
export function readCm02SourceRevision(raw: unknown): number | null {
  const revision = (raw as { sourceRevision?: unknown } | null)?.sourceRevision;
  if (revision === undefined) return null;
  if (typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 1) {
    reject('invalid_normalized_export');
  }
  return revision;
}

export function normalizeCm02Export(config:Cm02ConnectionConfig,raw:unknown):ChannelLiveInitialSnapshot {
  const c:Code='invalid_normalized_export';
  const cfg=validateCm02Config(config);
  if(cfg.access.kind!=='normalized_export')reject('official_api_not_admitted');
  const o=plain(raw,['format','source','providerAccountRef','objects','bookings','calendar','pricing','sourceRevision'],c);
  if(o.format!==CM02_FORMAT)reject(c);
  readCm02SourceRevision(o);
  if(o.source!==cfg.source||o.providerAccountRef!==cfg.providerAccountRef)reject('account_scope_mismatch');
  const mapping=new Map(cfg.mappings.map(m=>[m.externalObjectId,m.propertySetupId]));
  // Source-qualified IDs prevent OTA "other" namespace collisions. Provider
  // account and connection remain independent guards; no identifier auto-match.
  const sourceId=(rawId:string)=>cfg.source+':'+rawId;
  const properties=unique(rows(o.objects,c).map(v=>{
    const r=plain(v,['externalObjectId','title','city','capacity','status'],c);
    const external=id(r.externalObjectId,c), setup=mapping.get(external);
    if(!setup)reject('account_scope_mismatch');
    return {externalObjectId:sourceId(external),propertySetupId:setup,
      title:label(r.title,c),city:label(r.city,c),capacity:optionalInt(r.capacity,1,1000,c),
      status:choice(r.status,['active','inactive','draft','blocked'] as const,c)};
  }),p=>p.externalObjectId,c);
  const known=new Set(properties.map(p=>p.externalObjectId));
  function objectRef(v:unknown):string {
    const k=sourceId(id(v,c));
    if(!known.has(k))reject(c);
    return k;
  }
  const bookings=unique(rows(o.bookings,c).map(v=>{
    const r=plain(v,['externalBookingId','externalObjectId','checkInDate','checkOutDate','guestCount','status','guestSafeName','guestContactRef','externalRevision','contactRevision'],c);
    const start=date(r.checkInDate,c),end=date(r.checkOutDate,c);
    if(start>=end)reject(c);
    const status=choice(r.status,['new','confirmed','modified','cancelled','restored'] as const,c);
    const externalRevision=r.externalRevision===undefined?undefined:integer(r.externalRevision,1,Number.MAX_SAFE_INTEGER,c);
    const contactRevision=r.contactRevision===undefined?undefined:integer(r.contactRevision,1,Number.MAX_SAFE_INTEGER,c);
    if((r.guestSafeName!==undefined||r.guestContactRef!==undefined)&&contactRevision===undefined)reject(c);
    const contactRef=r.guestContactRef===undefined?undefined:id(r.guestContactRef,c);
    if(contactRef!==undefined&&!/^contact:[A-Za-z0-9_-]{1,100}$/.test(contactRef))reject(c);
    const changeKind:ChannelLiveBookingChangeKind=status==='cancelled'?'cancelled':status==='restored'?'restored':status==='modified'?'updated':'created';
    return {externalBookingId:sourceId(id(r.externalBookingId,c)),externalObjectId:objectRef(r.externalObjectId),
      checkInDate:start,checkOutDate:end,guestCount:optionalInt(r.guestCount,1,1000,c),status,changeKind,
      ...(externalRevision!==undefined?{externalRevision}:{}),
      ...(contactRevision!==undefined?{contactRevision}:{}),
      ...(r.guestSafeName!==undefined?{guestSafeName:label(r.guestSafeName,c)}:{}),
      ...(contactRef!==undefined?{guestContactRef:contactRef}:{})};
  }),b=>b.externalBookingId,c);
  const calendar=unique(rows(o.calendar,c).map(v=>{
    const r=plain(v,['externalObjectId','date','availabilityStatus','minStay'],c);
    return {externalObjectId:objectRef(r.externalObjectId),date:date(r.date,c),minStay:optionalInt(r.minStay,1,366,c),
      availabilityStatus:choice(r.availabilityStatus,['available','blocked','booked','unknown'] as const,c)};
  }),x=>x.externalObjectId+'|'+x.date,c);
  const pricing=unique(rows(o.pricing,c).map(v=>{
    const r=plain(v,['externalObjectId','date','priceMinor','currency','minStay'],c);
    return {externalObjectId:objectRef(r.externalObjectId),date:date(r.date,c),minStay:optionalInt(r.minStay,1,366,c),
      priceAmount:integer(r.priceMinor,0,100000000000,c)/100,currency:choice(r.currency,['RUB'] as const,c)};
  }),x=>x.externalObjectId+'|'+x.date,c);
  const result={properties,bookings,calendar,pricing,cursors:[]};
  if(Buffer.byteLength(JSON.stringify(result),'utf8')>1_000_000)reject(c);
  return result;
}

/** Adapt the already-normalized snapshot to the existing common persistence path. */
export function cm02ManualRows(s:ChannelLiveInitialSnapshot):ManualChannelSnapshot {
  return {
    objects:s.properties.map(x=>({external_object_id:x.externalObjectId,property_setup_id:x.propertySetupId,title:x.title,city:x.city,capacity:x.capacity,status:x.status})),
    bookings:s.bookings.map(x=>({external_booking_id:x.externalBookingId,external_object_id:x.externalObjectId,checkin_date:x.checkInDate,checkout_date:x.checkOutDate,guest_count:x.guestCount,status:x.status==='restored'?'confirmed':x.status,source_status:x.status,...(x.externalRevision!==undefined?{external_revision:x.externalRevision}:{}),...(x.contactRevision!==undefined?{contact_revision:x.contactRevision}:{}),...(x.guestSafeName!==undefined?{guest_safe_name:x.guestSafeName}:{}),...(x.guestContactRef!==undefined?{guest_contact_ref:x.guestContactRef}:{})})),
    calendar:s.calendar.map(x=>({external_object_id:x.externalObjectId,date:x.date,availability_status:x.availabilityStatus,min_stay:x.minStay})),
    pricing:s.pricing.map(x=>({external_object_id:x.externalObjectId,date:x.date,price_amount:x.priceAmount,currency:x.currency,min_stay:x.minStay})),
  };
}

export class Cm02NormalizedExportAdapter implements ChannelManagerLiveCoreAdapter {
  readonly provider:ChannelManagerProvider;
  readonly candidateId:Cm02Source;
  readonly connected=false as const;
  readonly supportsRealApi=false as const;
  readonly networkCalls=0;
  readonly capabilities=Object.freeze({listExternalProperties:true,initialBookingSnapshot:true,calendarSnapshot:true,incrementalCursor:false,webhooks:false,writePrices:false,writeAvailability:false});
  private readonly data:ChannelLiveInitialSnapshot;
  constructor(input:Cm02ImportInput){
    const c=validateCm02Config(input.config);
    this.provider=cm02StorageProvider(c.source);
    this.candidateId=c.source;
    this.data=normalizeCm02Export(c,input.snapshot);
  }
  getIdentity(){return {provider:this.provider,label:this.candidateId+' (ASI normalized export; offline)',supportsRealApi:false};}
  normalizeBookingStatus(raw:unknown):NormalizedExternalBookingStatus {
    return typeof raw==='string'&&['new','confirmed','modified','cancelled','restored'].includes(raw)?raw as NormalizedExternalBookingStatus:'unknown';
  }
  classifyBookingChange(previous:string|null|undefined,next:NormalizedExternalBookingStatus):ChannelLiveBookingChangeKind{
    if(previous===next)return 'unchanged';
    if(next==='cancelled')return 'cancelled';
    if(next==='restored'||previous==='cancelled'&&next==='confirmed')return 'restored';
    return !previous&&next!=='modified'?'created':'updated';
  }
  getProviderCursorPlaceholder():ChannelLiveProviderCursor[]{return [];}
  async listExternalProperties():Promise<ChannelLiveExternalProperty[]>{return structuredClone(this.data.properties);}
  async fetchInitialBookingSnapshot():Promise<ChannelLiveExternalBooking[]>{return structuredClone(this.data.bookings);}
  async fetchCalendarSnapshot():Promise<ChannelLiveCalendarDay[]>{return structuredClone(this.data.calendar);}
  async fetchPricingSnapshot():Promise<ChannelLiveCalendarDay[]>{return structuredClone(this.data.pricing);}
  async loadInitialSnapshot(){return structuredClone(this.data);}
  readBookings(){return this.fetchInitialBookingSnapshot();}
  readCalendar(){return this.fetchCalendarSnapshot();}
  readRates(){return this.fetchPricingSnapshot();}
  async writePrices():Promise<never>{throw Object.assign(new Error('writes_disabled'),{code:'writes_disabled',retryable:false});}
  async writeAvailability():Promise<never>{return this.writePrices();}
}
