'use client';
import {useEffect,useRef,useState} from 'react';
export function CabinetVoicePreview({reviewId}:{reviewId:string}){
  const [busy,setBusy]=useState(false);
  const [text,setText]=useState('');
  const [result,setResult]=useState<{transcript:string;reply:string;audioBase64?:string}|null>(null);
  const [error,setError]=useState('');
  const request=useRef<AbortController|null>(null);
  useEffect(()=>()=>request.current?.abort(),[]);
  async function submit(){
    if(request.current||!text.trim()||text.length>1000)return;
    const controller=new AbortController();request.current=controller;setBusy(true);setError('');setResult(null);
    try{
      const res=await fetch(`/api/operator/escalation-reviews/${encodeURIComponent(reviewId)}/voice-preview`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({text:text.trim()}),signal:controller.signal});
      const data=await res.json();
      if(!res.ok||data.ok!==true)throw new Error('unavailable');
      setResult(data);
    }catch{if(!controller.signal.aborted)setError('Предпросмотр недоступен. Требуется подтверждённый гость и бронирование.');}
    finally{request.current=null;if(!controller.signal.aborted)setBusy(false);}
  }
  return <div className="mt-3 border-t border-slate-200 pt-3 text-xs text-slate-600">
    <label className="block font-medium text-slate-800">Проверить ответ ASI (без отправки гостю)
      <textarea value={text} maxLength={1000} disabled={busy} onChange={event=>setText(event.target.value)} placeholder="Введите тестовый вопрос гостя" className="mt-2 block w-full rounded border border-slate-200 p-2 text-xs" rows={2}/>
    </label>
    <button type="button" disabled={busy||!text.trim()} onClick={()=>void submit()} className="mt-2 rounded border border-slate-200 px-3 py-1 disabled:opacity-50">Проверить ответ</button>
    <p className="mt-1">Текстовый режим доступен. Голосовой предпросмотр временно отключён до подтверждения финансовой сессии.</p>
    <div aria-live="polite">{busy&&<p>Обрабатываем…</p>}{error&&<p role="alert">{error}</p>}{result&&<div className="mt-2 space-y-2"><p><strong>Вопрос:</strong> {result.transcript}</p><p><strong>Ответ ASI:</strong> {result.reply}</p>{result.audioBase64&&<audio controls src={`data:audio/wav;base64,${result.audioBase64}`} />}</div>}</div>
  </div>;
}
