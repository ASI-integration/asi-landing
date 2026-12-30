'use client';

import {useEffect, useState, useSyncExternalStore} from 'react';
import {topics, rememberTopic, selectedTopic, clearTopic} from './mariaEvents';

const labels:Record<string,string> = {
  'location':'Оценка локации',
  'guest-communications':'Общение с гостями',
  'booking-management':'Управление бронированиями',
  'channel-manager':'Менеджер каналов',
  'remote-management':'Удалённое управление недвижимостью',
};

// Keep server and hydration output equal. The selection only exists in this tab.
function subscribe(notify: () => void) {
  window.addEventListener('hashchange', notify);
  return () => window.removeEventListener('hashchange', notify);
}
function requestedTopic() {
  const value = new URLSearchParams(location.hash.slice(1)).get('topic') || '';
  return topics.includes(value) ? value : '';
}
function readTopic() {
  return requestedTopic() || selectedTopic();
}

/** Optional tab-local reading context. Never sets a plan, account, permission or form value. */
export default function RentalTopic() {
  const topic = useSyncExternalStore(subscribe, readTopic, () => '');
  const [dismissed, setDismissed] = useState(false);
  useEffect(() => {
    if (topic && topic === requestedTopic()) rememberTopic(topic);
    if (!topic && !readTopic()) clearTopic();
  }, [topic]);
  if (dismissed || !topics.includes(topic)) return null;
  const href=topic==='remote-management'?'/ru/'+topic:'/ru/products/'+topic;
  return <aside aria-label="Выбранная задача" className="mx-auto max-w-2xl px-5 py-3 text-sm text-asi-navy" data-testid="rental-topic">
    <span>Ваша задача · </span><a className="underline" href={href}>{labels[topic]}</a>{' '}
    <button className="ml-3 text-sm underline" type="button" onClick={()=>{
      clearTopic();
      if (new URLSearchParams(location.hash.slice(1)).has('topic')) {
        history.replaceState(history.state,'',location.pathname+location.search);
      }
      setDismissed(true);
    }}>Убрать</button>
  </aside>;
}
