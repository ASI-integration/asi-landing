import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe,it,expect } from 'vitest';
import { LocationSpatialContext } from '../LocationSpatialContext';
import { buildAnalysis } from '@/lib/location/gravity-scoring';
import { projectVziV2Public, resolveVziV2Public } from '@/lib/location/location-score-public';
import type { MagnetItem } from '@/lib/location/types';

const lat=59.94,lon=30.32;
const venue:MagnetItem={name:'Тестовая выставочная площадка',categoryId:'convention',categoryLabel:'Выставочный центр',icon:'Э',lat:lat+.005,lon,distance:556,weight:6,permanenceType:'permanent',scopeLevel:'city',strengthClass:'strong',attractionScore:5};
describe('Location interactive context',()=>{
  it('renders actual H3 boundaries and mapped venue distances without inventing schedules',()=>{
    const a=buildAnalysis([],lat,lon);a.magnets=[venue];
    const html=renderToStaticMarkup(React.createElement(LocationSpatialContext,{analysis:a,lat,lon}));
    expect(html).toContain('<polygon');
    expect(html).toContain('Тестовая выставочная площадка');
    expect(html).toContain('556 м');
    expect(html).toContain('Радиус анализа');
    expect(html).toContain('Календарь праздников и выходных РФ');
    expect(html).toContain('Целевая аудитория и сезонность');
    expect(html).toContain('Восстановить исходную стратегию ASI');
    expect(html).toContain('Годовая доходность и инвестиционная оценка');
    expect(html).toContain('Итоговое заключение ASI');
    expect(html).toContain('Экономическая целесообразность приобретения пока не установлена');
    expect(html).toContain('Официальные городские мероприятия');
    expect(html).toContain('Сезонные факторы');
    expect(html).toContain('Доходность не рассчитана');
    expect(html).toContain('Восстановить автоматический календарь ASI');
    expect(html).toContain('Подтверждённый краткосрочный прогноз погоды и рыночное влияние мероприятий пока недоступны');
    expect(html).toContain('не рассчитано');
  });
  it('empty data is not treated as absence of demand',()=>{
    const html=renderToStaticMarkup(React.createElement(LocationSpatialContext,{analysis:buildAnalysis([],lat,lon),lat,lon}));
    expect(html).not.toContain('<polygon');
    expect(html).toContain('Это не означает отсутствие спроса');
  });
  it('normalizes legacy cached public labels without changing the numerical result',()=>{
    const p=resolveVziV2Public({vziV2Public:{status:'published',score:71,interval:null,labelRu:'ВЗИ: 71 из 100',explanationRu:'ВЗИ по геоданным'}});
    expect(p?.score).toBe(71);
    expect(p?.labelRu).toContain('71%');
    expect(JSON.stringify(p)).not.toContain('ВЗИ');
  });
  it('public percentage has no internal acronym',()=>{
    const a=buildAnalysis([],lat,lon,{vziV2:{sources:1,allowlist:1,geocode:1}});
    const p=projectVziV2Public(a.vziV2!);
    expect(p.labelRu).toContain('%');
    expect(p.labelRu+p.explanationRu).not.toContain('ВЗИ');
  });
});
