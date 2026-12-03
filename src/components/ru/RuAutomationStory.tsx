import Image from 'next/image';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { BrandEyebrow, BrandHeadline, BrandPrimaryCta, BrandSecondaryCta, BrandSection, BrandShiro } from '@/components/brand';
import factoryScene from '@/assets/ru/automation-story/factory.webp';

const imageRoot = '/images/ru/automation-story/';
const eras = [
  { era: '1930-е', title: 'Эпоха конвейера', file: 'factory.webp', width: 1536, height: 1024, alt: 'Рабочий 1930-х у заводского конвейера снова и снова затягивает гайки', text: 'Станки ускорили производство, но человек оставался частью машины и изо дня в день повторял одно и то же.' },
  { era: '1980-е', title: 'Эпоха компьютеров', file: 'computer.webp', width: 1448, height: 1086, alt: 'Широ за компьютером и документами в офисе 1980-х', text: 'Компьютеры ускорили расчёты и обработку информации, но повторяющуюся работу всё ещё выполнял человек.' },
  { era: '2020-е', title: 'Эпоха цифровых сервисов', file: 'digital.webp', width: 1448, height: 1086, alt: 'Широ одновременно управляет множеством цифровых сервисов', text: 'Появилось множество удобных программ. Теперь время уходит на переключение между ними, перенос данных и контроль десятков задач.' },
  { era: 'ASI Global', title: 'Эпоха автономных систем', file: 'owner.webp', width: 1448, height: 760, alt: 'Широ наблюдает за согласованными рабочими процессами в единой системе', text: 'Следующий шаг — автоматизация целых процессов. Вы задаёте цель и правила, система выполняет согласованную работу и сообщает о результате.' },
] as const;

type Era = typeof eras[number];

function StoryImage({ scene }: { scene: Era }) {
  if (scene.file === 'factory.webp') {
    return (
      <Image src={factoryScene} width={scene.width} height={scene.height} alt={scene.alt} sizes="(max-width: 640px) 100vw, 48vw" className="aspect-[3/2] w-full object-cover" />
    );
  }
  // Remaining era assets stay on the public bundle until a later visual pass.
  const available = existsSync(join(process.cwd(), 'public', imageRoot.slice(1), scene.file));
  return available ? (
    <Image src={imageRoot + scene.file} width={scene.width} height={scene.height} alt={scene.alt} sizes="(max-width: 640px) 100vw, 48vw" className="aspect-[3/2] w-full object-cover" unoptimized />
  ) : (
    <div className="aspect-[3/2] flex flex-col gap-3 items-center justify-center bg-asi-ivory border-b border-asi-border" aria-label={scene.alt}>
      <BrandShiro size={80} />
      <span className="text-sm text-asi-navy/60">Иллюстрация для этого блока подготовлена</span>
    </div>
  );
}

export function RuAutomationStoryPreview() {
  return (
    <BrandSection variant="ivory" id="automation-story-preview" className="scroll-mt-24 !py-12 sm:!py-16">
      <div className="grid gap-8 lg:grid-cols-2 lg:items-center">
        <div>
          <BrandEyebrow>ASI Global</BrandEyebrow>
          <BrandHeadline className="text-3xl sm:text-5xl !leading-tight">Меняются технологии. Рутина никуда не делась.</BrandHeadline>
          <p className="mt-5 max-w-2xl text-base sm:text-lg text-asi-navy/70 leading-relaxed">Почти сто лет назад человек стоял у конвейера. Потом пересел за компьютер. Сегодня он целыми днями прыгает между десятками программ и вкладок.</p>
          <p className="mt-4 max-w-2xl text-base sm:text-lg text-asi-navy/70 leading-relaxed">ASI Global создаётся, чтобы объединять рабочие процессы и передавать повторяющиеся действия системе.</p>
          <div className="mt-6"><BrandSecondaryCta href="/ru/how-it-works#automation-history">История автоматизации →</BrandSecondaryCta></div>
        </div>
        <div className="border border-asi-border overflow-hidden"><StoryImage scene={eras[0]} /></div>
      </div>
    </BrandSection>
  );
}

