'use client';

import { useEffect, useRef, useState } from 'react';

export function RuCommunicationDemo({voiceEnabled=false}:{voiceEnabled?:boolean}) {
  const [text,setText]=useState('');
  const [messages,setMessages]=useState<Array<{question:string;answer:string}>>([]);
  const [remaining,setRemaining]=useState(8);
  const [resetAt,setResetAt]=useState<number|null>(null);
  useEffect(()=>{
    if(remaining>0||resetAt===null)return;
    const timer=setTimeout(()=>{setRemaining(8);setResetAt(null);setError('');},Math.max(0,resetAt-Date.now()));
    return ()=>clearTimeout(timer);
  },[remaining,resetAt]);
  function updateQuota(next:unknown,retryAfter:unknown){
    if(typeof next!=='number'||!Number.isInteger(next)||next<0||next>8)return;
    setRemaining(next);
    // The server supplies a relative duration, not a client-trusted quota.
    // A missing hint permits a conservative server-checked retry after 8 min.
    setResetAt(next===0?Date.now()+(typeof retryAfter==='number'&&Number.isFinite(retryAfter)?Math.min(480000,Math.max(0,retryAfter)):480000):null);
  }
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const pending=useRef(false);
  async function send(event:React.FormEvent) {event.preventDefault();await submit();}
  async function submit(file?:File) {
    const question=text.trim();
    if((!file&&!question)||pending.current||remaining<=0)return;
    if(file&&(!file.size||file.size>2*1024*1024)){setError('Аудио должно быть не больше 2 МБ и 60 секунд.');return;}
    pending.current=true;setBusy(true);setError('');
    try {
      const response=await fetch('/api/communication-demo',{method:'POST',headers:{'Content-Type':file?'application/octet-stream':'application/json'},body:file??JSON.stringify({text:question,lang:'ru'})});
      const data=await response.json();
      if(!response.ok||data.ok!==true||typeof data.reply!=='string'){
        if(response.status===429&&data.error==='demo_limit')updateQuota(0,data.retryAfterMs);
        else if(response.status===429&&data.error==='demo_session_expired')updateQuota(8,null);
        throw new Error('demo_unavailable');
      }
      setMessages(previous=>[...previous,{question:file?String(data.transcript??'Голосовое сообщение'):question,answer:data.reply}]);setText('');updateQuota(data.remaining,data.retryAfterMs);
    } catch {setError('Демо недоступно или лимит сообщений исчерпан.');}
    finally {pending.current=false;setBusy(false);}
  }
  return <div id="communication-demo" className="mt-8 border border-asi-border bg-asi-paper p-6 sm:p-8">
    <h3 className="font-serif text-2xl text-asi-navy">Попробовать общение с ASI</h3>
    <p className="mt-3 text-sm text-asi-navy/70">Тестовый объект, реальные правила обработки. До 8 сообщений за 8 минут. Не вводите личные данные.</p>
    <div aria-live="polite" className="mt-5 space-y-4 max-h-80 overflow-y-auto">
      {messages.map((message,index)=><div key={index} className="border-t border-asi-border pt-3 text-sm text-asi-navy">
        <p><strong>Вы:</strong> {message.question}</p><p className="mt-2"><strong>ASI:</strong> {message.answer}</p>
      </div>)}
      {error&&<p role="alert" className="text-sm text-asi-navy/70">{error}</p>}
    </div>
    <form onSubmit={send} className="mt-4 flex flex-wrap gap-3">
      <input aria-label="Сообщение для ASI" value={text} onChange={event=>setText(event.target.value)} maxLength={1000} placeholder="Например: во сколько выезд?" disabled={busy||remaining<=0} className="min-w-0 flex-1 border border-asi-border bg-asi-paper px-4 py-3 text-sm text-asi-navy" />
      <button type="submit" disabled={busy||remaining<=0||!text.trim()} className="bg-asi-navy px-5 py-3 text-sm font-semibold text-white disabled:opacity-50">{busy?'Обрабатываем…':'Отправить'}</button>
    </form>
    {voiceEnabled&&<label className="mt-3 block text-xs text-asi-navy/70">Голосовое сообщение (до 60 секунд; аудио передаётся сервису распознавания)
      <input type="file" accept="audio/wav,audio/ogg,audio/webm" disabled={busy||remaining<=0} className="mt-2 block text-xs" onChange={event=>{const file=event.target.files?.[0];event.target.value='';if(file)void submit(file);}} />
    </label>}
    <p className="mt-2 text-xs text-asi-navy/60">Осталось сообщений: {remaining}. Реальные сообщения гостям и операторам не отправляются.</p>
  </div>;
}
