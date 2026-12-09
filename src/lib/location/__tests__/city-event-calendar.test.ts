import {describe,it,expect} from 'vitest';
import {parseSpbCommitteeCalendar,cityCalendarCode} from '../data-sources/city-event-calendar';
const t='2026-12-08T17:10:43Z';
const card=(url='/event/committee/../example-forum/',dates='10.12.2026 - 12.12.2026')=>'<a href="'+url+'" class="item block-ajax-item sight_block"><div class="item__date"><span>'+dates+'</span></div><span class="item__title">Форум</span><span class="item__subtitle">Площадка</span></a>';
const page=(s:string)=>'<div id="events_list">'+s+'</div>';
describe('city committee source normalization',()=>{
 it('uses only structured city identifiers',()=>{expect(cityCalendarCode('г. Санкт-Петербург')).toBe('spb');expect(cityCalendarCode('Гатчина','Ленинградская область')).toBeNull();expect(cityCalendarCode('улица Санкт-Петербургская')).toBeNull();});
 it('parses observed markup and normalizes relative path',()=>expect(parseSpbCommitteeCalendar(page(card()),t)).toMatchObject({status:'partial',coverage:'committee_first_page',events:[{name:'Форум',venue:'Площадка',startsOn:'2026-12-10',endsOn:'2026-12-12',sourceUrl:'https://visit-petersburg.ru/event/example-forum/'}]}));
 it('rejects external links, bad dates, and missing page marker',()=>{for(const h of [page(card('https://other.invalid/event/forum/')),page(card(undefined,'31.02.2027')),card()])expect(parseSpbCommitteeCalendar(h,t).status).toBe('unavailable');});
 it('deduplicates and rejects conflicting repeated records',()=>{expect(parseSpbCommitteeCalendar(page(card()+card()),t).events).toHaveLength(1);expect(parseSpbCommitteeCalendar(page(card()+card(undefined,'13.12.2026')),t).events).toEqual([]);});
});

import {parseMoscowSportCalendar,MOSCOW_SPORT_URL} from '../data-sources/city-event-calendar';
describe('Moscow sport source',()=>{
 it('matches Moscow but not its surrounding region',()=>{expect(cityCalendarCode('Москва')).toBe('moscow');expect(cityCalendarCode('Химки','Московская область')).toBeNull();});
 it('parses dated race venues, deduplicates and rejects invalid dates',()=>{
  const race='<time class="race-date" datetime="2026-12-13"><span>13</span></time><h3 class="race-location">ОБЛК «Юго-Восток»</h3>';
  const v=parseMoscowSportCalendar('Московская лыжная лига'+race+race+race.replace('12-13','02-31'),t);
  expect(v).toMatchObject({status:'partial',sourceUrl:MOSCOW_SPORT_URL,coverage:'moscow_ski_league_schedule',events:[{startsOn:'2026-12-13',venue:'ОБЛК «Юго-Восток»'}]});
 });
});