export function RuAutomationHistory() {
  return (
    <BrandSection variant="paper" id="automation-history" className="scroll-mt-24">
      <BrandEyebrow>Сто лет эволюции труда</BrandEyebrow>
      <BrandHeadline className="text-3xl sm:text-5xl max-w-4xl">Меняются технологии. Рутина никуда не делась.</BrandHeadline>
      <p className="mt-5 max-w-3xl text-base sm:text-lg text-asi-navy/70 leading-relaxed">Почти сто лет назад человек стоял у конвейера. Потом пересел за компьютер. Сегодня он целыми днями прыгает между десятками программ и вкладок.</p>
      <p className="mt-3 max-w-3xl text-base sm:text-lg text-asi-navy/70 leading-relaxed">Инструменты стали умнее, но повторяющаяся работа осталась. Пора поменять сам подход к работе.</p>
      <ol className="mt-10 grid gap-6 sm:grid-cols-2">
        {eras.map(scene => (
          <li key={scene.era} className="border border-asi-border bg-asi-ivory overflow-hidden">
            <StoryImage scene={scene} />
            <div className="p-6 sm:p-8">
              <p className="font-serif text-3xl text-asi-gold-text">{scene.era}</p>
              <h3 className="mt-2 font-serif text-2xl text-asi-navy">{scene.title}</h3>
              <p className="mt-3 text-asi-navy/70 leading-relaxed">{scene.text}</p>
            </div>
          </li>
        ))}
      </ol>
    </BrandSection>
  );
}

const comparisons = [
  ['Помогают делать работу', 'Берёт согласованную работу на себя'],
  ['Дают инструменты', 'Связывает инструменты в единый процесс'],
  ['Требуют постоянного ручного управления', 'Работает в рамках заданных правил и прав'],
  ['Закрывают отдельные операции', 'Нацелена на готовый результат'],
] as const;
const cycle = [
  { title: 'Анализ локации', detail: 'Где выгоднее запустить объект?', status: 'Публичный модуль' },
  { title: 'Подготовка объекта', detail: 'Что нужно сделать перед стартом?', status: 'Настройка пилота' },
  { title: 'Бронирования', detail: 'Управление загрузкой и календарём.', status: 'Тестируем и расширяем' },
  { title: 'Коммуникации', detail: 'Переписки с гостями и подрядчиками.', status: 'Пилот ответов гостям' },
  { title: 'Обслуживание', detail: 'Уборка, готовность и текущие задачи.', status: 'Развитие платформы' },
  { title: 'Финансы', detail: 'Доходы, расходы и понятные отчёты.', status: 'Развитие платформы' },
  { title: 'Масштабирование', detail: 'Разбор цифр и рост бизнеса.', status: 'Развитие платформы' },
] as const;
const modes = [
  { title: 'Делегирование', color: 'bg-emerald-600', text: 'ASI сама выполняет разрешённые действия.' },
  { title: 'Согласование', color: 'bg-amber-500', text: 'Важные решения система сначала выносит на ваше подтверждение.' },
  { title: 'Строгий контроль', color: 'bg-red-600', text: 'Система работает только в жёстких рамках заданных прав.' },
] as const;

