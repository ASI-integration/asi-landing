import {describe,it,expect} from 'vitest';
import {federalCalendar,calendarScenario} from '../federal-calendar';
describe('Federal calendar verified against decrees',()=>{
  for(const year of [2026,2027])it('matches published annual five-day totals '+year,()=>{
    const c=federalCalendar(year)!;
    expect(c.days).toHaveLength(365);
    expect(c.days.filter(d=>d.kind==='working'||d.kind==='transferred_work')).toHaveLength(247);
    expect(c.days.filter(d=>d.kind!=='working'&&d.kind!=='transferred_work')).toHaveLength(118);
  });
  const day=(date:string)=>federalCalendar(Number(date.slice(0,4)))?.days.find(d=>d.date===date);
  it('respects 2026 transfers',()=>{expect(day('2026-01-09')?.kind).toBe('transferred_rest');expect(day('2026-12-31')?.kind).toBe('transferred_rest');expect(day('2026-01-03')?.kind).toBe('holiday');});
  it('respects 2027 transfers and working Saturday',()=>{expect(day('2027-02-20')?.kind).toBe('transferred_work');expect(day('2027-02-22')?.kind).toBe('transferred_rest');expect(day('2027-11-05')?.kind).toBe('transferred_rest');expect(day('2027-12-31')?.kind).toBe('transferred_rest');});
  it('respects weekend holiday carryovers',()=>{for(const d of ['2027-05-03','2027-05-10','2027-06-14','2026-05-11'])expect(day(d)?.kind).toBe('transferred_rest');});
  it('never guesses unsupported years',()=>expect(federalCalendar(2028)).toBeNull());
  it('keeps facts immutable and deduplicates scenario dates',()=>{const r=calendarScenario(2027,['2027-01-01','2027-01-01'],['2027-02-20','2027-02-20','2028-01-01'])!;expect(r.dates).not.toContain('2027-01-01');expect(r.dates.filter(x=>x==='2027-02-20')).toHaveLength(1);expect(r.base.days[0].kind).toBe('holiday');expect(r.priceUplift).toBeNull();expect(r.addedDays).toBe(1);});
});
