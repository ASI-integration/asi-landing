'use client';

import { afterCommit } from '@/lib/ui/after-commit';
import { useEffect, useRef, useState } from 'react';
import { BrandEyebrow, BrandHeadline, BrandSection } from '@/components/brand';

const SITE_ORIGIN = 'https://www.asi-global.ru';
const JULIA_ORIGIN = 'https://app.asi-global.ru';
const JULIA_EMBED = JULIA_ORIGIN + '/julia-v8/guest?embed=asi-ru';

export function RuJuliaAssistant() {
  const iframe = useRef<HTMLIFrameElement>(null);
  const [enabled, setEnabled] = useState(false);
  const [height, setHeight] = useState(580);

  useEffect(() => afterCommit(() => {
    if (window.location.origin !== SITE_ORIGIN) return;
    function resize(event: MessageEvent) {
      if (event.origin !== JULIA_ORIGIN ||
          event.source !== iframe.current?.contentWindow ||
          event.data?.type !== 'asi-julia-height-v1') return;
      const next = event.data.height;
      if (typeof next === 'number' && Number.isInteger(next) &&
          next >= 200 && next <= 1400) setHeight(next + 4);
    }
    window.addEventListener('message', resize);
    setEnabled(true);
    return () => window.removeEventListener('message', resize);
  }), []);

  if (!enabled) return null;

  return (
    <BrandSection variant="paper" id="julia" className="scroll-mt-24 !py-10 sm:!py-14">
      <div className="grid items-center gap-8 lg:grid-cols-[0.85fr,1.15fr] lg:gap-12">
        <div>
          <BrandEyebrow>Знакомство с ASI Global</BrandEyebrow>
          <BrandHeadline className="text-3xl sm:text-5xl !leading-tight">
            Познакомьтесь с Юлей
          </BrandHeadline>
          <p className="mt-5 max-w-xl text-base sm:text-lg leading-relaxed text-asi-navy/75">
            Юля — виртуальный представитель ASI Global. Расскажите о своей задаче или спросите,
            как ASI автоматизирует работу с гостями, площадками и бронированиями.
          </p>
          <p className="mt-5 text-sm text-asi-navy/70 leading-relaxed">
            Нажмите на микрофон, чтобы начать голосовой разговор, или напишите сообщение.
            Регистрация не нужна.
          </p>
          <p className="mt-4 text-sm text-asi-navy/60">
            Не сообщайте персональные данные. Микрофон включается только по вашему действию.
          </p>
        </div>
        <div className="min-w-0 border border-asi-border bg-asi-paper shadow-sm">
          <iframe
            ref={iframe}
            src={JULIA_EMBED}
            title="Юля — голосовой представитель ASI Global"
            allow="microphone https://app.asi-global.ru"
            sandbox="allow-scripts allow-same-origin"
            referrerPolicy="no-referrer"
            loading="lazy"
            className="block w-full border-0 bg-asi-paper"
            style={{ height }}
          />
          <noscript>Для голосового диалога требуется JavaScript.</noscript>
          <p className="px-4 pb-3 text-center text-xs text-asi-navy/60">
            Если встроенный микрофон недоступен,{' '}
            <a href={JULIA_ORIGIN + '/julia-v8/guest'} target="_blank" rel="noopener noreferrer"
              className="underline underline-offset-2">откройте голосовой разговор отдельно</a>.
          </p>
        </div>
      </div>
    </BrandSection>
  );
}
