import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import HomeRu from '../page';
import LocationPage, { metadata as locationMetadata } from '../products/location/page';
import GuestPage, { metadata as guestMetadata } from '../products/guest-communications/page';
import BookingPage, { metadata as bookingMetadata } from '../products/booking-management/page';
import ChannelPage, { metadata as channelMetadata } from '../products/channel-manager/page';
import RemoteManagementPage, { metadata as remoteMetadata } from '../remote-management/page';
import { RU_CONNECT_HREF } from '@/components/ru/ConnectCta';
import { RU_PUBLIC_ORIGIN } from '@/config/publicOrigins';

vi.mock('next/navigation', () => ({ usePathname: () => '/ru' }));
const ownerLink = 'href="https://app.asi-global.ru/login?redirect=%2Fdashboard"';
const render = () => renderToStaticMarkup(React.createElement(HomeRu));

describe('RU showcase — application, setup and owner access', () => {
  it('renders the approved problem-to-action flow in order', () => {
    const html = render();
    expect(html).toContain('Управление посуточной арендой');
    expect(html).toMatch(/<h1>Вы — управляете\.<br\s*\/?><em>ASI — выполняет\.<\/em><\/h1>/);
    expect(html).toContain('Без отдельного штата бронистов, администраторов и управляющих.');
    expect(html).toContain('Цены, правила, контроль и нестандартные решения.');
    expect(html).toContain('Брони, сообщения гостям, координация уборки и расчёты.');
    expect(html).toContain('после настройки и проверки на вашем объекте');
    expect(html).toContain('горничные, мастера');
    expect(html).toContain('Настройка — 0 ₽. Затем отдельные 14 дней бесплатно.');
    expect(html).toContain('id="residential"');
    expect(html).toContain('id="commercial"');
    expect(html).toContain('id="maria"');
    expect(html).toContain('id="automation-story-preview"');
    expect(html).toContain('<details');
    const sections = [
      'coordination',
      'location-precheck',
      'how-it-works',
      'automation-gap',
      'capabilities',
      'special-offer',
      'pilot-form',
    ];
    const positions = sections.map((id) => html.indexOf(`id="${id}"`));
    expect(positions.every((position) => position > 0)).toBe(true);
    expect(positions).toEqual([...positions].sort((a, b) => a - b));

    const steps = html.slice(html.indexOf('id="how-it-works"'), html.indexOf('id="one-day-with-asi"'));
    expect(steps.match(/<h3/g)).toHaveLength(4);
    expect(steps).toContain('Bnovo');
    expect(steps).toContain('RealtyCalendar');
    for (const n of ['>1<', '>2<', '>3<', '>4<']) expect(steps).toContain(n);
  });

  it('keeps scaling and comparison hierarchy consistent and highlights the staffing outcome', () => {
    const html = render();
    expect(html).toContain('Больше объектов не обязательно означает больше чистой прибыли');
    expect(html).toContain('Почему обычных сервисов уже недостаточно');
    expect(html).toContain('Меньше повторяемой работы');
    expect(html).not.toContain('управление 100+ объектами');
    expect(html).toContain('эффектом Рингельмана');
  });

  it('shows two directions and exactly one Maria conversation entry in the first fold', () => {
    const html = render();
    const hero = html.slice(0, html.indexOf('<details'));
    expect(hero).toContain('Четыре шага, с которых начинается порядок');
    expect(hero).toContain('Коммерческая недвижимость');
    expect(hero).toContain('/brand/asi-global-maria.webp');
    expect(hero).toContain('/brand/asi-global-maria-mobile.webp');
    expect(hero).toContain('0 ₽ доплаты в подписке');
    expect(hero).toContain('на учебной квартире «Нева · 01»');
    expect(hero).toContain('На реальные объекты выходим в пилоте — после согласования и технической приёмки.');
    expect(hero).toContain('href="/demo/residential.html">Посмотреть демо →');
    expect(hero).toContain('href="/ru/early-access">Подключить первый объект');
    expect(html.match(/href="\/demo\/residential\.html"/g)).toHaveLength(1);
    for (const product of ['Анализ локации', 'Коммуникации с гостями', 'Управление бронированиями', 'Менеджер каналов ASI']) expect(hero).toContain(product);
    expect(hero).toContain('id="connected-journey"');
    for (const moduleName of ['ASI Finance', 'UnitWork', 'Performance']) expect(hero).toContain(moduleName);
    expect(hero).toContain('https://app.asi-global.ru/julia-v8/guest');
    expect(hero).toContain('/ru/early-access');
    expect(hero).toContain('Открыть текстовый диалог');
    expect(hero).toContain('Без регистрации. Голосовой режим пока проверяется.');
    expect(hero).toContain('Здравствуйте! Расскажите, сколько у вас квартир');
    expect(hero).toContain('Поговорить с Марией');
    expect(hero).toContain(ownerLink);
    expect(hero).not.toContain('href="/ru/connect"');
    expect(hero).not.toContain('<iframe');
    expect(html.match(/data-testid="maria-conversation"/g)).toHaveLength(1);
  });

  it('keeps exactly one setup action after the offer and no competing CTAs around details', () => {
    const html = render();
    const wideActions = html.match(/<a[^>]*data-testid="start-connection"[^>]*>/g) ?? [];
    expect(wideActions).toHaveLength(1);
    expect(html.match(/href="\/ru\/connect"/g)).toHaveLength(1);
    expect(html.match(/<details\b/g)).toHaveLength(3);
    expect(html.slice(0, html.indexOf('id="pilot-form"'))).not.toContain('data-testid="start-connection"');
    expect(html.slice(html.indexOf('id="pilot-form"'))).toContain('data-testid="start-connection"');
    expect(html).not.toMatch(/quick-connect-[12]|ДОБАВИТЬ ОБЪЕКТ|ПРОДОЛЖИТЬ НАСТРОЙКУ|ПОДКЛЮЧИТЬСЯ/);
    for (const action of wideActions) expect(action).toContain(`href="${RU_CONNECT_HREF}"`);

    expect(html).toContain('id="special-offer"');
    expect(html).toContain('href="/ru#special-offer"');
    for (const fold of html.match(/<details\b[^>]*>[\s\S]*?<\/details>/g) ?? []) {
      expect(fold).not.toContain('data-testid="start-connection"');
      expect(fold).not.toContain('Shiro');
    }
    expect(html).not.toContain('id="pricing"');
    expect(html).not.toContain('href="/ru#pricing"');
    expect(html).toContain('>Войти в кабинет<');
    expect(html).toContain('Перейти к настройке объекта');
    expect(html).not.toContain('Войти / подключиться');
    expect(html).toContain('href="/ru/how-it-works#automation-history"');
    expect(html).toContain('href="/ru/location-analysis?mode=residential#location-check"');
    expect(html).toContain('href="/ru/location-report/sample"');
    expect(html).toContain('href="/ru/how-it-works#what-asi-does"');
    expect(html).toContain('href="/ru/capabilities#roadmap"');
    expect(html).toContain('id="communication-demo"');
    expect(html).toContain('aria-label="Сообщение для ASI"');
    expect(html).toContain('До 8 сообщений за 8 минут');
    expect(html).toContain('href="/ru/contacts"');
    expect(html).not.toContain('href="/dashboard');
  });

  it('states the special Strigunov terms exactly and keeps payment opt-in', () => {
    const html = render();
    for (const term of [
      'Сначала убедитесь, что ASI работает. Только потом платите.',
      'Подключение и настройка',
      '14 дней бесплатно',
      'Только по вашему решению',
      '0 ₽',
      '14 дней',
      '1 000 ₽ за объект в месяц',
      '2 000 ₽ за объект в месяц',
      'с первого оплаченного периода',
      'Для подтверждённых участников бизнес-сообщества Ярослава Стригунова (Subarendator)',
      'Это предварительный тариф. Окончательную стоимость согласуем с вами до подключения подписки.',
      'Менеджер каналов включён в стоимость подписки без дополнительной платы.',
      'Комиссии самих площадок оплачиваются отдельно.',
      'Автоматическое списание возможно только после подтверждения технической готовности и вашего отдельного согласия на регулярные списания.',
      '12 месяцев',
      'Если вы не подключите оплату, платный период не начнётся.',
      'полной готовности объекта и согласованного старта',
      'Время подключения и настройки в них не входит.',
      'Анализ локации до вложения денег',
      'Один день с ASI',
    ])
      expect(html).toContain(term);
  });

  it('retains truthful capability boundaries and combines capabilities with examples', () => {
    const html = render();
    expect(html).toContain('Подключение и настройка');
    expect(html).toContain('Рутинные операции показаны на учебной квартире');
    expect(html).toContain('отдельное направление ASI Commercial');
    expect(html).toContain('Всё нестандартное передаёт вам');
    expect(html).toContain('Как это выглядит на практике');
    expect(html).not.toContain('id="guest-communication"');
    expect(html).not.toContain('id="principle"');
    expect(html).not.toContain('id="example"');
    expect(html.slice(0, html.indexOf('<details'))).not.toContain('Shiro');
    expect(html.match(/alt="Shiro — официальный маскот бренда ASI Global"/g)).toHaveLength(1);
    expect(html).toContain('bg-asi-ivory');
    expect(html).not.toMatch(/95%|99%|полностью автономн|заменяет сотрудников|автоматическая синхронизация/);
  });

  it('links the pilot capabilities to the ASI Global ecosystem roadmap', () => {
    const html = render();
    const capabilities = html.slice(html.indexOf('id="capabilities"'), html.indexOf('id="special-offer"'));
    for (const title of ['Анализ локации', 'Коммуникации с гостями', 'Управление бронированиями', 'Менеджер каналов ASI']) {
      expect(capabilities).toContain(title);
    }
    expect(capabilities).toContain('href="/ru/capabilities"');
    expect(capabilities).toContain('Посмотреть все технологии, вертикали и дорожную карту ASI Global');
  });

  it('preserves legal navigation and safe guest examples', () => {
    const html = render();
    for (const path of ['/ru/privacy', '/ru/offer', '/ru/contacts']) expect(html).toContain(`href="${path}"`);
    expect(html).toContain('Нестандартная просьба');
    expect(html).not.toContain('код от двери');
    expect(html).not.toContain('пароль от Wi-Fi');
    expect(html.match(/<footer/g)).toHaveLength(1);
  });

  it('removes public community entitlement fields and leaves the legacy intake available', () => {
    const flow = readFileSync('src/components/dashboard/RentalConnectionFlow.tsx', 'utf8');
    expect(flow).not.toContain('communityMember');
    const model = readFileSync('src/lib/rental-connect/model.ts', 'utf8');
    expect(model).not.toContain('communityMember');
    const early = readFileSync('src/app/ru/early-access/page.tsx', 'utf8');
    expect(early).toContain('<EarlyAccessObjectForm />');
  });
});


