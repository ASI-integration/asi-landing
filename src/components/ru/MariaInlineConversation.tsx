"use client";

import {useEffect, useId, useRef, useState} from "react";
import type {MouseEvent} from "react";
import {MARIA_CONVERSATION_HREF} from "@/config/strProductShowcase";

import {count, selectPilot, topics, rememberTopic} from './mariaEvents';

const EMBED_URL=MARIA_CONVERSATION_HREF+"?embed=asi-ru";
function Arrow(){return <svg aria-hidden="true" focusable="false" className="arrow" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><path d="M4 12h16M13 5l7 7-7 7"/></svg>;}

export default function Talk({product=''}:{product?:string}) {
  const topic=topics.includes(product)?product:'';
  const suffix=topic?'#topic='+topic:'';
  const frame=useRef<HTMLIFrameElement>(null);
  const [active, setActive] = useState<"text" | "voice" | null>(null);
  const modal = useRef<HTMLDialogElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const lastTrigger = useRef<HTMLAnchorElement | null>(null);
  const panelId = useId();
  const titleId = useId();
  const [dialogKey, setDialogKey] = useState(0);
  const closeTimer = useRef<number | null>(null);
  const open = active !== null;
  useEffect(() => {
    if (!open) return;
    const dialog = modal.current;
    if (!dialog) return;
    if (!dialog.open) dialog.showModal();
    closeButton.current?.focus({preventScroll:true});
    return () => {
      if (closeTimer.current !== null) window.clearTimeout(closeTimer.current);
      closeTimer.current = null;
    };
  }, [open, dialogKey]);
  useEffect(() => {
    if (!open) return;
    const origin = new URL(EMBED_URL).origin;
    function receive(event:MessageEvent) {
      if(event.origin!==origin || !frame.current || event.source!==frame.current.contentWindow) return;
      const d = event.data;
      if(d?.type!=='asi-maria-event-v1' || !topics.includes(d.product)) return;
      if(d.event==='connect') rememberTopic(d.product);
      else if(d.event==='choose') selectPilot(d.product);
      else if(['enter','step','faq','demo','decline','exit'].includes(d.event)) count(d.product,d.stage,d.event,d.reason);
    }
    window.addEventListener('message',receive);
    return ()=>window.removeEventListener('message',receive);
  },[open]);
  function show(event: MouseEvent<HTMLAnchorElement>, mode: "text" | "voice") {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    lastTrigger.current=event.currentTarget;
    // A rapid reopen must use a fresh frame, even when React batches both clicks.
    setDialogKey(key => key + 1);
    setActive(mode);
  }
  function setGuestMode(mode:'text'|'voice'|'close') {
    frame.current?.contentWindow?.postMessage({type:'asi-maria-mode-v1',mode},new URL(EMBED_URL).origin);
  }
  function close() {
    const dialog = modal.current;
    if (!dialog?.open) return;
    setGuestMode('close');
    dialog.close();
    // React 19 unmounts before an iframe can handle a queued postMessage.
    // Hide immediately, allow a short delivery window, then force pagehide.
    closeTimer.current = window.setTimeout(() => {
      if (modal.current === dialog && !dialog.open) setActive(null);
    }, 80);
    lastTrigger.current?.focus({preventScroll:true});
  }
  return <div className="conversation-modes" aria-label="Режим общения с Марией">
    <a href={MARIA_CONVERSATION_HREF} data-testid="maria-conversation" onClick={event => show(event, "text")} aria-haspopup="dialog" aria-expanded={open} aria-controls={open ? panelId : undefined} className="mode mode-write" aria-label="Написать Марии — открыть текстовый диалог">
      <span className="mode-icon" aria-hidden="true"><svg aria-hidden="true" focusable="false" width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><rect x="2" y="5" width="20" height="14" rx="2"/><path d="M6 9h.01M10 9h.01M14 9h.01M18 9h.01M6 12h.01M10 12h.01M14 12h.01M18 12h.01M8 15h8"/></svg></span>
      <span className="mode-copy"><strong>Написать Марии</strong><small>Открыть текстовый диалог</small></span><Arrow/>
    </a>
    <a href={MARIA_CONVERSATION_HREF} data-testid="maria-voice-conversation" onClick={event => show(event, "voice")} aria-haspopup="dialog" aria-expanded={open} aria-controls={open ? panelId : undefined} className="mode mode-voice" aria-label="Говорить с Марией — открыть диалог с микрофоном">
      <span className="mic" aria-hidden="true"><svg aria-hidden="true" focusable="false" width="52" height="52" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><rect x="9" y="2" width="6" height="13" rx="3"/><path d="M5 10v2a7 7 0 0014 0v-2M12 19v3M9 22h6"/></svg></span>
      <span className="mode-copy"><strong>Говорить с Марией</strong><small>Открыть диалог и нажать микрофон</small></span><Arrow/>
    </a>
    {open && <dialog key={dialogKey} ref={modal} id={panelId} className="maria-embedded-panel" aria-labelledby={titleId} onCancel={event => {event.preventDefault(); close();}} onClick={event => {if (event.target === event.currentTarget) {const rect=event.currentTarget.getBoundingClientRect(); if(event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) close();}}}>
      <div className="maria-embedded-header"><h3 id={titleId}>Общение с Марией</h3><button ref={closeButton} type="button" className="maria-embedded-close" onClick={close}>Закрыть диалог <span aria-hidden="true">×</span></button></div>
      <div className="maria-embedded-modes" aria-label="Режим общения">
        <button type="button" aria-pressed={active === "voice"} onClick={() => {setActive("voice");setGuestMode("voice");}}>Говорить</button>
        <button type="button" aria-pressed={active === "text"} onClick={() => {setActive("text");setGuestMode("text");}}>Написать</button>
      </div>
      <p className="maria-embedded-hint">{active === "voice" ? "Нажмите микрофон, чтобы начать говорить." : "Напишите сообщение в поле под портретом."}</p>
      <iframe data-testid="maria-embedded-dialogue" ref={frame} onLoad={() => setGuestMode(modal.current?.open && active ? active : "close")} src={EMBED_URL+suffix} title="Мария — голосовой и текстовый диалог" allow="microphone https://app.asi-global.ru; autoplay https://app.asi-global.ru" referrerPolicy="no-referrer"/>
      <a className="maria-embedded-fallback" href={MARIA_CONVERSATION_HREF+suffix} target="_blank" rel="noopener noreferrer">Открыть в отдельной вкладке</a>
    </dialog>}
    <p className="mode-note">Общение без регистрации. Для голоса разрешите доступ к микрофону. Управление видимостью истории готовится.</p>
  </div>;
}
