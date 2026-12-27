import Link from 'next/link';
import { RU_HOME_METADATA } from '@/config/ruHomeMetadata';
import {
  BrandHeadline,
  BrandPrimaryCta,
  BrandSection,
} from '@/components/brand';
import { ConnectCta, RU_CONNECT_HREF, RU_SPECIAL_OFFER_HREF } from '@/components/ru/ConnectCta';
import { RuComplianceFooter } from '@/components/ru/RuComplianceFooter';
import { MariaShowcase, StrProductCards, StrShowcaseHeader } from '@/components/ru/StrProductShowcase';
import { STR_DEMO_HREF, STR_PRODUCTS, STR_REMOTE_HREF, strProductHref } from '@/config/strProductShowcase';
import { RuCommunicationDemo } from '@/components/ru/RuCommunicationDemo';
import { RuCommercialTimeline } from '@/components/ru/RuCommercialTimeline';
import { StrCommercialOffer } from '@/components/ru/StrCommercialOffer';

export const metadata = RU_HOME_METADATA;

const LOCATION_CHECK_HREF = '/ru/location-analysis?mode=residential#location-check';
const LOCATION_SAMPLE_HREF = '/ru/location-report/sample';

const SECONDARY_CAPABILITY = {
  title: 'Деньги, уборка и доходность — в той же карточке',
  body: 'Финансовая сверка (ASI Finance), кабинет собственника (UnitWork) и аналитика (Performance) работают от одной карточки квартиры. В демонстрации показан полный расчёт к выплате на учебных данных — без имитации реального банковского перевода.',
} as const;

