import Link from 'next/link';
import type { Metadata } from 'next';
import { BrandHeadline, BrandPrimaryCta, BrandSection } from '@/components/brand';
import { RuPublicNavHeader } from '@/components/ru/RuPublicNavHeader';
import { RuComplianceFooter } from '@/components/ru/RuComplianceFooter';
import { RuCommercialTimeline } from '@/components/ru/RuCommercialTimeline';
import { StrCommercialOffer } from '@/components/ru/StrCommercialOffer';
import { RU_PUBLIC_ORIGIN } from '@/config/publicOrigins';
import { MARIA_CONVERSATION_HREF, STR_OWNER_HREF, STR_DEMO_HREF, STR_NAV_LINKS, STR_PRODUCTS, strProductHref, type StrProduct } from '@/config/strProductShowcase';
import styles from './StrShowcase.module.css';

export function StrShowcaseHeader() {
  return (
    <RuPublicNavHeader
      density="landing"
      brandLabel="ASI Global"
      showContacts
      showLogin={false}
      mainLinks={STR_NAV_LINKS}
      primaryCta={{ href: STR_OWNER_HREF, label: 'Войти в кабинет' }}
    />
  );
}

export function MariaShowcase({ question }: { question?: string }) {
  return (
    <section id="maria" aria-labelledby="maria-title" className={styles.maria}>
      <picture>
        <source media="(max-width: 640px)" srcSet="/brand/asi-global-maria-mobile.webp" />
        <img src="/brand/asi-global-maria.webp" alt="Мария, виртуальный представитель ASI Global" width={1200} height={900} fetchPriority="high" />
      </picture>
      <div className={styles.mariaBody}>
        <div className={styles.identity}>
          <h2 id="maria-title">Мария</h2>
          <span>Ваш консультант ASI Global</span>
        </div>
        <p className={styles.greeting}>
          {question ? (
            <>Здравствуйте! Вот о чём меня можно спросить.<br />«{question}»</>
          ) : (
            'Здравствуйте! Расскажите, сколько у вас квартир и как вы сейчас ими управляете. Покажу, какие задачи ASI может взять на себя.'
          )}
        </p>
        <a href={MARIA_CONVERSATION_HREF} data-testid="maria-conversation" className={styles.talk}>
          <span className={styles.mic} aria-hidden="true">
            <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7">
              <rect x="9" y="2" width="6" height="13" rx="3" />
              <path d="M5 10v2a7 7 0 0 0 14 0v-2M12 19v3M9 22h6" />
            </svg>
          </span>
          <span>Поговорить с Марией<span className={styles.detail}>Открыть текстовый диалог</span></span>
          <span className={styles.arrow} aria-hidden="true">→</span>
        </a>
        <p className={styles.note}>Без регистрации. Голосовой режим пока проверяется.</p>
      </div>
    </section>
  );
}

export function StrProductCards({ active }: { active?: string }) {
  return (
    <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4" aria-label="Четыре первых продукта ASI">
      {STR_PRODUCTS.map((product) => (
        <li key={product.slug} className="flex">
          <Link href={strProductHref(product)} aria-current={active === product.slug ? 'page' : undefined} className={`flex w-full flex-col border p-4 sm:p-5 transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-asi-gold ${
              active === product.slug ? 'border-asi-navy bg-asi-ivory ring-2 ring-asi-navy' : 'border-asi-border bg-asi-paper hover:border-asi-gold'
            }`}>
            <h3 className="font-serif text-lg sm:text-xl font-semibold text-asi-navy">{product.title}</h3>
            <p className="mt-2 flex-1 text-sm leading-relaxed text-asi-navy/70">{product.summary}</p>
            <p className="mt-2 text-sm font-semibold text-asi-navy">{product.badge}</p>
            <span className="mt-3 text-sm font-semibold">
              {active === product.slug ? <span className="inline-block bg-asi-navy px-3 py-1 text-white">Вы здесь</span> : <span className="underline underline-offset-4">Подробнее →</span>}
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

export function strProductMetadata(product: StrProduct): Metadata {
  return {
    title: `${product.title} — ASI Global`,
    description: product.summary,
    // These are distinct Russian landing pages, not translations of the English homepage.
    alternates: { canonical: `${RU_PUBLIC_ORIGIN}${strProductHref(product)}` },
  };
}

export function StrProductLanding({ product }: { product: StrProduct }) {
  return (
    <div className="font-sans bg-asi-ivory text-asi-navy antialiased">
      <StrShowcaseHeader />
      <main>
        <BrandSection variant="ivory" className="!py-8 sm:!py-14">
          <Link href="/" className="text-sm font-semibold underline underline-offset-4">← ASI Global</Link>
          <div className="mt-6 grid items-start gap-8 lg:grid-cols-[1.05fr,0.95fr]">
            <div className="min-w-0">
              <p className="text-sm font-semibold text-asi-navy/75">{product.title}</p>
              <BrandHeadline as="h1" className="mt-2 text-3xl sm:text-5xl !leading-tight">{product.headline}</BrandHeadline>
              <p className="mt-5 text-lg leading-relaxed text-asi-navy/75">{product.pain}</p>
              <ul className="mt-7 space-y-3">
                {product.benefits.map((benefit) => <li key={benefit} className="border-l-2 border-asi-gold pl-4 text-base leading-relaxed">{benefit}</li>)}
              </ul>
              <div className="mt-7 flex flex-wrap items-center gap-4">
                <a href={`${STR_DEMO_HREF}#${product.demo}`} className="inline-flex min-h-11 items-center justify-center bg-asi-navy px-5 py-3 font-semibold text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-asi-gold">{product.cta}</a>
                {product.extraHref && <Link href={product.extraHref} className="inline-flex min-h-11 items-center font-semibold underline underline-offset-4">{product.extraLabel}</Link>}
              </div>
              <p className="mt-4 text-sm text-asi-navy/70">Посмотрите, как это работает на учебной квартире. Реальные подключения проверяем перед пилотом — после согласования и технической приёмки.</p>
            </div>
            <MariaShowcase question={product.question} />
          </div>
        </BrandSection>
        <BrandSection variant="paper" className="!py-8 sm:!py-12">
          <BrandHeadline className="text-2xl sm:text-3xl">Как это работает на одном объекте</BrandHeadline>
          <p className="mt-4 max-w-3xl text-base sm:text-lg leading-relaxed text-asi-navy/75">{product.scenario}</p>
          <h2 className="mt-9 font-serif text-2xl font-semibold">Часть единой системы ASI</h2>
          <p className="mt-3 max-w-3xl text-base leading-relaxed text-asi-navy/75">{product.connection}</p>
          <p className="mt-4 max-w-3xl text-base leading-relaxed text-asi-navy/75">Первые четыре продукта подхватывают данные друг друга. В учебной цепочке они связаны с ASI Finance, UnitWork и Performance. Первую реальную квартиру подключим на пилоте.</p>
          <div className="mt-6"><StrProductCards active={product.slug} /></div>
        </BrandSection>
        <BrandSection variant="ivory" className="!py-8 sm:!py-12">
          <StrCommercialOffer><RuCommercialTimeline compact /></StrCommercialOffer>
          <div className="mt-6 flex flex-wrap items-center gap-4">
            <BrandPrimaryCta href="/ru/early-access">Оставить заявку на пилот</BrandPrimaryCta>
          </div>
        </BrandSection>
      </main>
      <footer><RuComplianceFooter tone="theme" variant="compact" /></footer>
    </div>
  );
}
