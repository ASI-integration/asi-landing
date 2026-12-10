import {NextResponse} from 'next/server';
import {getLocalMarketOffers} from '@/lib/location/market-offers-server';
import {validateMarketQuery,type MarketQuery} from '@/lib/location/market-offers';
export const runtime='nodejs';
export const dynamic='force-dynamic';
export async function GET(request:Request){
  const p=new URL(request.url).searchParams;
  if(!p.has('lat')||!p.has('lon')||!p.get('lat')?.trim()||!p.get('lon')?.trim())return NextResponse.json({status:'invalid_query'},{status:400});
  const q={lat:Number(p.get('lat')),lon:Number(p.get('lon')),radiusKm:Number(p.get('radius')),category:p.get('category'),rooms:p.has('rooms')&&p.get('rooms')!==''?Number(p.get('rooms')):null} as MarketQuery;
  if(!validateMarketQuery(q))return NextResponse.json({status:'invalid_query'},{status:400});
  const result=await getLocalMarketOffers(q);
  return NextResponse.json(result??{status:'unavailable'},{headers:{'Cache-Control':'no-store'}});
}
