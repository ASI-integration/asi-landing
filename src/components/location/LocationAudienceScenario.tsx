'use client';
import {useMemo} from 'react';
import {AUDIENCE_SEGMENTS,type AudienceMix} from '@/lib/location/temporal-demand';
import {suggestAudienceStrategy,changeAudienceShare,targetEvidenceSummary} from '@/lib/location/audience-scenario';
import type {MagnetItem} from '@/lib/location/types';
const LABELS={corporate:'Корпоративные клиенты',family:'Семейные и медицинские поездки',students:'Студенты и учебные поездки',tourists:'Туристы'};
export function LocationAudienceScenario({magnets,override,onChange}:{magnets:readonly MagnetItem[];override:AudienceMix|null;onChange:(mix:AudienceMix|null)=>void}){
  const recommended=useMemo(()=>suggestAudienceStrategy(magnets),[magnets]);
  const mix=override??recommended.mix;
  const summary=targetEvidenceSummary(mix,recommended.evidence);
  return <section aria-label="Целевая аудитория и сезонность" className="space-y-3 border-t border-slate-800 pt-4">
    <h3 className="text-lg font-semibold text-slate-100">Целевая аудитория и сезонность</h3>
    <p className="text-sm text-slate-300">{recommended.status==='preliminary_evidence_guided_strategy'?'ASI предлагает предварительную стратегию круглогодичной аренды, опираясь на выявленные источники регулярного спроса.':'Недостаточно подтверждённых источников регулярного спроса для адресной рекомендации. Показана исходная бизнес-модель для сценария.'}</p>
    <p className="text-sm text-slate-400">Доли — выбранная стратегия привлечения гостей, не статистика бронирований. Изменять их необязательно.</p>
    {AUDIENCE_SEGMENTS.map(k=><div key={k} className="space-y-1">
      <label className="flex justify-between gap-2 text-sm text-slate-200" htmlFor={'loc-audience-'+k}>{LABELS[k]} <span>{mix[k]}%</span></label>
      <input id={'loc-audience-'+k} type="range" min="0" max="100" step="1" value={mix[k]} onChange={e=>onChange(changeAudienceShare(mix,k,Number(e.target.value)))} className="w-full accent-indigo-400"/>
      <p className="text-xs text-slate-400">{recommended.evidence[k].length?recommended.evidence[k].slice(0,2).map(m=>m.name+' — '+Math.round(m.distance)+' м').join('; '):'Подходящие объекты в имеющейся выборке не выявлены.'}</p>
    </div>)}
    <p className="text-sm text-slate-300">Доля выбранной аудитории, для которой выявлены соответствующие объекты окружения: {summary.supportedTargetShare}%. Это не вероятность бронирования.</p>
    <button type="button" onClick={()=>onChange(null)} className="text-sm underline text-indigo-200">Восстановить исходную стратегию ASI</button>
    <p className="text-sm text-slate-400">Пляжная аренда — отдельная высокосезонная стратегия. Близость к воде сама по себе не подтверждает пляжный спрос. Для помесячного прогноза и финансовой оптимизации нужны местные данные по бронированиям, ценам, погоде и событиям. Без этих данных автоматический рыночный прогноз не рассчитан.</p>
  </section>;
}
