import Link from 'next/link';
import { RU_HOME_METADATA } from '@/config/ruHomeMetadata';
import {
  BrandCard,
  BrandEyebrow,
  BrandHeadline,
  BrandPrimaryCta,
  BrandSection,
  BrandShiro,
} from '@/components/brand';
import { ConnectCta, RU_CONNECT_HREF, RU_SPECIAL_OFFER_HREF } from '@/components/ru/ConnectCta';
import { RuComplianceFooter } from '@/components/ru/RuComplianceFooter';
import { RuPublicNavHeader } from '@/components/ru/RuPublicNavHeader';
import { OWNER_CONSOLE_RU_HREF } from '@/lib/owner-console/entry';

export const metadata = RU_HOME_METADATA;

const LOCATION_CHECK_HREF = '/ru/location-analysis?mode=residential#location-check';
const LOCATION_SAMPLE_HREF = '/ru/location-report/sample';

const HOME_NAV_LINKS = [
  { href: '/ru#residential', label: 'Жилая недвижимость' },
  { href: '/ru#commercial', label: 'Коммерческая недвижимость' },
  { href: '/ru/early-access', label: 'Пилот' },
  { href: `/ru${RU_SPECIAL_OFFER_HREF}`, label: 'Условия' },
] as const;

// Reuse the existing protected guest conversation as a top-level page.
// Never embed it while its frame-ancestors policy disallows embedding.
const MARIA_CONVERSATION_HREF = 'https://app.asi-global.ru/julia-v8/guest';

const PLATFORM_PRIORITIES = [
  {
    title: 'Анализ локации',
    badge: 'Работает сейчас',
    badgeTone: 'working' as const,
    body: 'Оцените адрес до вложений: спрос, окружение, конкуренты и риски. Удобно начинающим предпринимателям и действующим арендодателям.',
    href: LOCATION_CHECK_HREF,
    cta: 'Проверить локацию',
  },
  {
    title: 'Коммуникации с гостями',
    badge: 'Пилот',
    badgeTone: 'working' as const,
    body: 'ASI отвечает на типовые вопросы по данным объекта и передаёт человеку ситуации, где нужно решение. Это не отдельный чат-бот, а часть единой системы ведения объекта.',
    href: RU_CONNECT_HREF,
    cta: 'Подключить объект',
  },
  {
    title: 'Управление бронированиями',
    badge: 'Тестируем · расширяем',
    badgeTone: 'pilot' as const,
    body: 'Координация календаря и статусов бронирований в связке с менеджером каналов — Bnovo, RealtyCalendar и другими сервисами. Автоматические изменения цен на площадках — направление развития.',
    href: '/ru/capabilities#roadmap',
    cta: 'Дорожная карта',
  },
  {
    title: 'Менеджер каналов ASI',
    badge: 'В разработке',
    badgeTone: 'pilot' as const,
    body: 'Собственный менеджер каналов планируется в подписке без отдельной платы; пока не заменяет Bnovo и RealtyCalendar.',
    href: '/ru/capabilities#roadmap',
    cta: 'Дорожная карта',
  },
] as const;

const ONE_DAY_WITH_ASI = [
  {
    time: 'Утро',
    title: 'Новая бронь и контекст объекта',
    status: 'Тестируем',
    body: 'Система подтягивает данные объекта и готовит сценарии общения. Вы видите статус в личном кабинете.',
    surface: 'Личный кабинет · подключение объекта',
    surfaceHref: RU_CONNECT_HREF,
  },
  {
    time: 'День',
    title: 'Типовые вопросы гостей',
    status: 'Пилот',
    body: 'Wi-Fi, парковка, заезд и правила — ASI отвечает по памятке. Нестандартные просьбы уходят человеку.',
    surface: 'Пилот коммуникаций',
    surfaceHref: '/ru/how-it-works#what-asi-does',
  },
  {
    time: 'Перед заездом',
    title: 'Проверка локации и доходности',
    status: 'Работает',
    body: 'Сравните потенциал адреса до покупки или перед масштабированием — отдельный публичный модуль ASI.',
    surface: 'Экран анализа локации',
    surfaceHref: LOCATION_CHECK_HREF,
  },
  {
    time: 'Вечер',
    title: 'Рекомендации по цене и каналам',
    status: 'Следующие релизы',
    body: 'Подсказки по цене и синхронизация объявлений — направления продукта, не обещаем как готовую часть пилота.',
    surface: 'Фрагмент дорожной карты',
    surfaceHref: '/ru/capabilities#roadmap',
  },
] as const;

