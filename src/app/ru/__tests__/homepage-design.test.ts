import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {readFileSync} from 'node:fs';
import {describe,expect,it,vi} from 'vitest';
import Home from '../page';
import About from '../about/page';
import Strigunov from '../strigunov/page';
import Owners from '../owners/page';
import Location,{metadata as locMeta} from '../products/location/page';
import Guests,{metadata as guestMeta} from '../products/guest-communications/page';
import Booking,{metadata as bookMeta} from '../products/booking-management/page';
import Channels,{metadata as chanMeta} from '../products/channel-manager/page';
import Remote,{metadata as remMeta} from '../remote-management/page';
import {RU_PUBLIC_ORIGIN} from '@/config/publicOrigins';
vi.mock('next/navigation',()=>({usePathname:()=>'/ru'}));
const render=(Page:React.ComponentType)=>renderToStaticMarkup(React.createElement(Page));
const paths=['/ru/about','/ru/products/location','/ru/products/guest-communications','/ru/products/booking-management','/ru/products/channel-manager','/ru/remote-management'];
const pages=[Home,About,Location,Guests,Booking,Channels,Remote,Strigunov,Owners];
const login='https://app.asi-global.ru/login?redirect=%2Fdashboard';
const guest='https://app.asi-global.ru/julia-v8/guest';
describe('Approved Maria reception presentation',()=>{
 it('retains the two audience photographs and main message',()=>{
  const html=render(Home);
  for(const s of ['УПРАВЛЕНИЕ ЖИЛОЙ И КОММЕРЧЕСКОЙ НЕДВИЖИМОСТЬЮ','БЕЗ ОТДЕЛЬНОГО ШТАТА БРОНИСТОВ, АДМИНИСТРАТОРОВ И УПРАВЛЯЮЩИХ','Вход для участников сообщества Ярослава Стригунова «Субарендатор»','Вход для остальных собственников и управляющих','/brand/residential-strigunov.webp','/brand/residential-owners.webp','ASI Commercial','ASI работает, человек создаёт.','Собственник сам управляет объектом через ASI','Уборку, осмотр и ремонт выполняют люди на месте','Политика конфиденциальности','как с Алисой','недвижимость и автоматизация бизнеса'])expect(html).toContain(s);
  expect(html.match(/data-testid="audience-entry"/g)).toHaveLength(2);
  expect(html).toContain('href="/ru/strigunov"');expect(html).toContain('href="/ru/owners"');
 });
 it('all nine pages have one H1, header, legal footer and public routes',()=>{
  for(const P of pages){
   const html=render(P);
   expect(html.match(/<h1(?: |>)/g)).toHaveLength(1);
   expect(html.match(/<footer/g)).toHaveLength(1);
   expect(html).toContain('Согласие на обработку персональных данных');
   expect(html).toContain('Исполнитель:');
   expect(html).toContain(login);expect(html).toContain(guest);
   expect(html).toContain('href="/ru/about"');expect(html).toContain('href="/#maria"');
   const headers=html.match(/<header[\s\S]*?<\/header>/g)??[];expect(headers).toHaveLength(1);
   for(const p of paths.slice(1))expect(headers[0]).not.toContain('href="'+p+'"');
   expect(html).not.toContain('Shiro — официальный маскот');
   expect(html).not.toContain('<iframe');expect(html).not.toContain('<form');
  }
 });
 it('has a separate about route and distinct product titles',()=>{
  expect(render(About)).toContain('ASI Global помогает собственникам и управляющим');
  for(const [P,title,path,meta] of [
   [Location,'Оценка локации',paths[1],locMeta],[Guests,'Общение с гостями',paths[2],guestMeta],[Booking,'Управление бронированиями',paths[3],bookMeta],[Channels,'Менеджер каналов',paths[4],chanMeta],[Remote,'Удалённое управление недвижимостью',paths[5],remMeta]
  ] as const){expect(render(P)).toContain('<h1>'+title+'</h1>');expect(meta.alternates).toEqual({canonical:RU_PUBLIC_ORIGIN+path});expect(meta.robots).toBeUndefined();}
 });
 it('keeps direct fallback links for both modes before mounting the embedded conversation',()=>{
  for(const P of pages){
   const h=render(P);expect(h.match(/data-testid="maria-conversation"/g)).toHaveLength(1);expect(h).toContain('Открыть текстовый диалог');expect(h.match(/data-testid="maria-voice-conversation"/g)).toHaveLength(1);expect(h).toContain('<a href="'+guest+'" data-testid="maria-voice-conversation"');expect(h).not.toContain('Голосовой режим пока проверяется.');expect(h).not.toContain('<iframe');expect(h).toContain('aria-expanded="false"');expect(h).toContain('Открыть диалог и нажать микрофон');expect(h).toContain('width="52" height="52"');expect(h).toContain('Написать Марии');expect(h).toContain('Говорить с Марией');expect(h).toContain('Управление видимостью истории готовится');expect(h).toContain('/brand/asi-global-maria-mobile.webp');
  }
 });
 it('keeps cohort rates and explicit consent separate',()=>{
  const group=render(Strigunov),others=render(Owners);
  expect(group).toContain('1 000 ₽ за объект в месяц');expect(group).toContain('12 месяцев');expect(group).toContain('Автоматическая проверка в Telegram пока не подключена.');
  expect(others).toContain('Предварительный тариф — 2 000 ₽ за объект в месяц');expect(others).not.toContain('1 000 ₽ за объект в месяц');
  for(const h of [group,others])for(const s of ['14 дней бесплатно','Подключение и настройка — 0 ₽','отдельного согласия','общий диалог Марии — голосом или текстом','href="/ru/early-access"','href="/ru/connect"'])expect(h).toContain(s);
 });
 it('offers five reading paths inside a single process, keeping the header compact',()=>{
  for(const P of [Home,About]){
   const h=render(P);for(const route of paths.slice(1)){
     const links=h.split('href="'+route+'"').length-1;
     expect(links).toBe(P===Home?1:0);
   }
   expect(h).toContain('id="process"');
  }
  expect(render(Home)).toContain('Одна система — от оценки адреса до управления');
  for(const s of ['От адреса к решению','Подключение объекта','Управление и результат','посуточной, среднесрочной и долгосрочной аренды','а не гарантия дохода'])expect(render(About)).toContain(s);
  for(const P of [Location,Guests,Booking,Channels,Remote]){
   const h=render(P);expect(h).toContain('Чем отличается ASI');expect(h).toContain('id="example"');expect(h).toContain('id="questions"');expect(h).toContain('href="/ru/early-access"');expect(h).toContain('href="/ru/connect"');expect(h).not.toContain('/demo/residential.html');expect(h).not.toContain('/ru/location-analysis?');expect(h).not.toContain('<form');
  }
  expect(render(Location)).toContain('/ru/location-report/sample/print');
  expect(render(Location)).toContain('Индивидуальный анализ пока готовится. Планируем открывать его после подтверждения аккаунта.');
  expect(render(Remote)).toContain('id="special-offer"');
  expect(render(Remote)).toContain('href="/#residential"');
 });
 it('offers the complete reading path and the two separate decisions before any dialogue',()=>{
  const home=render(Home);
  expect(home.indexOf('id="directions"')).toBeLessThan(home.indexOf('id="residential"'));
  for(const P of [Location,Guests,Booking,Channels,Remote]){
   const h=render(P);
   for(const phrase of ['Что можно сэкономить','id="terms"','0 ₽','14 дней бесплатно','2 000 ₽','1 000 ₽','12 месяцев','/ru/offer','Создать кабинет или войти','/ru/early-access'])expect(h).toContain(phrase);
   expect(h).not.toMatch(/DEMO_READY|HOLD|CI_STATUS|<form|<iframe/);
  }
 });
 it('keeps existing direct analysis, telemetry and multi-property links while separating the new example',()=>{
  const page=readFileSync('src/app/ru/location-analysis/page.tsx','utf8');
  expect(page).toContain('LocationIntelligenceDemo');expect(page).toContain('LocationTelemetryProvider');
  const dash=readFileSync('src/app/dashboard/channel-connections/page.tsx','utf8');
  expect(dash).toContain('slot={searchParams.slot}');expect(dash).toContain('key={searchParams.slot??"first"}');expect(dash).toContain('<RentalTopic />');
 });
 it('preserves intake and does not invent community entitlement fields',()=>{
  expect(readFileSync('src/components/dashboard/RentalConnectionFlow.tsx','utf8')).not.toContain('communityMember');
  expect(readFileSync('src/lib/rental-connect/model.ts','utf8')).not.toContain('communityMember');
  expect(readFileSync('src/app/ru/early-access/page.tsx','utf8')).toContain('<EarlyAccessObjectForm />');
 });
 it('keeps the teaching apartment local and provides three exits on every screen',()=>{
  const demo=readFileSync('public/demo/residential.html','utf8');const screens=demo.match(/<main\b[^>]*>[\s\S]*?<\/main>/g)??[];
  expect(screens).toHaveLength(13);
  for(const screen of screens)for(const route of ['/','/ru/early-access',guest])expect(screen).toContain('href="'+route+'"');
  const ids=[...demo.matchAll(/\sid="([^"]+)"/g)].map(m=>m[1]);expect(new Set(ids).size).toBe(ids.length);
  for(const link of demo.matchAll(/href="#([^"]+)"/g))expect(ids).toContain(link[1]);
  expect(demo).not.toMatch(/ВЗИ|<script|<iframe|<form\b/i);expect(demo).toContain('УЧЕБНЫЕ ДАННЫЕ');
 });
});
