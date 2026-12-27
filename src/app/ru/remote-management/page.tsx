import Link from 'next/link';
import type { Metadata } from 'next';
import { BrandHeadline, BrandPrimaryCta, BrandSection } from '@/components/brand';
import { RuComplianceFooter } from '@/components/ru/RuComplianceFooter';
import { MariaShowcase, StrProductCards, StrShowcaseHeader } from '@/components/ru/StrProductShowcase';
import { RuCommercialTimeline } from '@/components/ru/RuCommercialTimeline';
import { StrCommercialOffer } from '@/components/ru/StrCommercialOffer';
import { RU_PUBLIC_ORIGIN } from '@/config/publicOrigins';
import { MARIA_CONVERSATION_HREF, STR_DEMO_HREF, STR_REMOTE_HREF } from '@/config/strProductShowcase';

export const metadata: Metadata = {
  title: 'Удалённое управление недвижимостью — ASI Global',
  description: 'Переезжайте, путешествуйте и сохраняйте квартиру: подключение, управление арендой, обслуживание и финансовый контроль с ASI Global.',
  alternates: { canonical: `${RU_PUBLIC_ORIGIN}${STR_REMOTE_HREF}` },
};

const AUDIENCES = [
  ['Планируете переезд', 'Не спешите продавать квартиру на эмоциях. Подготовьте её к сдаче ещё до отъезда: оценим потенциал адреса, согласуем каналы продаж, правила заселения и работу исполнителей на месте.'],
  ['Уже живёте за границей', 'Не превращайте родственников и друзей в диспетчеров. Соберите бронирования, задачи и отчётность по квартире в одном кабинете.'],
  ['Уезжаете на время', 'Командировка, зимовка, путешествие или несколько месяцев в другом городе — согласуйте периоды сдачи с собственными планами.'],
  ['Живёте в другом городе', 'Управляйте одним или несколькими объектами удалённо. Следите за каждой квартирой, не собирая данные из разных чатов.'],
] as const;

const JOURNEY = [
  ['До отъезда', 'Проверяем потенциал адреса, согласуем условия сдачи, периоды доступности, инструкции для гостей и полномочия исполнителей на месте.'],
  ['Пока вас нет', 'В учебном сценарии связаны каналы продаж, календарь, переписка, заселение, выезд и проверка уборки. Совместную работу этих функций на вашем объекте проверим в пилоте.'],
  ['Когда захотите вернуться', 'Заранее согласуйте даты, когда квартира понадобится вам самим. При планировании учитываем уже подтверждённые бронирования и обязательства перед гостями.'],
] as const;