describe('Six-page ASI residential showcase', () => {
  const productRoutes = ['/ru/products/location', '/ru/products/guest-communications', '/ru/products/booking-management', '/ru/products/channel-manager'];
  it('puts the Maria card before the four detailed product links', () => {
    const html = render();
    const hero = html.slice(html.indexOf('id="about"'), html.indexOf('<details'));
    expect(hero.indexOf('id="maria"')).toBeLessThan(hero.indexOf('id="residential"'));
    for (const route of productRoutes) expect(hero).toContain(`href="${route}"`);
    expect(hero).toContain('Одна карточка квартиры связывает четыре продукта.');
    expect(hero).toContain('Одна квартира. Три ночи. Вся работа как на ладони.');
    expect(hero).toContain('3 600 ₽');
    expect(hero).toContain('2 504 ₽');
    expect(html.indexOf('id="special-offer"')).toBeGreaterThan(html.lastIndexOf('</details>'));
  });

  it('renders each product with its own heading, demo, all product links and the same Maria conversation', () => {
    const pages = [LocationPage, GuestPage, BookingPage, ChannelPage];
    const fragments = ['location', 'guest', 'booking', 'channels'];
    const headlines = ['Проверьте адрес до того, как отдадите деньги за аренду', 'Гость получает точный ответ — без вашего телефона в руках', 'От новой брони до чистой квартиры — без дыр между этапами', 'Менеджер каналов внутри — без лишней подписки каждый месяц'];
    const ctas = ['Посмотреть на учебном примере', 'Посмотреть диалог в демонстрации', 'Посмотреть цикл на объекте', 'Посмотреть учебный импорт'];
    pages.forEach((Page, index) => {
      const html = renderToStaticMarkup(React.createElement(Page));
      expect(html.match(/<h1(?: |>|\n)/g)).toHaveLength(1);
      expect(html).toContain(headlines[index]);
      expect(html).toContain(ctas[index]);
      expect(html).toContain('с первого оплаченного периода');
      expect(html).toContain('Если вы не подключите оплату, платный период не начнётся.');
      expect(html).toContain('Автоматическое списание возможно только после подтверждения технической готовности и вашего отдельного согласия на регулярные списания.');
      expect(html).toContain('Это предварительный тариф. Окончательную стоимость согласуем с вами до подключения подписки.');
      expect(html.split(`href="/demo/residential.html#${fragments[index]}"`)).toHaveLength(2);
      const cards = html.match(/<ul[^>]*aria-label="Четыре первых продукта ASI"[^>]*>([\s\S]*?)<\/ul>/)?.[1] ?? '';
      const active = cards.match(/<a\b[^>]*aria-current="page"[^>]*>/g) ?? [];
      expect(active).toHaveLength(1);
      expect(active[0]).toContain(`href="${productRoutes[index]}"`);
      expect(active[0]).toContain('ring-asi-navy');
      expect(cards.match(/Вы здесь/g)).toHaveLength(1);
      expect(html).toContain('https://app.asi-global.ru/julia-v8/guest');
      expect(html.match(/data-testid="maria-conversation"/g)).toHaveLength(1);
      expect(html).not.toContain('<iframe');
      expect(html).toContain('href="/ru/contacts"');
      expect(html).toContain('href="/ru/early-access"');
      expect(html).toContain('Для подтверждённых участников бизнес-сообщества Ярослава Стригунова (Subarendator)');
      expect(html).toContain('без дополнительной платы');
      expect(html).toContain('технической приёмки');
      expect(html).toContain('href="/ru/remote-management"');
      for (const route of productRoutes) expect(html).toContain(`href="${route}"`);
    });
  });
  it('renders the sixth page and the same three-stage offer across all six pages', () => {
    const seoPages = [
      [locationMetadata, '/ru/products/location'],
      [guestMetadata, '/ru/products/guest-communications'],
      [bookingMetadata, '/ru/products/booking-management'],
      [channelMetadata, '/ru/products/channel-manager'],
      [remoteMetadata, '/ru/remote-management'],
    ] as const;
    for (const [metadata, path] of seoPages) {
      expect(metadata.alternates).toEqual({ canonical: `${RU_PUBLIC_ORIGIN}${path}` });
      expect(metadata.robots).toBeUndefined();
    }
    const pages = [HomeRu, LocationPage, GuestPage, BookingPage, ChannelPage, RemoteManagementPage];
    const offers = pages.map((Page) => {
      const html = renderToStaticMarkup(React.createElement(Page));
      expect(html.match(/<h1(?: |>|\n)/g)).toHaveLength(1);
      expect(html).toContain('href="/ru/remote-management"');
      expect(html.match(/data-testid="str-commercial-offer"/g)).toHaveLength(1);
      expect(html).not.toContain('chatgpt.site');
      const offer = html.match(/<section data-testid="str-commercial-offer"[^>]*>([\s\S]*?)<\/section>/);
      expect(offer).not.toBeNull();
      const text = offer![1];
      const stages = ['Подключение и настройка', '14 дней бесплатно', 'Только по вашему решению'];
      expect(stages.every(stage => text.includes(stage))).toBe(true);
      expect(stages.map(stage => text.indexOf(stage))).toEqual(stages.map(stage => text.indexOf(stage)).sort((a,b) => a-b));
      for (const phrase of ['0 ₽','14 дней бесплатно','1 000 ₽ за объект в месяц','2 000 ₽ за объект в месяц','12 месяцев','предварительный тариф','Время подключения и настройки в них не входит','Если вы не подключите оплату, платный период не начнётся']) expect(text).toContain(phrase);
      expect(text).toContain('Участие в сообществе подтверждает администратор');
      expect(text).toContain('Подписка начнётся только с вашего отдельного согласия');
      expect(text).toContain('Никакого автоматического перехода на оплату');
      expect(text).toContain('Бесплатный пилот длится 14 дней');
      expect(text).toContain('с первого оплаченного периода');
      expect(text).toContain('отдельного согласия на регулярные списания');
      expect(text).toContain('только после подтверждения технической готовности');
      expect(text).toContain('Предварительно — 2 000 ₽ за объект в месяц');
      expect(text).toContain('Менеджер каналов включён в стоимость подписки без дополнительной платы.');
      expect(html).not.toMatch(/ВЗИ|платный отчёт|без дублирования аналитического модуля|Проверка локации и доходности/i);
      expect(html).not.toMatch(/(?:7|семь|семи)\s+дн(?:ей|я)/iu);
      expect(text).toContain('Срок настройки согласуем после проверки объекта и способов подключения.');
      const pilot = html.match(/<a\b[^>]*>(?:Оставить заявку на пилот|Подключить первый объект)<\/a>/g) ?? [];
      expect(pilot).toHaveLength(1);
      expect(pilot[0]).toContain('href="/ru/early-access"');
      expect(html.match(/href="\/ru\/early-access"/g)).toHaveLength(1);
      expect(html.split(ownerLink)).toHaveLength(2);
      expect(html).not.toContain('https://app.asi-global.ru/owner');
      expect(html.match(/<header\b[\s\S]*?<\/header>/)?.[0]).toContain(ownerLink);
      expect(html).toContain('>Войти в кабинет<');
      expect(html).not.toMatch(/href="\/(?:api\/)?owner[/?"]|Войти \/ подключиться/);
      expect(html.match(/href="\/ru\/connect"/g) ?? []).toHaveLength(Page === HomeRu ? 1 : 0);
      const mariaCard = html.match(/<section id="maria"[\s\S]*?<\/section>/)?.[0] ?? '';
      expect(html.match(/id="maria"/g)).toHaveLength(1);
      expect(mariaCard).toContain('id="maria-title">Мария</h2>');
      expect(mariaCard).toContain('Ваш консультант ASI Global');
      expect(mariaCard).toContain('Здравствуйте!');
      expect(mariaCard).toContain('/brand/asi-global-maria-mobile.webp');
      expect(mariaCard).toContain('/brand/asi-global-maria.webp');
      expect(mariaCard).toContain('Открыть текстовый диалог');
      expect(mariaCard).toContain('Голосовой режим пока проверяется.');
      expect(mariaCard).toMatch(/data-testid="maria-conversation"[^>]*>[\s\S]*?<svg\b/);
      expect(html.match(/href="https:\/\/app\.asi-global\.ru\/julia-v8\/guest"/g)).toHaveLength(1);
      expect(html.match(/<footer/g)).toHaveLength(1);
      return text;
    });
    expect(new Set(offers).size).toBe(1);
    const remote = renderToStaticMarkup(React.createElement(RemoteManagementPage));
    expect(remote).toContain('Живите там, где хотите. Не продавайте дом ради переезда.');
    expect(remote).toContain('href="/demo/residential.html#owner"');
    expect(remote).toContain('href="/demo/residential.html#finance"');
    expect(remote).toContain('href="/demo/residential.html#cleaning"');
    expect(remote).toContain('Сквозную цепочку показываем на учебной квартире.');
    expect(remote).toContain('Наличие местных специалистов');
    expect(remote).not.toMatch(/гарантированно приносит доход|полностью автономн|24\/7/);
  });


  it('keeps the teaching apartment local and provides three exits on every screen', () => {
    const demo = readFileSync('public/demo/residential.html', 'utf8');
    const screens = demo.match(/<main\b[^>]*>[\s\S]*?<\/main>/g) ?? [];
    expect(screens).toHaveLength(13);
    for (const screen of screens) {
      for (const route of ['/', '/ru/early-access', 'https://app.asi-global.ru/julia-v8/guest']) expect(screen).toContain(`href="${route}"`);
    }
    const ids = [...demo.matchAll(/\sid="([^"]+)"/g)].map(m => m[1]);
    expect(new Set(ids).size).toBe(ids.length);
    for (const link of demo.matchAll(/href="#([^"]+)"/g)) expect(ids).toContain(link[1]);
    expect(demo).not.toMatch(/ВЗИ|<script|<iframe|<form\b/i);
    expect(demo).toContain('УЧЕБНЫЕ ДАННЫЕ');
  });
});