const SECONDARY_CAPABILITY = {
  title: 'Личный кабинет',
  body: 'В одном месте видны данные объекта и статус пилота.',
} as const;

const CLIENT_STEPS = [
  { n: '1', title: 'Укажите менеджер каналов', body: 'Bnovo, RealtyCalendar или другой сервис. Если такого сервиса нет — поможем выбрать, с чего начать.' },
  { n: '2', title: 'Выберите площадки бронирования', body: 'Отметьте, где размещены ваши объекты. Мы проверим доступные способы подключения.' },
  { n: '3', title: 'Добавьте данные объекта', body: 'Правила дома, время заезда, Wi-Fi и инструкции для гостей. Всё сохраняется в вашем кабинете.' },
  { n: '4', title: 'Запуск и проверка', body: 'Проверяем работу на вашем объекте. 14 бесплатных дней начинаются только после полной готовности.' },
] as const;

const EXAMPLES = [
  {
    title: 'Типовой вопрос → Ответ по данным объекта',
    guest: '«Здравствуйте! Где можно оставить машину и как подключиться к Wi-Fi?»',
    asi: '«Для этого объекта парковка бесплатная во дворе. Данные для подключения к Wi-Fi есть в инструкции по заезду.»',
  },
  {
    title: 'Данные для заезда → Проверка готовности',
    guest: '«Мы уже приехали. Можно получить инструкции для заезда?»',
    asi: '«Проверяю готовность объекта. Как только необходимые условия будут подтверждены, инструкции для заезда станут доступны.»',
  },
  {
    title: 'Нестандартная просьба → Передача человеку',
    guest: '«Можно завтра выехать на три часа позже? Мы готовы доплатить.»',
    asi: '«Поздний выезд нужно согласовать. Передаю вашу просьбу управляющему.»',
  },
] as const;

function OneDayStatusBadge({ status }: { status: string }) {
  const tone =
    status === 'Работает'
      ? 'bg-emerald-50 text-emerald-900 border-emerald-200'
      : status === 'Следующие релизы'
        ? 'bg-asi-ivory text-asi-navy/70 border-asi-border'
        : 'bg-amber-50 text-amber-950 border-amber-200';
  return (
    <span
      className={`inline-block rounded-full border px-2.5 py-0.5 text-[11px] font-semibold uppercase tracking-wide ${tone}`}
    >
      {status}
    </span>
  );
}

function PriorityBadge({
  label,
  tone,
}: {
  label: string;
  tone: 'working' | 'pilot';
}) {
  const classes =
    tone === 'working'
      ? 'bg-emerald-50 text-emerald-900 border-emerald-200'
      : 'bg-amber-50 text-amber-950 border-amber-200';
  return (
    <span className={`inline-block rounded-full border px-2.5 py-0.5 text-[11px] font-semibold uppercase tracking-wide ${classes}`}>
      {label}
    </span>
  );
}

