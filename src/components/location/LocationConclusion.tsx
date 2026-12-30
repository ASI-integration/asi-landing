import { useRenderTime } from '@/lib/ui/use-render-time';
import {buildLocationConclusion,type AnnualResult} from '@/lib/location/location-conclusion';
import type {LocationAnalysis} from '@/lib/location/types';
import type {AudienceMix} from '@/lib/location/temporal-demand';
import type {LocalOfferSummary,MarketRadius} from '@/lib/location/market-offers';
import type {RegionalSeasonality} from '@/lib/location/seasonal-context';
import type {CityCalendar} from '@/lib/location/data-sources/city-event-calendar';
const months=['январь','февраль','март','апрель','май','июнь','июль','август','сентябрь','октябрь','ноябрь','декабрь'];
const rub=(n:number)=>n.toLocaleString('ru-RU',{maximumFractionDigits:0})+' ₽';
export function LocationConclusion({analysis,mix,radius,market,regional,city,annual,recommendedAnnual}:{analysis:LocationAnalysis;mix:AudienceMix;radius:MarketRadius;market:LocalOfferSummary|null;regional:RegionalSeasonality|null;city:CityCalendar|null;annual:AnnualResult;recommendedAnnual:AnnualResult|null}){
  const now = useRenderTime();
 const result=buildLocationConclusion({analysis,mix,radius,market,regional,city,annual,recommendedAnnual,now:now});
 if(!result)return null;
 return <section aria-label="Итоговое заключение ASI" className="space-y-3 rounded-xl border border-slate-700 p-3 text-sm text-slate-300">
  <h3 className="text-xl font-semibold text-slate-100">Итоговое заключение ASI</h3>
  <p className="font-medium text-slate-100">{result.demandLabel}</p>
  <p>{result.strategy==='test_recurring_demand_strategy'?'ASI рекомендует в первую очередь проверить стратегию регулярных и необходимых поездок: в окружении выявлены соответствующие объекты.':'Пока недостаточно надёжных сведений для адресной рекомендации по регулярному спросу. Не следует считать отсутствие картографических объектов отсутствием спроса.'}</p>
  {result.segments.filter(s=>s.nearest).map(s=><p key={s.key}>{s.label}: {s.nearest!.name} — {s.nearest!.distanceM} м по прямой. Предложенная доля {s.suggestedShare}%, выбранная {s.selectedShare}%.</p>)}
  <p className="text-xs text-slate-400">Доли — стратегия привлечения, а не наблюдаемая доля гостей. Основание пока картографическое, не статистика ночёвок.</p>
  {result.beachDistanceM!==null?<p>Выявлен пляж примерно в {result.beachDistanceM} м по прямой. Отдельно оцените высокосезонный пляжный сценарий: расстояние до пляжа ещё не доказывает туристический спрос.</p>:<p>Пляжная специализация не подтверждена. Не используйте близость к воде как доказательство пляжного спроса.</p>}
  {result.season?<p>Региональный сезонный ориентир ({result.season.years.join(', ')}): максимум — {months[result.season.highMonth-1]} ({result.season.highIndex}), минимум — {months[result.season.lowMonth-1]} ({result.season.lowIndex}){result.season.ratio!==null?', отношение '+result.season.ratio+' раза':''}. Это историческая статистика региона, не загрузка квартиры. {result.touristShare>=50?'В выбранной туристической стратегии отдельно проверьте зимнюю выручку и резерв расходов.':'Проверьте, могут ли регулярные поездки компенсировать слабые месяцы.'}</p>:<p>Региональная сезонность не подтверждена.</p>}
  <p>{result.city?'В подключённом разделе городской афиши: '+result.city.announcedEvents+' записей. Это частичный календарь; надбавка за события не рассчитана.':'Городская афиша не подтверждена.'} Климатические нормы показаны отдельно; реакция местного спроса на погоду пока не измерена.</p>
  {result.pricing?<p>Сопоставимые объявления: {result.pricing.offerCount} в радиусе {result.pricing.radiusKm} км, {result.pricing.category==='flat'?'квартиры':result.pricing.category==='house'?'дома':'комнаты'}, {result.pricing.rooms===null?'любое число комнат':'комнат: '+result.pricing.rooms}. Центральный диапазон заявленных цен: {rub(result.pricing.p25Rub)}–{rub(result.pricing.p75Rub)}, медиана {rub(result.pricing.medianRub)}. Используйте диапазон как ориентир сравнения предложений, не как фактический ADR.</p>:<p>Подтверждённое актуальное ценовое окно недоступно. ASI не подставляет цены из индекса спроса.</p>}
  <p className="font-semibold text-amber-300">Экономическая целесообразность приобретения пока не установлена.</p>
  {result.financial?<div className="space-y-1">
    <p>Условная годовая выручка: {rub(result.financial.revenueRub)}; RevPAR: {rub(result.financial.revparRub)}.</p>
    {result.financial.operatingCashRub!==null&&<p>Операционный поток: {rub(result.financial.operatingCashRub)}; убыточных месяцев: {result.financial.negativeMonths}.</p>}
    {result.financial.maxPurchaseRub!==null&&<p>{result.financial.maxPurchaseRub>0?'Предельная цена по заданной цели: '+rub(result.financial.maxPurchaseRub)+'.':'При заданных расходах и цели доходности положительная цена покупки не обоснована.'}</p>}
    {result.comparison&&<p>При тех же введённых тарифах и загрузке переход к предварительной стратегии ASI меняет условную годовую выручку на {rub(result.comparison.revenueDifferenceRub)}{result.comparison.cashDifferenceRub!==null?', операционный поток — на '+rub(result.comparison.cashDifferenceRub):''}. Это сравнение допущений, не прогноз роста.</p>}
    <p className="text-xs text-slate-400">Расчёт основан на ваших допущениях и не подтверждает рыночную доходность.</p>
  </div>:<p>Для финансового вывода нужны фактические тарифы, загрузка, расходы и стоимость объекта. Не принимаем решение о покупке по одному географическому индексу.</p>}
 </section>;
}