export function RuAutomationPrinciples() {
  return (
    <>
      <BrandSection variant="ivory" id="automation-comparison">
        <BrandEyebrow>Чем мы отличаемся</BrandEyebrow>
        <BrandHeadline className="text-3xl sm:text-5xl max-w-4xl">Не ещё одна программа, которой нужно управлять.</BrandHeadline>
        <p className="mt-5 text-asi-navy/70 leading-relaxed max-w-3xl">ASI Global — система, которой можно поручать согласованную работу. Это принцип развития платформы.</p>
        <table className="mt-8 w-full table-fixed border border-asi-border text-left text-sm sm:text-base">
          <thead><tr className="bg-asi-paper"><th scope="col" className="w-1/2 p-4 sm:p-6 font-serif text-lg sm:text-xl">Обычные программы</th><th scope="col" className="p-4 sm:p-6 font-serif text-lg sm:text-xl text-asi-gold-text">ASI Global</th></tr></thead>
          <tbody>{comparisons.map(([regular, asi]) => (
            <tr key={regular} className="border-t border-asi-border">
              <td className="p-4 sm:p-6 align-top text-asi-navy/70 break-words">{regular}</td>
              <td className="p-4 sm:p-6 align-top font-medium break-words">{asi}</td>
            </tr>
          ))}</tbody>
        </table>
      </BrandSection>
      <BrandSection variant="paper" id="automation-property-cycle">
        <BrandEyebrow>На примере недвижимости</BrandEyebrow>
        <BrandHeadline className="text-3xl sm:text-5xl max-w-4xl">От поиска объекта до масштабирования бизнеса.</BrandHeadline>
        <p className="mt-5 max-w-3xl text-asi-navy/70 leading-relaxed">ASI Global объединяет этапы работы с недвижимостью в один цикл — от выбора места до ежедневных дел и оценки прибыли. Подключаем возможности поэтапно; ниже отмечено, что доступно сейчас и что развивается.</p>
        <ol className="mt-8 grid gap-px border border-asi-border bg-asi-border sm:grid-cols-2 lg:grid-cols-3">
          {cycle.map((step,i) => (
            <li key={step.title} className="bg-asi-ivory p-6">
              <span className="font-serif text-3xl text-asi-gold-text" aria-hidden="true">{i+1}</span>
              <h3 className="mt-3 font-serif text-xl">{step.title}</h3>
              <p className="mt-2 text-sm text-asi-navy/70">{step.detail}</p>
              <p className="mt-4 text-xs font-semibold tracking-wide text-asi-navy/65">{step.status}</p>
            </li>
          ))}
        </ol>
        <div className="mt-8"><BrandPrimaryCta href="/ru/location-analysis?mode=residential#location-check">Проверить локацию</BrandPrimaryCta></div>
      </BrandSection>
      <BrandSection variant="ivory" id="automation-delegation">
        <BrandEyebrow>Вы сохраняете контроль</BrandEyebrow>
        <BrandHeadline className="text-3xl sm:text-5xl max-w-4xl">Сколько задач отдать ASI — решаете только вы.</BrandHeadline>
        <p className="mt-5 max-w-3xl text-asi-navy/70 leading-relaxed">Можно передать системе повседневную рутину, оставить за собой ключевые решения или проверять каждый важный шаг. Это модель управления ASI: уровни самостоятельности внедряются вместе с исполнительными функциями.</p>
        <ul className="mt-8 grid gap-5 md:grid-cols-3">
          {modes.map(mode => (
            <li key={mode.title} className="border border-asi-border bg-asi-paper p-6">
              <div className="flex items-center gap-3"><span className={'inline-block w-3 h-3 shrink-0 rounded-full '+mode.color} aria-hidden="true" /><h3 className="font-serif text-xl">{mode.title}</h3></div>
              <p className="mt-3 text-sm text-asi-navy/70 leading-relaxed">{mode.text}</p>
            </li>
          ))}
        </ul>
      </BrandSection>
    </>
  );
}

export function RuAutomationPhilosophy() {
  return (
    <BrandSection variant="paper" id="automation-philosophy">
      <BrandEyebrow>Наша философия</BrandEyebrow>
      <BrandHeadline className="text-3xl sm:text-5xl">Из исполнителя — в создателя.</BrandHeadline>
      <p className="mt-5 max-w-3xl text-base sm:text-lg text-asi-navy/70 leading-relaxed">Смысл технологий не в том, чтобы человек мог вкалывать ещё больше. А в том, чтобы ему не приходилось тратить жизнь на то, что способны делать машины.</p>
      <p className="mt-4 text-asi-navy/70 leading-relaxed">Придумывайте. Растите. Запускайте свои идеи.</p>
      <p className="mt-4 text-xl font-semibold">А рутину оставьте ASI.</p>
      <div className="mt-10 border-t border-asi-gold pt-8 max-w-4xl">
        <p className="font-serif text-2xl text-asi-gold-text">ASI Global</p>
        <p className="mt-3 font-serif text-3xl sm:text-5xl leading-tight">Человек создаёт идею, ASI её воплощает сама.</p>
      </div>
    </BrandSection>
  );
}
