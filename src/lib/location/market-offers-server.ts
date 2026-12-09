import 'server-only';
import {open} from 'node:fs/promises';
import {isAbsolute} from 'node:path';
import {SUTOCHNO_FEED_URL,validateOfferSnapshot,summarizeLocalOffers,type OfferSnapshot,type MarketQuery} from './market-offers';
const LIMIT=64*1024*1024;
let cache:{path:string;inode:number;mtime:number;size:number;value:OfferSnapshot}|null=null;
let loading:Promise<OfferSnapshot|null>|null=null;
async function readSnapshot(path:string){
  const file=await open(path,'r');
  try{
    const stat=await file.stat();
    if(!stat.isFile()||stat.size<1||stat.size>LIMIT)return null;
    if(cache&&cache.path===path&&cache.inode===stat.ino&&cache.mtime===stat.mtimeMs&&cache.size===stat.size)return cache.value;
    const bytes=Buffer.alloc(stat.size);let offset=0;
    while(offset<bytes.length){const result=await file.read(bytes,offset,bytes.length-offset,offset);if(!result.bytesRead)return null;offset+=result.bytesRead;}
    const end=await file.stat();
    if(end.size!==stat.size||end.mtimeMs!==stat.mtimeMs||end.ino!==stat.ino)return null;
    const value=validateOfferSnapshot(JSON.parse(bytes.toString('utf8')));
    if(value)cache={path,inode:stat.ino,mtime:stat.mtimeMs,size:stat.size,value};
    return value;
  }finally{await file.close();}
}
async function sourceApproved(){
  // Administrative configuration, not caller-provided authorization.
  // Read every time so expiration/revocation also blocks cached offers.
  const path=process.env.ASI_LOCATION_SUTOCHNO_APPROVAL_FILE;
  if(!path||!isAbsolute(path))return false;
  try{
    const file=await open(path,'r');
    try{
      const info=await file.stat();
      if(!info.isFile()||info.size<1||info.size>65536||(info.mode&0o022)!==0)return false;
      const bytes=await file.readFile();
      if(bytes.length!==info.size||bytes.length>65536)return false;
      const a=JSON.parse(bytes.toString('utf8')),now=Date.now();
      return a.schema==='asi-market-source-approval-v1'&&a.status==='approved'&&
        a.sourceUrl===SUTOCHNO_FEED_URL&&a.scope==='daily_fetch_and_aggregate_commercial_analytics'&&
        typeof a.providerPermissionRef==='string'&&a.providerPermissionRef.trim().length>0&&
        Date.parse(a.approvedAt)<=now&&now<Date.parse(a.expiresAt);
    }finally{await file.close();}
  }catch{return false;}
}
export async function getLocalMarketOffers(q:MarketQuery){
  const path=process.env.ASI_LOCATION_SUTOCHNO_SNAPSHOT_FILE;
  if(!path||!isAbsolute(path)||!await sourceApproved())return null;
  try{
    if(!loading)loading=readSnapshot(path);
    const current=loading;
    let snapshot:OfferSnapshot|null;
    try{snapshot=await current;}finally{if(loading===current)loading=null;}
    return snapshot&&await sourceApproved()?summarizeLocalOffers(snapshot,q):null;
  }catch{return null;}
}
