import type { ReactNode } from 'react';
import { BrandHeadline } from '@/components/brand';

export function StrCommercialOffer({ children }: { children: ReactNode }) {
  return (
    <section data-testid="str-commercial-offer" aria-label="Условия подключения">
      <BrandHeadline className="text-2xl sm:text-4xl !leading-tight">Сначала убедитесь, что ASI работает. Только потом платите.</BrandHeadline>
      <p className="mt-4 mb-6 max-w-3xl text-base leading-relaxed text-asi-navy/75">
        Бесплатный пилот длится 14 дней. Отсчёт начинается после подтверждения полной готовности объекта и согласованного старта.
        Время подключения и настройки в них не входит.
      </p>
      {children}
      <h3 className="mt-8 font-serif text-2xl font-semibold">Сколько стоит подписка после пилота</h3>
      <div className="mt-4 grid gap-3 md:grid-cols-2">
        <article className="border border-asi-border bg-asi-paper p-5 sm:p-6">
          <h4 className="font-semibold">Для подтверждённых участников бизнес-сообщества Ярослава Стригунова (Subarendator)</h4>
          <p className="mt-3 font-serif text-2xl">1 000 ₽ за объект в месяц</p>
          <p className="mt-2 text-sm leading-relaxed">Участие в сообществе подтверждает администратор. Цена фиксируется на 12 месяцев с первого оплаченного периода.</p>
        </article>
        <article className="border border-asi-border bg-asi-paper p-5 sm:p-6">
          <h4 className="font-semibold">Для остальных клиентов</h4>
          <p className="mt-3 font-serif text-2xl">Предварительно — 2 000 ₽ за объект в месяц</p>
          <p className="mt-2 text-sm leading-relaxed">Это предварительный тариф. Окончательную стоимость согласуем с вами до подключения подписки.</p>
        </article>
      </div>
      <p className="mt-5 text-base leading-relaxed"><strong>Менеджер каналов включён в стоимость подписки без дополнительной платы.</strong> Комиссии самих площадок оплачиваются отдельно.</p>
      <p className="mt-3 max-w-4xl text-sm leading-relaxed text-asi-navy/75">
        Подписка начнётся только с вашего отдельного согласия. Если вы не подключите оплату, платный период не начнётся.
        Автоматическое списание возможно только после подтверждения технической готовности и вашего отдельного согласия на регулярные списания.
      </p>
    </section>
  );
}
