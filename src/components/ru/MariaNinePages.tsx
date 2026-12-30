import Link from 'next/link';
import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { RuComplianceFooter } from '@/components/ru/RuComplianceFooter';
import { RU_CONNECT_HREF } from '@/components/ru/ConnectCta';
import { RU_PUBLIC_ORIGIN } from '@/config/publicOrigins';
import { STR_OWNER_HREF } from '@/config/strProductShowcase';
import { telegramSupportBotUrl } from '@/config/telegramBots';
import content from './mariaNineContent.json';
import MariaExample from './MariaExample';
import Talk from './MariaInlineConversation';
import './MariaNinePages.css';

/** Approved nine-page public RU presentation. No guest data, auth, billing or voice operations. */
type Product = (typeof content)[number];
const nav = [{href:'/ru/about',label:'О нас'},{href:'/#maria',label:'Мария'}] as const;
function Arrow({ back = false }: { back?: boolean }) {
  return <svg aria-hidden="true" focusable="false" className="arrow" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><path d={back ? "M20 12H4M11 5l-7 7 7 7" : "M4 12h16M13 5l7 7-7 7"}/></svg>;
}
function Telegram() {
  return <a className="telegram" aria-label="Написать в Telegram" href={telegramSupportBotUrl} target="_blank" rel="noopener noreferrer"><svg aria-hidden="true" focusable="false" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><path d="m3 10 18-7-4 18-6-5-3 3v-6l9-7-10 6z"/></svg><span>Telegram</span></a>;
}
function MenuLinks({ route }: { route: string }) {
  return <>{nav.map(({href,label}) => <Link key={href} href={href} aria-current={route === href ? 'page' : undefined}>{label}</Link>)}</>;
}
function Header({ route }: { route: string }) {
  return <>
    <a href="#main" className="skip">Перейти к содержанию</a>
    <header className="bar"><div className="bar-inner">
      <Link href="/" aria-current={route === '/' ? 'page' : undefined} className="brand">
        <img width="26" height="27" alt="" src="/brand/asi-global-mark.png"/>ASI Global
      </Link>
      <nav aria-label="Основное меню"><MenuLinks route={route} /></nav>
      <div className="actions"><Telegram/><a className="login" href={STR_OWNER_HREF}>Войти в кабинет</a></div>
      <details className="menu" key={route}><summary aria-label="Открыть меню"><svg aria-hidden="true" focusable="false" className="open-icon" width="23" height="23" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round"><path d="M3 5.5h18M3 12h18M3 18.5h18"/></svg><svg aria-hidden="true" focusable="false" className="close-icon" width="23" height="23" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round"><path d="M5 5l14 14M19 5 5 19"/></svg></summary>
        <nav aria-label="Мобильное меню"><MenuLinks route={route}/><Telegram/></nav>
      </details>
    </div></header>
  </>;
}
function Frame({ route, children }: { route: string; children: ReactNode }) {
  return <div className="font-sans bg-asi-ivory text-asi-navy antialiased"><div className="mariaNine"><Header route={route}/><main id="main" tabIndex={-1}><div className="inner">{children}</div></main></div><footer><RuComplianceFooter tone="theme" variant="compact" showMascot={false}/></footer></div>;
}
function Portrait() {
  return <picture><source media="(max-width:640px)" srcSet="/brand/asi-global-maria-mobile.webp"/>
    <img className="portrait" src="/brand/asi-global-maria.webp" alt="Мария, виртуальный помощник ASI Global" width="1200" height="900" decoding="async"/>
  </picture>;
}
function Profile({ greeting, audience, slug }: { greeting: string; audience?: string; slug?:string }) {
  return <section id="maria" className="profile" aria-label="Общение с Марией"><Portrait/><div className="profile-copy">
    {audience ? <><div className="kicker">{audience}</div><h1>Мария</h1></> : <div className="profile-heading"><h2>Мария</h2><span>Ваш консультант ASI Global</span></div>}
    <p>{greeting}</p><Talk product={slug}/>
  </div></section>;
}
const entries = [
  { href:'/ru/strigunov', title:'Вход для участников сообщества Ярослава Стригунова «Субарендатор»', image:'/brand/residential-strigunov.webp', alt:'Уютная квартира для посуточной аренды' },
  { href:'/ru/owners', title:'Вход для остальных собственников и управляющих', image:'/brand/residential-owners.webp', alt:'Современная жилая квартира' },
];
const stages = [
  { title:'От адреса к решению', text:'Уточняем вашу задачу, роль и объект. Оценка расположения, спроса и затрат помогает выбрать модель аренды.' },
  { title:'Подключение объекта', text:'Согласуем правила, площадки бронирования и порядок работы. Данные об объекте остаются в одном контуре.' },
  { title:'Управление и результат', text:'Связываем бронирования, общение с гостями, заезды, уборку и финансовую сверку. Вы сохраняете контроль и право принимать решения.' },
] as const;
function Directions() {
  return <section id="directions" className="directions" aria-labelledby="directions-title">
    <h2 id="directions-title">Что хотите разобрать?</h2>
    <p>Начните с любой задачи. Примеры можно посмотреть без чата и регистрации.</p>
    <ol>{content.map((p:Product,i)=><li key={p.slug}>
      <Link href={p.slug==='remote-management'?'/ru/remote-management':'/ru/products/'+p.slug}>
        <span className="number" aria-hidden="true">0{i+1}</span>
        <span><strong>{p.problem}</strong><span className="detail">{p.summary}</span></span>
        <span className="direction-name">{p.title}<Arrow/></span>
      </Link>
    </li>)}</ol>
  </section>;
}
function Process({ detailed = false }: {detailed?:boolean}) {
  return <section className={detailed?'process detailed':'process compact'} id="process" aria-label="Единый процесс управления недвижимостью">
    <h2>{detailed?'От первого адреса до отчёта':'Одна система — от оценки адреса до управления'}</h2>
    {detailed ? <>
      <p className="process-lead">Все этапы связаны вокруг вашей недвижимости. Мария помогает начать работу с ASI; реальные подключения проверяем в пилоте.</p>
      <ol className="unified-stages">{stages.map(stage=><li key={stage.title}><div><strong>{stage.title}</strong><span>{stage.text}</span></div></li>)}</ol>
      <div className="strategy-note"><h3>Какой формат аренды выгоднее?</h3><p>Готовим сравнение посуточной, среднесрочной и долгосрочной аренды по конкретному объекту: спрос, загрузка, расходы и ожидаемая чистая прибыль. Вы сможете обсудить варианты с Марией. Расчёт — ориентир, а не гарантия дохода.</p></div>
      <p className="process-consult"><Link className="button" href="/#maria">Начать с Марии</Link></p>
    </> : <p className="process-lead">Оценка недвижимости, подключение, бронирования, работа с гостями и контроль результатов — части одного процесса. <Link className="small-link" href="/ru/about#process">Как работает ASI <Arrow/></Link></p>}
  </section>;
}
export function MariaNineHome() {
  return <Frame route="/"><div className="route home" id="about">
    <div className="hero"><h1>УПРАВЛЕНИЕ ЖИЛОЙ И КОММЕРЧЕСКОЙ НЕДВИЖИМОСТЬЮ</h1><div className="offer">БЕЗ ОТДЕЛЬНОГО ШТАТА БРОНИСТОВ, АДМИНИСТРАТОРОВ И УПРАВЛЯЮЩИХ</div></div>
    <section id="maria" className="intro" aria-label="Знакомство с Марией"><figure><Portrait/></figure>
      <div className="intro-copy"><div className="intro-title"><h2>Мария — ваш консультант ASI Global</h2></div>
        <p><strong>С Марией можно разговаривать естественно, как с Алисой.</strong> Её специализация — недвижимость и автоматизация бизнеса. Она поможет выбрать квартиру, разобрать бронь и пройти настройку. Собственник сам управляет объектом через ASI. Уборку, осмотр и ремонт выполняют люди на месте.</p>
        <p>Хотите разобраться самостоятельно? <a href="#directions" className="small-link">Читать о пяти продуктах и стоимости <Arrow/></a></p>
        <Talk/><div className="privacy"><svg aria-hidden="true" focusable="false" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><rect x="4" y="10" width="16" height="11" rx="2"/><path d="M7 10V7a5 5 0 0110 0v3M12 14v3"/></svg><span>Для знакомства с ASI достаточно общих сведений. Указывайте только данные, которыми готовы поделиться. Не сообщайте пароли, реквизиты карт и данные гостей. <Link href="/ru/privacy">Политика конфиденциальности</Link></span></div>
      </div>
    </section>
    <Directions/><section className="choices" id="residential" aria-label="Выберите свой вход"><h2>Жилая недвижимость</h2><div className="entrances" id="pilot-form">
      {entries.map((e,i)=><Link className="entrance" key={e.href} href={e.href} id={i===0?'special-offer':undefined} data-testid="audience-entry"><div className="entrance-copy"><h3>{e.title}</h3><span className="goto">Перейти <Arrow/></span></div>
        <img src={e.image} width="1100" height="619" alt={e.alt} decoding="async"/>
      </Link>)}
    </div></section>
    <Process/><div className="bottom-notes"><p><strong>ASI Commercial</strong> — управление коммерческой недвижимостью. Открываем следующим этапом.</p><p>Уже пользуетесь ASI? <a href={STR_OWNER_HREF}>Войдите в кабинет</a>.</p><p className="motto">ASI работает, человек создаёт.</p></div>
  </div></Frame>;
}
export function MariaNineAbout() {
  return <Frame route="/ru/about"><div className="route"><div className="spread about"><article className="copy"><div className="kicker">О нас</div><h1>ASI Global</h1>
    <p className="lead">ASI Global помогает собственникам и управляющим на всём пути работы с недвижимостью — от оценки адреса до повседневных операций и финансовых результатов.</p>
    <p className="about-text"><strong>Как это работает.</strong> Вы задаёте правила объекта, а ASI связывает повторяющиеся операции. На учебной квартире показываем, как бронирования, общение с гостями, заезды и уборка становятся единым процессом. Спорные вопросы остаются за вами.</p>
    <p className="about-text"><strong>С чего начать.</strong> Напишите Марии, если хотите понять возможности системы, оценить адрес или подготовиться к подключению. Индивидуальный расчёт и перенос карточки в кабинет пока готовятся.</p>
    <p className="about-text">Коммерческая недвижимость — следующее направление ASI Global.</p>

  </article><Profile greeting="Здравствуйте! Расскажите, какой недвижимостью вы управляете и на что уходит больше всего времени. Подскажу, с чего начать знакомство с ASI."/></div><Process detailed/></div></Frame>;
}
export function nineProductMetadata(slug: string): Metadata {
  const product = content.find(p=>p.slug===slug)!;
  const path = slug==='remote-management' ? '/ru/remote-management' : '/ru/products/'+slug;
  return {title:product.title+' — ASI Global', description:product.intro, alternates:{canonical:RU_PUBLIC_ORIGIN+path}};
}
export function MariaNineProduct({ slug }: {slug: string}) {
  const product = content.find(p=>p.slug===slug)!;
  const remote = slug==='remote-management';
  return <Frame route={remote?'/ru/remote-management':'/ru/products/'+slug}><div className="route"><div className="spread product"><article className="copy" id={slug==='location'?'location-check':undefined}>
    <div className="kicker">Работа с квартирой</div><h1>{product.title}</h1>
    <p className="lead">{product.intro}</p>
    <div className="story-links"><a className="button" href="#example">{product.example} <Arrow/></a>
      <a className="small-link" href="#questions">Частые вопросы</a>
      <a className="small-link" href="#terms">Стоимость и регистрация</a>
      <a className="small-link" href="#maria">Спросить Марию</a></div>
    <section className="difference"><h2>Чем отличается ASI</h2><p>{product.change}</p></section>
    {slug==='location' && <><p className="about-text" data-testid="location-reception">Сейчас можно изучить готовый отчёт. Индивидуальный анализ пока готовится. Планируем открывать его после подтверждения аккаунта.</p><Link className="small-link" href="/ru/location-report/sample/print">Посмотреть готовый пример отчёта <Arrow/></Link></>}
    <p className="about-text">На странице показана демонстрация. Подключение вашего объекта проверим отдельно.</p>
    <p className="about-text"><Link className="small-link" href="/ru/about#process">Весь процесс управления <Arrow/></Link></p>
  </article><Profile greeting={product.greeting} slug={slug}/></div>
  <section className="story-steps" aria-label="Как это работает">
    <h2>Как это работает</h2>
    <ol>{product.points.map(point=><li key={point}>{point}</li>)}</ol>
  </section>
  <MariaExample product={product}/>
  {remote && <div id="special-offer" className="audience-support"><p className="about-text">Условия пилота и тарифы зависят от вашего раздела.</p><Link className="small-link" href="/#residential">Выбрать свой вход и посмотреть условия <Arrow/></Link></div>}
  </div></Frame>;
}
export function MariaNineAudience({ audience }: { audience:'strigunov'|'owners' }) {
  const community = audience==='strigunov';
  return <Frame route={'/ru/'+audience}><div className="route audience">
    <Link href="/" className="back"><Arrow back/> Выбрать другой вход</Link>
    <Profile audience={community?'Участникам сообщества Ярослава Стригунова':'Собственникам и управляющим'} greeting={community?'Здравствуйте! Вы уже сдаёте жильё, управляете объектами или только ищете квартиру? Расскажите, с чего хотите начать. Можете написать интересующий адрес.':'Здравствуйте! Вы собственник, управляете чужими объектами или пока выбираете недвижимость? Расскажите о вашей задаче. Можете написать интересующий адрес.'}/>
    <div className="audience-support">
      <p>{community?'Участие в сообществе «Субарендатор» подтверждает администратор. Автоматическая проверка в Telegram пока не подключена.':'Перед подключением проверим, с каких площадок можно получать брони, как отправлять сообщения гостям и кому поручать уборку.'}</p>
      <p className="shared-note">Оба входа ведут в общий диалог Марии — голосом или текстом.</p>
      <details className="offers"><summary>Условия пилота и тарифы</summary>
        <p><strong>Подключение и настройка — 0 ₽.</strong> Время настройки не входит в бесплатный период.</p>
        <p><strong>14 дней бесплатно.</strong> Отсчёт начинается, когда объект готов и дата старта согласована с вами.</p>
        {community?<p><strong>Для подтверждённых участников — 1 000 ₽ за объект в месяц.</strong> Цена фиксируется на 12 месяцев с начала первого оплаченного периода.</p>:<p><strong>Предварительный тариф — 2 000 ₽ за объект в месяц.</strong> Окончательную стоимость согласуем с вами до оформления подписки.</p>}
        <p>Менеджер каналов входит в подписку без доплаты. Комиссии самих площадок оплачиваются отдельно.</p>
        <p>Платное продолжение — только с вашего отдельного согласия. Для автосписаний понадобятся подтверждение технической готовности и ваше отдельное разрешение.</p>
      </details><div className="actions-row"><Link className="button" href="/ru/early-access">Оставить заявку на пилот</Link><Link className="small-link" href={RU_CONNECT_HREF}>Перейти к настройке объекта</Link></div>
    </div>
  </div></Frame>;
}
