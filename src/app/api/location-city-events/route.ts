import {NextResponse} from 'next/server';
import {loadCommitteeCalendar,loadMoscowSportCalendar} from '@/lib/location/data-sources/city-event-calendar-server';
export const dynamic='force-dynamic';
export const runtime='nodejs';
export async function GET(request:Request){
  const city=new URL(request.url).searchParams.get('city');
  if(city!=='spb'&&city!=='moscow')return NextResponse.json({status:'unsupported'},{status:400});
  const result=await (city==="spb"?loadCommitteeCalendar():loadMoscowSportCalendar());
  return NextResponse.json(result,{headers:{'Cache-Control':'public, max-age='+ (result.status==='partial'?'300':'60')}});
}