const CLIENT_STEPS = [
  { n: '1', title: 'Укажите менеджер каналов', body: 'Bnovo, RealtyCalendar или другой сервис. Если такого сервиса нет — поможем выбрать, с чего начать.' },
  { n: '2', title: 'Выберите площадки бронирования', body: 'Отметьте, где размещены ваши объекты. Мы проверим доступные способы подключения.' },
  { n: '3', title: 'Добавьте данные объекта', body: 'Правила дома, время заезда, Wi-Fi и инструкции для гостей. Всё сохраняется в вашем кабинете.' },
  { n: '4', title: 'Запуск и проверка', body: 'Проверяем работу на вашем объекте. Когда объект готов, вместе согласуем дату начала 14-дневного пилота.' },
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

export default function HomeRu() {
  return (
    <div className="font-sans bg-asi-ivory text-asi-navy antialiased">
      <StrShowcaseHeader primaryCta={{ href: RU_CONNECT_HREF, label: 'Подключиться' }} />
      <main>
        <section id="about" className="scroll-mt-24 bg-asi-ivory px-5 sm:px-8 pt-7 sm:pt-10 pb-8">
          <div className="mx-auto max-w-6xl text-center">
            <BrandHeadline as="h1" className="text-3xl sm:text-5xl lg:text-[3.25rem] !leading-[1.08]">Посуточная аренда без ручной рутины</BrandHeadline>
            <p className="mx-auto mt-3 max-w-3xl text-base sm:text-lg leading-relaxed text-asi-navy/75">Квартиры должны приносить деньги, а не забирать всё ваше время. ASI Global собирает выбор адреса, каналы продаж, общение с гостями, уборки и расчёты в одну систему. Вы ставите правила — рутину забирает ASI.</p>
            <div className="mt-6"><MariaShowcase /></div>
            <section id="residential" aria-labelledby="residential-title" className="mt-8 scroll-mt-24 text-left">
              <h2 id="residential-title" className="text-center font-serif text-2xl sm:text-3xl text-asi-navy">Четыре шага, с которых начинается порядок</h2>
              <p className="mx-auto mt-2 max-w-3xl text-center text-base leading-relaxed text-asi-navy/75">Одна карточка квартиры связывает четыре продукта. Посмотрите, как данные о брони помогают подготовить заезд и сверить оплату.</p>
              <div className="mt-5"><StrProductCards /></div>
              <p className="mt-4 text-center text-sm text-asi-navy/70">Все четыре продукта можно посмотреть прямо сейчас на учебной квартире «Нева · 01». На реальные объекты выходим в пилоте — после согласования и технической приёмки.</p>
              <div className="mt-5 flex flex-wrap justify-center gap-4">
                <a href={STR_DEMO_HREF} className="inline-flex min-h-11 items-center justify-center bg-asi-navy px-5 py-3 font-semibold text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-asi-gold">Пройти сквозную демонстрацию</a>
                <Link href="/ru/early-access" className="inline-flex min-h-11 items-center font-semibold underline underline-offset-4">Оставить заявку на пилот</Link>
              </div>
              <p className="mt-3 text-center text-sm text-asi-navy/70">Менеджер каналов уже включён в подписку без доплаты. Подключение и настройка — 0 ₽. Отдельные 14 дней бесплатной работы — только после готовности квартиры и согласованного старта.</p>
            </section>
            <section id="remote-management" className="mt-8 scroll-mt-24 border-t border-asi-border pt-5 text-left">
              <h2 className="font-serif text-xl text-asi-navy">Живите там, где хотите. Не продавайте дом ради переезда.</h2>
              <p className="mt-2 text-sm leading-relaxed text-asi-navy/75">Переезжаете или уезжаете надолго? Подготовьте квартиру к сдаче и управляйте ею удалённо, сохраняя возможность вернуться.</p>
              <Link href={STR_REMOTE_HREF} className="mt-2 inline-flex min-h-11 items-center text-sm font-semibold underline underline-offset-4">Удалённое управление недвижимостью →</Link>
            </section>
            <section id="commercial" className="mt-8 scroll-mt-24 border-t border-asi-border pt-5 text-left">
              <h2 className="font-serif text-xl text-asi-navy">Коммерческая недвижимость</h2>
              <p className="mt-2 text-sm leading-relaxed text-asi-navy/75">Подбор стрит-ритейла, оценка трафика, планировка и управление — отдельное направление ASI Commercial. Подключаем инструменты поэтапно.</p>
              <Link href="/ru/location-analysis?mode=commercial#location-check" className="mt-2 inline-flex min-h-11 items-center text-sm font-semibold underline underline-offset-4">Проверить коммерческий адрес →</Link>
            </section>
          </div>
        </section>

        <BrandSection variant="paper" id="connected-journey" className="scroll-mt-24 !py-10 sm:!py-14">
          <BrandHeadline className="text-2xl sm:text-4xl !leading-tight">Одна квартира. Три ночи. Вся работа как на ладони.</BrandHeadline>
          <p className="mt-4 max-w-3xl text-base text-asi-navy/70">Гость в учебном сценарии заплатил 3 600 ₽, а к выплате собственнику вышло 2 504 ₽. Посмотрите, как ASI проходит путь от оценки адреса до каждого рубля в отчёте:</p>
          <ol className="mt-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {[
              ['1. Адрес и карточка квартиры', 'location'],
              ['2. Бронь из канала продаж', 'channels'],
              ['3. Общение и инструкции гостю', 'guest'],
              ['4. Заезд, залог и выезд', 'booking'],
              ['5. Уборка и проверка готовности', 'cleaning'],
              ['6. ASI Finance: сверка с площадкой', 'finance'],
              ['7. UnitWork: понятный расчёт владельцу', 'owner'],
              ['8. Performance: загрузка и выручка', 'performance'],
            ].map(([label, section]) => (
              <li key={section} className="border-t-2 border-asi-gold bg-asi-ivory p-4">
                <a className="font-semibold underline underline-offset-4" href={`${STR_DEMO_HREF}#${section}`}>{label}</a>
              </li>
            ))}
          </ol>
          <p className="mt-5 text-sm text-asi-navy/70">В демонстрации показан учебный сценарий. Подключение реальных площадок, банка и вашей квартиры проверяем перед стартом пилота.</p>
          <div className="mt-6 flex flex-wrap items-center gap-4">
            <BrandPrimaryCta href={STR_DEMO_HREF}>Открыть демонстрацию</BrandPrimaryCta>
            <Link href="/ru/early-access" className="inline-flex min-h-11 items-center font-semibold underline underline-offset-4">Оставить заявку на пилот</Link>
          </div>
          <div className="mt-8 border-t border-asi-border pt-6">
            <h2 className="font-serif text-2xl text-asi-navy">{SECONDARY_CAPABILITY.title}</h2>
            <p className="mt-2 text-base text-asi-navy/70">{SECONDARY_CAPABILITY.body}</p>
          </div>
          <div className="mt-8 border-t border-asi-border pt-6">
            <h2 className="font-serif text-2xl text-asi-navy">Начните с одной квартиры</h2>
            <p className="mt-2 text-base text-asi-navy/70">Без оплаты на старте. Мы бесплатно подключаем и настраиваем объект. После согласования даты пилота у вас будет 14 дней, чтобы проверить работу ASI.</p>
            <a href={`/ru${RU_SPECIAL_OFFER_HREF}`} className="mt-3 inline-flex min-h-11 items-center font-semibold underline underline-offset-4">Посмотреть условия пилота и тарифы</a>
            <div className="mt-4"><ConnectCta href={RU_CONNECT_HREF} title="ПОДКЛЮЧИТЬСЯ" description="Уже подали заявку? Войдите или зарегистрируйтесь для настройки объекта." /></div>
          </div>

        </BrandSection>

        <details className="mx-auto max-w-6xl bg-asi-ivory px-5 sm:px-8">
          <summary className="cursor-pointer py-6 font-serif text-xl font-semibold">Как оценить локацию и расходы</summary>
          <div className="space-y-7 pb-8 leading-relaxed">
            <section id="coordination" className="scroll-mt-24">
              <h3 className="font-serif text-xl font-semibold">Больше объектов не обязательно означает больше чистой прибыли</h3>
              <p className="mt-2">Брони в одной вкладке, чаты с гостями в другой. С ростом команды больше времени уходит на согласования. Иногда это связывают с эффектом Рингельмана. Во время пилота сравните, сколько времени уходит на одну бронь до и после подключения.</p>
            </section>
            <section id="location-precheck" className="scroll-mt-24">
              <h3 className="font-serif text-xl font-semibold">Анализ локации до вложения денег</h3>
              <p className="mt-2">Сравните транспорт, окружение и похожие объекты рядом. Для оценки дохода понадобятся ваши цены, расходы и данные о загрузке.</p>
              <div className="flex flex-wrap gap-x-6">
                <Link href={LOCATION_CHECK_HREF} className="inline-flex min-h-11 items-center font-semibold underline underline-offset-4">Проверить локацию</Link>
                <Link href={LOCATION_SAMPLE_HREF} className="inline-flex min-h-11 items-center underline underline-offset-4">Пример отчёта</Link>
                <Link href="/ru/location-analysis" className="inline-flex min-h-11 items-center underline underline-offset-4">Как оцениваем адрес</Link>
              </div>
            </section>
          </div>
        </details>
        <div className="mx-auto max-w-6xl px-5 sm:px-8 pb-5">
            <div id="quick-connect-1" className="scroll-mt-24">
              <ConnectCta href={RU_CONNECT_HREF} title="ДОБАВИТЬ ОБЪЕКТ" description="Регистрация или вход, затем настройка объекта." />
            </div>
        </div>

        <details className="mx-auto max-w-6xl bg-asi-ivory px-5 sm:px-8">
          <summary className="cursor-pointer py-6 font-serif text-xl font-semibold">Четыре шага подключения</summary>
          <div className="pb-8 leading-relaxed">
            <section id="how-it-works" className="scroll-mt-24">
              <ol className="mt-4 grid gap-4 sm:grid-cols-2">
                {CLIENT_STEPS.map(step => (
                  <li key={step.n} className="border-t border-asi-border pt-3">
                    <h3 className="font-semibold"><span className="mr-3 text-asi-gold-text">{step.n}</span>{step.title}</h3>
                    <p className="mt-1 text-sm">{step.body}</p>
                  </li>
                ))}
              </ol>
              <div id="one-day-with-asi" className="mt-6 scroll-mt-24">
                <h3 className="font-serif text-xl font-semibold">Один день с ASI</h3>
                <p className="mt-2">Утром приходит бронь, днём гость спрашивает о парковке, вечером нужно подтвердить готовность к заезду. Рутинные операции показаны на учебной квартире. Вопросы, где нужно решение, ASI передаёт человеку.</p>
                <Link href="/ru/how-it-works#what-asi-does" className="inline-flex min-h-11 items-center underline underline-offset-4">Как устроена работа с гостями</Link>
              </div>
            </section>
          </div>
        </details>
        <div className="mx-auto max-w-6xl px-5 sm:px-8 pb-5">
            <div id="quick-connect-2" className="scroll-mt-24">
              <ConnectCta href={RU_CONNECT_HREF} title="ПРОДОЛЖИТЬ НАСТРОЙКУ" description="Войдите, чтобы указать площадки и правила дома." />
            </div>
        </div>

        <details className="mx-auto max-w-6xl bg-asi-ivory px-5 sm:px-8">
          <summary className="cursor-pointer py-6 font-serif text-xl font-semibold">Примеры диалогов и тестовое общение</summary>
          <div className="space-y-7 pb-8 leading-relaxed">
            <section id="automation-gap" className="scroll-mt-24">
              <h3 className="font-serif text-xl font-semibold">Почему обычных сервисов уже недостаточно</h3>
              <p className="mt-2">Даже с календарём приходится сверять изменения с уборкой и расчётами. Меньше повторяемой работы — цель пилота. Синхронизацию с каждой площадкой проверим отдельно.</p>
              <p id="automation-story-preview" className="mt-3 scroll-mt-24">
                <Link href="/ru/how-it-works#automation-history" className="inline-flex min-h-11 items-center underline underline-offset-4">История автоматизации →</Link>
              </p>
            </section>
            <section id="capabilities" className="scroll-mt-24">
              <h3 className="font-serif text-xl font-semibold">Как это выглядит на практике</h3>
              <ul className="flex flex-wrap gap-x-5 text-sm">
                {STR_PRODUCTS.map(product => <li key={product.slug}><Link className="inline-flex min-h-11 items-center underline underline-offset-4" href={strProductHref(product)}>{product.title}</Link></li>)}
              </ul>
              <p>Реальные ответы зависят от правил и данных конкретного объекта. ASI отвечает по памятке. Всё нестандартное передаёт вам.</p>
              <dl className="mt-4 space-y-3">
                {EXAMPLES.map(item => (
                  <div key={item.title}>
                    <dt className="font-semibold">{item.title}</dt>
                    <dd className="mt-1 text-sm">{item.guest} {item.asi}</dd>
                  </div>
                ))}
              </dl>
              <RuCommunicationDemo voiceEnabled={process.env.COMM_PUBLIC_VOICE_DEMO_ENABLED === '1'} />
              <div className="mt-4 flex flex-wrap gap-x-6">
                <Link href="/ru/capabilities" className="inline-flex min-h-11 items-center underline underline-offset-4">Посмотреть все технологии, вертикали и дорожную карту ASI Global</Link>
                <Link href="/ru/capabilities#roadmap" className="inline-flex min-h-11 items-center underline underline-offset-4">Что появится в следующих релизах</Link>
              </div>
            </section>
          </div>
        </details>

        <BrandSection variant="ivory" id="special-offer" className="scroll-mt-24 !py-12 sm:!py-16">
          <StrCommercialOffer><RuCommercialTimeline compact /></StrCommercialOffer>
        </BrandSection>

        <BrandSection variant="paper" id="pilot-form" className="scroll-mt-24 !py-7 sm:!py-16">
          <BrandHeadline className="text-2xl sm:text-5xl max-w-4xl !leading-tight">
            Начните с одного объекта
          </BrandHeadline>
          <p className="mt-5 max-w-3xl text-lg text-asi-navy/70 leading-relaxed">
            Для участия в пилоте оставьте заявку. Если вы уже зарегистрированы, перейдите к настройке объекта в кабинете.
          </p>
          <Link href="/ru/early-access" className="mt-4 inline-flex min-h-11 items-center font-semibold underline underline-offset-4">Оставить заявку на пилот</Link>
          <div className="mt-5">
            <ConnectCta
              href={RU_CONNECT_HREF}
              title="НАСТРОИТЬ ПЕРВЫЙ ОБЪЕКТ"
              description="Вход или регистрация, затем настройка объекта."
            />
          </div>
        </BrandSection>
        <p className="pb-10 text-center font-serif text-2xl text-asi-navy">АСИ работает, человек создаёт.</p>
      </main>

      <footer>
        <RuComplianceFooter tone="theme" variant="compact" />
      </footer>
    </div>
  );
}