export default function RemoteManagementPage() {
  return (
    <div className="font-sans bg-asi-ivory text-asi-navy antialiased">
      <StrShowcaseHeader />
      <main>
        <BrandSection variant="ivory" className="!py-8 sm:!py-14">
          <Link href="/" className="text-sm font-semibold underline underline-offset-4">← ASI Global</Link>
          <div className="mt-6 grid items-start gap-8 lg:grid-cols-[1.05fr,0.95fr]">
            <div className="min-w-0">
              <BrandHeadline as="h1" className="text-3xl sm:text-5xl !leading-tight">Живите там, где хотите. Не продавайте дом ради переезда.</BrandHeadline>
              <p className="mt-4 text-base sm:text-lg leading-relaxed text-asi-navy/75">Переезжаете за границу, уезжаете на зимовку или живёте в другом городе? Не сжигайте мосты и не лишайте себя запасного аэродрома. Подготовьте квартиру к удалённой сдаче: сохраните дом и возможность получать доход от аренды в ваше отсутствие.</p>
              <p className="mt-4 text-base leading-relaxed text-asi-navy/75">ASI Global объединяет анализ локации, собственный менеджер каналов, бронирования, общение с гостями, клининг и финансовый контроль в одном кабинете. Управляйте объектом с телефона, где бы вы ни находились.</p>
              <div className="mt-6 flex flex-wrap items-center gap-4">
                <BrandPrimaryCta href="/ru/early-access">Оставить заявку на пилот</BrandPrimaryCta>
                <a href={`${STR_DEMO_HREF}#owner`} className="inline-flex min-h-11 items-center font-semibold underline underline-offset-4">Посмотреть демо-кабинет собственника</a>
              </div>
              <p className="mt-4 text-sm text-asi-navy/70">Сквозную цепочку показываем на учебной квартире. Реальные интеграции и готовность каждой функции проверяем при подключении объекта.</p>
            </div>
            <MariaShowcase question="Мария, как организовать сдачу моей квартиры, если я живу в другом городе или за границей?" />
          </div>
        </BrandSection>
        <BrandSection variant="paper" className="!py-8 sm:!py-12">
          <BrandHeadline className="text-2xl sm:text-4xl">Для тех, кто хочет сохранить свободу выбора</BrandHeadline>
          <div className="mt-6 grid gap-3 sm:grid-cols-2">
            {AUDIENCES.map(([title, body]) => (
              <article key={title} className="border border-asi-border bg-asi-ivory p-5 sm:p-6">
                <h3 className="font-serif text-xl font-semibold">{title}</h3>
                <p className="mt-2 text-base leading-relaxed text-asi-navy/75">{body}</p>
              </article>
            ))}
          </div>
          <h2 className="mt-10 font-serif text-2xl sm:text-3xl font-semibold">От первой брони до вашего возвращения</h2>
          <ol className="mt-5 grid gap-4 md:grid-cols-3">
            {JOURNEY.map(([title, body]) => (
              <li key={title} className="border-t-2 border-asi-gold pt-4">
                <h3 className="font-serif text-xl font-semibold">{title}</h3>
                <p className="mt-2 text-base leading-relaxed text-asi-navy/75">{body}</p>
              </li>
            ))}
          </ol>
        </BrandSection>
        <BrandSection variant="ivory" className="!py-8 sm:!py-12">
          <BrandHeadline className="text-2xl sm:text-4xl">Четыре продукта. Один объект. Один кабинет.</BrandHeadline>
          <p className="mt-4 max-w-3xl text-base leading-relaxed text-asi-navy/75">Сначала подбираем подходящую стратегию сдачи по адресу. Затем связываем бронирования, каналы продаж, общение и фактическую готовность квартиры в единую цепочку.</p>
          <div className="mt-6"><StrProductCards /></div>
          <div className="mt-8 grid gap-5 lg:grid-cols-2">
            <article className="border border-asi-border bg-asi-paper p-5 sm:p-6">
              <h3 className="font-serif text-xl font-semibold">Видите деньги, а не только календарь</h3>
              <p className="mt-3 text-base leading-relaxed text-asi-navy/75">В учебной цепочке ASI Finance сводит сведения о бронировании, комиссиях, возвратах и расходах. UnitWork показывает собственнику расчёт к выплате, а Performance — загрузку и выручку. Реальные интеграции с площадками и банком проверяем на пилоте.</p>
              <a href={`${STR_DEMO_HREF}#finance`} className="mt-4 inline-flex min-h-11 items-center font-semibold underline underline-offset-4">Посмотреть финансовую сверку →</a>
            </article>
            <article className="border border-asi-border bg-asi-paper p-5 sm:p-6">
              <h3 className="font-serif text-xl font-semibold">Кто позаботится о квартире на месте?</h3>
              <p className="mt-3 text-base leading-relaxed text-asi-navy/75">Уборка, осмотр, ремонты и физический доступ требуют людей на месте. В демонстрации ASI связывает задания с выездом гостя и проверкой готовности. Наличие местных специалистов, доступы и стоимость их услуг согласуем при подключении вашего объекта.</p>
              <a href={`${STR_DEMO_HREF}#cleaning`} className="mt-4 inline-flex min-h-11 items-center font-semibold underline underline-offset-4">Посмотреть цикл уборки →</a>
            </article>
          </div>
        </BrandSection>
        <BrandSection variant="paper" className="!py-8 sm:!py-12">
          <StrCommercialOffer><RuCommercialTimeline compact /></StrCommercialOffer>
          <div className="mt-6 flex flex-wrap items-center gap-4">
            <BrandPrimaryCta href="/ru/early-access">Оставить заявку на пилот</BrandPrimaryCta>
            <a href={MARIA_CONVERSATION_HREF} className="inline-flex min-h-11 items-center font-semibold underline underline-offset-4">Задать вопрос Марии</a>
          </div>
        </BrandSection>
        <p className="pb-10 text-center font-serif text-2xl text-asi-navy">АСИ работает, человек создаёт.</p>
      </main>
      <footer><RuComplianceFooter tone="theme" variant="compact" /></footer>
    </div>
  );
}
