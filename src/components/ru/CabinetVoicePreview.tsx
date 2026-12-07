'use client';
import {useEffect,useRef,useState} from 'react';
export function CabinetVoicePreview({reviewId}:{reviewId:string}){
  const [busy,setBusy]=useState(false);
  const [result,setResult]=useState<{transcript:string;reply:string;audioBase64?:string}|null>(null);
  const [error,setError]=useState('');
  const request=useRef<AbortController|null>(null);
  useEffect(()=>()=>request.current?.abort(),[]);
  async function submit(file:File){
    if(request.current||file.size===0||file.size>2*1024*1024){setError('Выберите аудио до 2 МБ и 60 секунд.');return;}
    const controller=new AbortController();request.current=controller;setBusy(true);setError('');setResult(null);
    try{
      const res=await fetch(`/api/operator/escalation-reviews/${encodeURIComponent(reviewId)}/voice-preview`,{method:'POST',headers:{'Content-Type':'application/octet-stream'},body:file,signal:controller.signal});
      const data=await res.json();
      if(!res.ok||data.ok!==true)throw new Error('unavailable');
      setResult(data);
    }catch{if(!controller.signal.aborted)setError('Голосовая проверка недоступна. Требуется подтверждённый гость и подключённый сервис речи.');}
    finally{request.current=null;if(!controller.signal.aborted)setBusy(false);}
  }
  return <div className="mt-3 border-t border-slate-200 pt-3 text-xs text-slate-600">
    <label className="block font-medium text-slate-800">Проверить голосовой ответ ASI (без отправки гостю)
      <input type="file" accept="audio/wav,audio/ogg,audio/webm" disabled={busy} className="mt-2 block w-full text-xs" onChange={event=>{const file=event.target.files?.[0];event.target.value='';if(file)void submit(file);}} />
    </label>
    <p className="mt-1">Загрузите тестовое аудио до 60 секунд. Оно обрабатывается сервисом распознавания речи.</p>
    <div aria-live="polite">{busy&&<p>Обрабатываем…</p>}{error&&<p role="alert">{error}</p>}{result&&<div className="mt-2 space-y-2"><p><strong>Распознано:</strong> {result.transcript}</p><p><strong>Ответ ASI:</strong> {result.reply}</p>{result.audioBase64&&<audio controls src={`data:audio/wav;base64,${result.audioBase64}`} />}</div>}</div>
  </div>;
}