export default function HomeRu() {
  return (
    <div className="font-sans bg-asi-ivory text-asi-navy antialiased">
      <RuPublicNavHeader
        density="landing"
        brandLabel="ASI Global"
        showContacts={false}
        showLogin={false}
        mainLinks={HOME_NAV_LINKS}
        primaryCta={{ href: OWNER_CONSOLE_RU_HREF, label: 'Войти / подключить' }}
      />

      <main>
        {/* 1. Two property directions, one virtual representative. */}
        <section className="bg-asi-ivory px-5 sm:px-8 pt-7 sm:pt-12 pb-9 sm:pb-12">
          <div className="mx-auto max-w-6xl grid gap-8 lg:grid-cols-[1fr,0.95fr] lg:items-start lg:gap-12">
            <div className="min-w-0">
              <BrandHeadline as="h1" className="text-[2.25rem] sm:text-5xl lg:text-[3.25rem] !leading-[1.08]">
                Сквозное управление недвижимостью
              </BrandHeadline>
              <p className="mt-4 text-base sm:text-lg text-asi-navy/75 leading-relaxed">
                ASI Global — жилая и коммерческая недвижимость. Доступные функции подключаем поэтапно.
              </p>
              <div className="mt-7 space-y-5">
                <section id="residential" className="scroll-mt-24 border-t border-asi-border pt-5">
                  <h2 className="font-serif text-2xl sm:text-3xl text-asi-navy">Жилая недвижимость</h2>
                  <p className="mt-2 text-base leading-relaxed text-asi-navy/75">
                    Анализ локации, общение с гостями и управление бронированиями.
                    Собственный менеджер каналов — в разработке, без отдельной платы в подписке.
                  </p>
                  <Link href={LOCATION_CHECK_HREF} className="mt-2 inline-flex min-h-11 items-center text-sm font-semibold underline underline-offset-4">Оценить локацию</Link>
                </section>
                <section id="commercial" className="scroll-mt-24 border-t border-asi-border pt-5">
                  <h2 className="font-serif text-2xl sm:text-3xl text-asi-navy">Коммерческая недвижимость</h2>
                  <p className="mt-2 text-base leading-relaxed text-asi-navy/75">
                    Подбор, оценка, аренда и управление объектами — направление развития ASI Commercial. Доступные сервисы подключаем поэтапно.
                  </p>
                  <Link href="/ru/location-analysis?mode=commercial#location-check" className="mt-2 inline-flex min-h-11 items-center text-sm font-semibold underline underline-offset-4">Оценить коммерческий объект</Link>
                </section>
              </div>
            </div>
            <section id="maria" aria-labelledby="maria-title" className="min-w-0 border border-asi-border bg-asi-paper p-4 sm:p-5 shadow-sm">
              <picture>
                <source media="(max-width: 640px)" srcSet="/brand/asi-global-maria-mobile.webp" />
                <img src="/brand/asi-global-maria.webp" alt="Мария — виртуальный представитель ASI Global" width={1200} height={900} className="block h-auto w-full rounded-sm" />
              </picture>
              <div className="mt-5 text-center">
                <h2 id="maria-title" className="font-serif text-2xl sm:text-3xl text-asi-navy">Мария</h2>
                <p className="mt-2 text-base text-asi-navy/75">
                  Виртуальный представитель ASI Global. Живой голосовой диалог проходит финальную проверку.
                </p>
                <a href={MARIA_CONVERSATION_HREF} data-testid="maria-conversation" className="mx-auto mt-4 flex min-h-11 w-fit flex-col items-center gap-2 font-semibold text-asi-navy focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-asi-gold">
                  <span className="grid h-16 w-16 place-items-center rounded-full bg-asi-gold text-white">
                    <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true"><rect x="9" y="2" width="6" height="13" rx="3"/><path d="M5 10v2a7 7 0 0 0 14 0v-2M12 19v3M9 22h6"/></svg>
                  </span>
                  Открыть демо-интерфейс Марии
                </a>
                <Link href="/ru/early-access" className="mt-3 inline-flex min-h-11 items-center text-sm underline underline-offset-4">Подключить объект</Link>
                <p className="mt-1 text-sm text-asi-navy/70">Без оплаты на старте.</p>
              </div>
            </section>
          </div>
        </section>

        <details className="bg-asi-ivory">
          <summary className="mx-auto max-w-6xl cursor-pointer px-5 py-5 text-base font-semibold sm:px-8">Подробнее о посуточной аренде и условиях пилота</summary>
        {/* 2. Масштабирование */}
        <BrandSection variant="ivory" id="coordination" className="scroll-mt-24 !pt-4 sm:!pt-5 !pb-6 sm:!pb-12">
          <BrandEyebrow>Масштабирование</BrandEyebrow>
          <BrandHeadline className="text-2xl sm:text-5xl max-w-4xl !leading-tight">
            Больше объектов не обязательно означает больше чистой прибыли
          </BrandHeadline>
          <p className="mt-6 max-w-3xl text-base sm:text-lg text-asi-navy/70 leading-relaxed">
            Бытует мнение, что для роста бизнеса нужно просто набирать новые объекты. Но на практике выручка растёт, а чистая прибыль часто падает или вовсе уходит в минус.
          </p>
          <p className="mt-4 max-w-3xl text-base sm:text-lg text-asi-navy/70 leading-relaxed">
            Это классическая «ловушка масштаба», связанная с <strong>эффектом Рингельмана</strong>: чем больше людей появляется в команде (администраторы, менеджеры, координаторы), тем ниже реальная продуктивность каждого сотрудника и тем больше денег уходит на управление ими. По этой причине даже крупные отельные сети часто работают на ничтожной марже, расходуя всю прибыль на содержание раздутого штата.
          </p>
          <p className="mt-4 max-w-3xl text-base sm:text-lg text-asi-navy/70 leading-relaxed">
            <strong>Как это решает ASI:</strong> Вам не нужно расширять штат с каждым новым объектом. ASI помогает сократить повторяемые операции; эффект зависит от объекта и состава подключённых функций.
          </p>
          <div className="mt-8 grid gap-5 sm:grid-cols-2 max-w-4xl">
            <div className="border-l-2 border-asi-gold pl-5 py-1">
              <p className="font-serif text-2xl sm:text-3xl leading-tight text-asi-navy">Меньше повторяемой работы</p>
            </div>
            <div className="border-l-2 border-asi-gold pl-5 py-1">
              <p className="font-serif text-2xl sm:text-3xl leading-tight text-asi-navy">Управление несколькими объектами</p>
            </div>
          </div>
        </BrandSection>

        {/* 2b. Анализ локации */}
        <BrandSection variant="paper" id="location-precheck" className="scroll-mt-24 !py-7 sm:!py-16">
          <BrandEyebrow>До вложений</BrandEyebrow>
          <BrandHeadline className="text-2xl sm:text-5xl max-w-4xl !leading-tight">
            Анализ локации до вложения денег
          </BrandHeadline>
          <p className="mt-6 max-w-3xl text-base sm:text-lg text-asi-navy/70 leading-relaxed">
            Инструмент предварительной оценки объекта для начинающих и действующих предпринимателей. Проверьте
            адрес на публичной странице — без дублирования аналитического модуля в других разделах сайта.
          </p>
          <div className="mt-10 grid gap-8 lg:grid-cols-[1.1fr,0.9fr]">
            <div>
              <BrandPrimaryCta href={LOCATION_CHECK_HREF}>Проверить локацию</BrandPrimaryCta>
              <p className="mt-4 text-sm text-asi-navy/60 leading-relaxed max-w-xl">
                Используется тот же модуль, что и на{' '}
                <Link href="/ru/location-analysis" className="underline underline-offset-2">
                  /ru/location-analysis
                </Link>
                . Подробный платный отчёт — в личном кабинете после входа.
              </p>
            </div>
            <aside className="border border-asi-border bg-asi-ivory p-6 sm:p-7">
              <p className="text-[10px] font-sans font-semibold uppercase tracking-[0.18em] text-asi-gold-text">
                Пример экрана отчёта
              </p>
              <p className="mt-3 font-serif text-xl text-asi-navy leading-snug">
                Посмотрите демонстрационный формат полного отчёта по локации.
              </p>
              <Link
                href={LOCATION_SAMPLE_HREF}
                className="mt-5 inline-flex text-sm font-semibold text-asi-navy underline underline-offset-2"
              >
                Открыть пример отчёта →
              </Link>
            </aside>
          </div>
        </BrandSection>

        <BrandSection variant="ivory" id="automation-story-preview" className="scroll-mt-24 !py-7 sm:!py-12">
          <div className="flex items-start gap-5">
            <BrandShiro size={64} />
            <div>
              <BrandHeadline className="text-2xl sm:text-3xl !leading-tight">АСИ работает, человек создаёт</BrandHeadline>
              <p className="mt-3 text-base text-asi-navy/70 leading-relaxed">Цель ASI Global — объединять рабочие процессы и передавать повторяющиеся действия системе.</p>
              <Link href="/ru/how-it-works" className="mt-4 inline-flex text-sm font-semibold underline underline-offset-4">Как это работает</Link>
            </div>
          </div>
        </BrandSection>

        {/* 3. Первая CTA-плашка */}
        <section id="quick-connect-1" className="bg-asi-ivory px-5 sm:px-8 pb-12 sm:pb-14">
          <div className="max-w-6xl mx-auto">
            <ConnectCta
              href={RU_CONNECT_HREF}
              title="ПОПРОБОВАТЬ НА ОДНОМ ОБЪЕКТЕ"
              description="Вход или регистрация, затем настройка. На старте — 0 ₽."
            />
          </div>
        </section>

        {/* 4. Четыре шага запуска */}
        <BrandSection variant="paper" id="how-it-works" className="scroll-mt-24 !py-7 sm:!py-16">
          <BrandEyebrow>Подключение</BrandEyebrow>
          <BrandHeadline className="text-2xl sm:text-5xl max-w-4xl !leading-tight">
            Четыре шага — и можно запускать пилот
          </BrandHeadline>
          <ol className="mt-6 sm:mt-10 grid gap-5 sm:gap-8 sm:grid-cols-2 lg:grid-cols-4">
            {CLIENT_STEPS.map((step) => (
              <li key={step.n} className="border-t-2 border-asi-gold pt-5">
                <span className="font-serif text-3xl sm:text-6xl lg:text-7xl leading-none text-asi-gold-text" aria-hidden="true">{step.n}</span>
                <h3 className="mt-2 sm:mt-4 text-lg sm:text-2xl font-semibold leading-tight">{step.title}</h3>
                <p className="mt-3 text-base text-asi-navy/70 leading-relaxed">{step.body}</p>
              </li>
            ))}
          </ol>

          <div id="one-day-with-asi" className="mt-16 sm:mt-20 border-t border-asi-border pt-12 sm:pt-14">
            <BrandEyebrow>Демонстрация</BrandEyebrow>
            <BrandHeadline className="text-2xl sm:text-4xl max-w-3xl !leading-tight">
              Один день с ASI
            </BrandHeadline>
            <p className="mt-5 max-w-2xl text-base text-asi-navy/65 leading-relaxed">
              Описательная схема рабочего дня: что уже работает на объекте, что в тестовом режиме и что
              запланировано в следующих релизах. Ссылки ведут на реальные экраны продукта.
            </p>
            <ol className="mt-10 space-y-0 border border-asi-border divide-y divide-asi-border">
              {ONE_DAY_WITH_ASI.map((step) => (
                <li key={step.title} className="grid gap-4 bg-asi-paper p-6 sm:p-7 sm:grid-cols-[8rem,1fr,11rem] sm:items-start">
                  <p className="text-sm font-semibold uppercase tracking-[0.14em] text-asi-gold-text">{step.time}</p>
                  <div>
                    <OneDayStatusBadge status={step.status} />
                    <h3 className="mt-2 font-serif text-xl text-asi-navy leading-snug">{step.title}</h3>
                    <p className="mt-2 text-sm text-asi-navy/70 leading-relaxed">{step.body}</p>
                  </div>
                  <Link
                    href={step.surfaceHref}
                    className="text-sm font-semibold text-asi-navy underline underline-offset-2 decoration-asi-border hover:decoration-asi-navy"
                  >
                    {step.surface} →
                  </Link>
                </li>
              ))}
            </ol>
          </div>
        </BrandSection>

        {/* 5. Вторая CTA-плашка */}
        <section id="quick-connect-2" className="bg-asi-paper px-5 sm:px-8 pb-12 sm:pb-14">
          <div className="max-w-6xl mx-auto">
            <ConnectCta
              href={RU_CONNECT_HREF}
              title="ПЕРЕЙТИ К ПОДКЛЮЧЕНИЮ"
              description="Четыре шага — и объект готов к 14-дневному пилоту."
            />
          </div>
        </section>

        {/* 6. Почему обычных сервисов недостаточно */}
        <BrandSection variant="ivory" id="automation-gap" className="scroll-mt-24 !py-7 sm:!py-16">
          <BrandEyebrow>Существующая автоматизация</BrandEyebrow>
          <BrandHeadline className="text-2xl sm:text-5xl max-w-4xl !leading-tight">
            Почему обычных сервисов уже недостаточно
          </BrandHeadline>
          <p className="mt-6 max-w-3xl text-base sm:text-lg text-asi-navy/70 leading-relaxed">
            Рынок посуточной аренды уже хорошо автоматизирован. Есть сильные менеджеры каналов, календари и системы учёта — и они хорошо решают свои задачи. Но каждый сервис закрывает только свой участок работы.
          </p>
          <ul className="mt-8 grid gap-5 sm:grid-cols-3 text-base sm:text-lg text-asi-navy/75 leading-relaxed">
            <li className="border-t border-asi-gold pt-4"><strong className="block text-asi-navy">Менеджер каналов</strong>Держит бронирования и календарь, но не ведёт всю операционную цепочку.</li>
            <li className="border-t border-asi-gold pt-4"><strong className="block text-asi-navy">Бот</strong>Отвечает в чате, но сам по себе не проверяет готовность объекта и не координирует остальные сервисы.</li>
            <li className="border-t border-asi-gold pt-4"><strong className="block text-asi-navy">ASI</strong>Связывает действия между сервисами и ведёт повторяемую работу объекта как единый процесс.</li>
          </ul>
        </BrandSection>

        {/* 7. Что ASI делает сегодня + примеры */}
        <BrandSection variant="paper" id="capabilities" className="scroll-mt-24 !py-7 sm:!py-16">
          <BrandEyebrow>Что ASI делает сегодня</BrandEyebrow>
          <BrandHeadline className="text-2xl sm:text-5xl max-w-4xl !leading-tight">
            Четыре направления
          </BrandHeadline>
          <p className="mt-6 max-w-3xl text-base sm:text-lg text-asi-navy/70 leading-relaxed">
            Сначала — оценка локации и коммуникации с гостями. Управление бронированиями развивается в связке с вашим
            менеджером каналов. Цель — автоматизировать повторяемую работу объекта. Вы подключаетесь там, где нужно
            нестандартное решение.
          </p>
          <div className="mt-10 grid gap-6 sm:grid-cols-2">
            {PLATFORM_PRIORITIES.map((group) => (
              <BrandCard key={group.title} className="p-7 sm:p-8 flex flex-col">
                <PriorityBadge label={group.badge} tone={group.badgeTone} />
                <h3 className="mt-4 font-serif text-2xl text-asi-navy leading-snug">{group.title}</h3>
                <p className="mt-3 flex-1 text-base text-asi-navy/70 leading-relaxed">{group.body}</p>
                <Link
                  href={group.href}
                  className="mt-5 text-sm font-semibold text-asi-navy underline underline-offset-2"
                >
                  {group.cta} →
                </Link>
              </BrandCard>
            ))}
          </div>
          <div className="mt-6 max-w-xl border-t border-asi-border pt-6">
            <h3 className="font-serif text-2xl text-asi-navy">{SECONDARY_CAPABILITY.title}</h3>
            <p className="mt-2 text-base text-asi-navy/65 leading-relaxed">{SECONDARY_CAPABILITY.body}</p>
          </div>

          <Link
            href="/ru/capabilities"
            className="group mt-8 flex max-w-4xl items-center justify-between gap-6 border-y border-asi-gold/60 py-5 text-base sm:text-lg font-semibold text-asi-navy transition-colors hover:border-asi-gold focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-asi-gold"
          >
            <span>Посмотреть все технологии, вертикали и дорожную карту ASI Global</span>
            <span className="shrink-0 text-2xl font-normal transition-transform group-hover:translate-x-1" aria-hidden="true">
              →
            </span>
          </Link>

          <div className="mt-14 sm:mt-16 border-t border-asi-border pt-10 sm:pt-12">
            <BrandHeadline className="text-2xl sm:text-5xl max-w-4xl !leading-tight">
              Как это выглядит на практике
            </BrandHeadline>
            <p className="mt-5 max-w-2xl text-sm text-asi-navy/60 leading-relaxed">
              Примеры показывают логику работы системы. Реальные ответы зависят от правил и данных конкретного объекта.
            </p>
            <div className="mt-10 grid gap-px bg-asi-border border border-asi-border lg:grid-cols-3">
              {EXAMPLES.map((example) => (
                <div key={example.title} className="bg-asi-paper p-7 sm:p-8">
                  <h3 className="font-serif text-2xl text-asi-navy leading-snug">{example.title}</h3>
                  <div className="mt-6 space-y-5">
                    <div>
                      <p className="text-sm font-sans font-semibold uppercase tracking-[0.18em] text-asi-gold-text">Гость</p>
                      <p className="mt-2 text-base text-asi-navy/75 leading-relaxed">{example.guest}</p>
                    </div>
                    <div>
                      <p className="text-sm font-sans font-semibold uppercase tracking-[0.18em] text-asi-gold-text">ASI</p>
                      <p className="mt-2 text-base text-asi-navy/75 leading-relaxed">{example.asi}</p>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </BrandSection>

        {/* 8. Специальные условия */}
        <BrandSection variant="ivory" id="special-offer" className="scroll-mt-24 !py-12 sm:!py-16">
          <BrandEyebrow>Специальные условия</BrandEyebrow>
          <BrandHeadline className="text-3xl sm:text-5xl max-w-4xl !leading-tight">
            Условия для сообщества Ярослава Стригунова
          </BrandHeadline>
          <p className="mt-6 max-w-3xl text-base sm:text-lg text-asi-navy/70 leading-relaxed">
            Сначала подключаем и настраиваем объект, затем даём 14 дней полноценного теста. Оплата начинается только если вы решаете продолжить.
          </p>
          <div className="mt-10 grid gap-px border border-asi-border bg-asi-border sm:grid-cols-2 lg:grid-cols-4">
            <div className="bg-asi-paper p-6">
              <p className="text-xs font-semibold uppercase tracking-[0.16em] text-asi-gold-text">Настройка</p>
              <p className="mt-3 font-serif text-3xl text-asi-navy">0 ₽</p>
              <p className="mt-3 text-sm leading-relaxed text-asi-navy/65">Подключение и настройка объекта без оплаты.</p>
            </div>
            <div className="bg-asi-paper p-6">
              <p className="text-xs font-semibold uppercase tracking-[0.16em] text-asi-gold-text">Пилот</p>
              <p className="mt-3 font-serif text-3xl text-asi-navy">14 дней</p>
              <p className="mt-3 text-sm leading-relaxed text-asi-navy/65">Бесплатный тест начинается после полной готовности объекта.</p>
            </div>
            <div className="bg-asi-paper p-6">
              <p className="text-xs font-semibold uppercase tracking-[0.16em] text-asi-gold-text">После пилота</p>
              <p className="mt-3 font-serif text-3xl text-asi-navy">1 000 ₽/объект</p>
              <p className="mt-3 text-sm leading-relaxed text-asi-navy/65">Только если вы решаете продолжить работу с ASI.</p>
            </div>
            <div className="bg-asi-paper p-6">
              <p className="text-xs font-semibold uppercase tracking-[0.16em] text-asi-gold-text">Фиксация цены</p>
              <p className="mt-3 font-serif text-3xl text-asi-navy">12 месяцев</p>
              <p className="mt-3 text-sm leading-relaxed text-asi-navy/65">Цена 1 000 ₽ за объект фиксируется на 12 месяцев.</p>
            </div>
          </div>
          <p className="mt-5 text-sm text-asi-navy/60">Никакого автоматического перехода на оплату.</p>
        </BrandSection>

        {/* 9. Финальный CTA */}
        <BrandSection variant="paper" id="pilot-form" className="scroll-mt-24 !py-7 sm:!py-16">
          <BrandHeadline className="text-2xl sm:text-5xl max-w-4xl !leading-tight">
            Начните с одного объекта
          </BrandHeadline>
          <p className="mt-5 max-w-3xl text-lg text-asi-navy/70 leading-relaxed">
            Создайте кабинет, укажите ваши сервисы и добавьте данные. Мы поможем подготовить объект к запуску.
          </p>
          <div className="mt-8">
            <ConnectCta
              href={RU_CONNECT_HREF}
              title="НАСТРОИТЬ ПЕРВЫЙ ОБЪЕКТ"
              description="Вход или регистрация, затем настройка объекта."
            />
          </div>
        </BrandSection>
        </details>
      </main>

      <footer>
        <RuComplianceFooter tone="theme" variant="compact" />
      </footer>
    </div>
  );
}
