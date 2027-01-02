'use client';

import Link from 'next/link';
import {useEffect, useRef} from 'react';
import {count, selectPilot, rememberTopic} from './mariaEvents';
import type content from './mariaNineContent.json';

export default function MariaExample({product:p}:{product:(typeof content)[number]}) {
  const {slug} = p;
  const stage = useRef('start');
  useEffect(() => {
    count(slug,'start','view');
    const leave = () => count(slug,stage.current,'exit');
    window.addEventListener('pagehide',leave);
    // A native fragment can be displaced by focus after hydration on short landscape screens.
    let pending = 0;
    function alignSection() {
      cancelAnimationFrame(pending);
      const id = location.hash.slice(1);
      if (!['terms','questions','example','next','maria'].includes(id)) return;
      pending = requestAnimationFrame(() => {
        if (location.hash !== '#'+id) return;
        const target = document.getElementById(id);
        const box = target?.getBoundingClientRect();
        const head = document.querySelector('.mariaNine .bar')?.getBoundingClientRect().bottom ?? 0;
        if (box && (box.top < head-1 || box.top >= innerHeight)) {
          target?.scrollIntoView({block:'start',behavior:'instant'});
        }
      });
    }
    alignSection();
    window.addEventListener('hashchange',alignSection);
    return () => {
      cancelAnimationFrame(pending);
      window.removeEventListener('hashchange',alignSection);
      window.removeEventListener('pagehide',leave);
    };
  },[slug]);
  return <section className="story" id="example" aria-labelledby="sample-title">
    <div className="story-lead">
      <div className="kicker">Учебный пример</div>
      <h2 id="sample-title">{p.example}</h2>
      <p>{p.limit}</p>
    </div>
    <div className="story-path">
      {p.cases.map((item,i)=><details key={item.label} open={i===0}
        onToggle={event=>{
          if(event.currentTarget.open) {
            stage.current='example';
            count(slug,'example','demo',String(i));
          }
        }}>
        <summary><span aria-hidden="true">0{i+1}</span>{item.label}</summary>
        <div><h3>{item.headline}</h3><p>{item.body}</p></div>
      </details>)}
    </div>
    <div className="story-saving"><h3>Что можно сэкономить</h3><p>{p.saving}</p></div>
    <div id="questions" className="story-lead">
      <div className="kicker">Условия и ограничения</div>
      <h2>Что стоит уточнить</h2>
      <p><a href="#terms">Перейти к условиям подключения</a></p>
    </div>
    <div className="story-faq">
      {p.faq.map((item,i)=><details key={item.question.ru} onToggle={event=>{
        if(event.currentTarget.open) {
          stage.current='question';
          count(slug,'question','faq',String(i));
        }
      }}>
        <summary>{item.question.ru}</summary><p>{item.answer.ru}</p>
      </details>)}
    </div>
    <section className="story-terms" id="terms" aria-labelledby="terms-title">
      <h2 id="terms-title">Сколько стоит подключение</h2>
      <p>Условия для жилой недвижимости. Цена указана за объект в составе подписки ASI Global.</p>
      <dl>
        <div><dt>Настройка</dt><dd><strong>0 ₽</strong>Проверяем совместимость и согласуем правила. Это время не входит в пилот.</dd></div>
        <div><dt>Пилот</dt><dd><strong>14 дней бесплатно</strong>Когда объект готов и вы согласовали дату старта. Регистрация отсчёт не запускает.</dd></div>
        <div><dt>Дальнейшая работа</dt><dd><strong>2 000 ₽ в месяц</strong>Предварительная цена за один объект. Согласуем сумму до оформления подписки.</dd></div>
      </dl>
      <p>Для подтверждённых участников сообщества «Субарендатор» — <b>1 000 ₽ за объект в месяц</b> на 12 месяцев с первого оплаченного периода. Участие подтверждает администратор.</p>
      <p>Менеджер каналов входит в подписку. Комиссии площадок оплачиваются отдельно. Платное продолжение требует вашего согласия. <a className="small-link" href="/ru/offer">Условия оферты</a></p>
    </section>
    <div className="story-action" id="next">
      <div><h2>Начать с одной квартиры</h2>
        <p>{p.setup}</p><p>В кабинете можно начать настройку. Если хотите сначала обсудить задачу, оставьте заявку на пилот.</p>
        <Link prefetch={false} className="small-link" href="/#residential">Посмотреть условия для своего объекта</Link>
      </div>
      <div><a className="button" href={'/ru/connect#topic='+slug} onClick={()=>{stage.current='decision';rememberTopic(slug);count(slug,'decision','step')}}>Создать кабинет или войти</a>
        <a className="small-link" href="/ru/early-access" onClick={()=>{stage.current='decision';selectPilot(slug)}}>{p.cta.ru}</a>

      </div>
    </div>
    <Link prefetch={false} className="small-link" href="/#directions">Все пять задач собственника</Link>
  </section>;
}
