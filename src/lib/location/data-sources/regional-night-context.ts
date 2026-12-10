import snapshot from './regional-night-series-62301.json';
import {deriveRegionalSeasonality,type RegionalNightSeries} from '../seasonal-context';
const norm=(s?:string)=>s?.normalize('NFC').trim().toLocaleLowerCase('ru').replace(/ё/g,'е').replace(/\s+/g,' ')??'';
const federalNames:Record<string,string>={'45000000000':'Москва','40000000000':'Санкт-Петербург','67000000000':'Севастополь'};
const aliases:Record<string,string[]>={'45000000000':['moscow','г. москва','город москва'],'40000000000':['saint petersburg','st petersburg','г. санкт-петербург','город санкт-петербург'],'67000000000':['г. севастополь','город севастополь'],'92000000000':['Республика Татарстан'],'79000000000':['Республика Адыгея'],'98000000000':['Республика Саха','Якутия'],'32000000000':['Кемеровская область'],'71100000000':['Ханты-Мансийский автономный округ - Югра'],'71140000000':['Ямало-Ненецкий автономный округ'],'11100000000':['Ненецкий автономный округ']};
function exact(s:string,code:string,name:string){return s===norm(name)||s===norm(federalNames[code])||(aliases[code]??[]).some(a=>s===norm(a));}
export function regionalNightContext(locality?:string,adminArea1?:string){
 const a=norm(adminArea1),l=norm(locality);
 // An explicit region takes priority; do not infer a subject from arbitrary locality names.
 const matches=snapshot.regions.filter(r=>a?exact(a,r.code,r.name):!!federalNames[r.code]&&exact(l,r.code,r.name));
 if(matches.length!==1)return null;
 const r=matches[0];
 const series:RegionalNightSeries[]=r.years.map(y=>({regionId:r.code,sourceUrl:snapshot.sourceUrl,indicator:'collective_accommodation_person_nights',unit:'person_nights',methodologyId:snapshot.methodologyId,year:y.year,months:y.months}));
 const profile=deriveRegionalSeasonality(r.code,series,2025);
 return profile?{...profile,regionName:federalNames[r.code]??r.name,attribution:snapshot.attribution,originalUrl:snapshot.originalUrl,license:snapshot.license,metadataModified:snapshot.metadataModified,sourceSha256:snapshot.sourceSha256}:null;
}
