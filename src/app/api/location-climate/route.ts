import {NextResponse} from 'next/server';
import {loadClimate} from '@/lib/location/data-sources/climate-context-server';
import {climatePoint} from '@/lib/location/data-sources/climate-context';
export const runtime='nodejs';
export const dynamic='force-dynamic';
export async function GET(req:Request){
 const p=new URL(req.url).searchParams;
 if(!p.get('lat')?.trim()||!p.get('lon')?.trim())return NextResponse.json({status:'invalid_query'},{status:400});
 const lat=Number(p.get('lat')),lon=Number(p.get('lon'));
 if(!climatePoint(lat,lon))return NextResponse.json({status:'invalid_query'},{status:400});
 const climate=await loadClimate(lat,lon);
 return NextResponse.json(climate?{status:'available',climate}:{status:'unavailable'},{headers:{'Cache-Control':'public, max-age='+ (climate?'86400':'60')}});
}
