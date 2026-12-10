#!/usr/bin/env python3
"""Normalize the CC-BY NSСED copy of EMISS 62301, cumulative person-nights.
No network access. Only complete comparable 2023–2025 years are admitted.
Never infer apartment occupancy from regional person-nights."""
import argparse,csv,gzip,hashlib,io,json,re,os,tempfile
from pathlib import Path
PERIODS=['115 январь','M01_02 январь-февраль','122 январь-март','117 январь-апрель','121 январь-май','120 январь-июнь','119 январь-июль','116 январь-август','125 январь-сентябрь','124 январь-октябрь','123 январь-ноябрь','118 январь-декабрь']
YEARS=[2023,2024,2025]
SOURCE='https://repository.nsedc.ru/dataset/emiss_62301'
ORIGINAL='https://fedstat.ru/indicator/62301'
def normalize(raw,meta):
 m=meta['metadata']
 if m.get('name')!='emiss_62301' or m.get('license_id')!='cc-by' or m.get('dataset_granularity_ru')!='Месяц' or 'Общее количество ночевок' not in m.get('dataset_methodology_ru',''):raise ValueError('wrong source metadata')
 if hashlib.sha256(raw).hexdigest()!=meta['sha256']:raise ValueError('source checksum mismatch')
 with gzip.GzipFile(fileobj=io.BytesIO(raw)) as z:
  b=z.read(3000001)
 if len(b)>3000000:raise ValueError('decompression limit')
 reader=csv.reader(io.StringIO(b.decode('utf-8-sig')))
 if next(reader)!=['Классификатор объектов административно-территориального деления (ОКАТО)','Единица измерения','Период','2023','2024','2025','2026']:raise ValueError('unexpected header')
 groups={}
 for row in reader:
  if len(row)!=7 or row[1]!='642 единица' or row[2] not in PERIODS:raise ValueError('unexpected row')
  ident=row[0].strip().split(' ',1)
  if len(ident)!=2 or not re.fullmatch(r'\d{11}',ident[0]) or ident[0] in {'11001000000','71001000000'}:continue
  code,name=ident
  g=groups.setdefault(code,{'name':name,'rows':{}})
  if g['name']!=name or row[2] in g['rows']:raise ValueError('duplicate or conflicting region period')
  g['rows'][row[2]]=row[3:6]
 regions=[]
 for code,g in sorted(groups.items()):
  if set(g['rows'])!=set(PERIODS):continue
  result=[]
  for i,year in enumerate(YEARS):
   cumulative=[g['rows'][p][i] for p in PERIODS]
   if not all(re.fullmatch(r'\d{1,12}',n) for n in cumulative):continue
   cum=list(map(int,cumulative))
   if any(x<y for x,y in zip(cum[1:],cum[:-1])) or not 0<cum[-1]<=10**10:continue
   months=[cum[0]]+[x-y for x,y in zip(cum[1:],cum[:-1])]
   result.append({'year':year,'months':months})
  if len(result)>=2:regions.append({'code':code,'name':g['name'],'years':result})
 return {'schema':'asi-regional-night-series-v1','indicator':'collective_accommodation_person_nights','unit':'person_nights','methodologyId':'emiss-62301-2023-2025','sourceUrl':SOURCE,'originalUrl':ORIGINAL,'license':'CC BY 3.0','attribution':'Росстат / ЕМИСС; копия и подготовка данных — НЦСЭД','sourceSha256':meta['sha256'],'metadataModified':m['metadata_modified'],'regions':regions}
def write_snapshot(data,path):
 path=Path(path);fd,tmp=tempfile.mkstemp(prefix='.regional-',dir=path.parent)
 try:
  with os.fdopen(fd,'w',encoding='utf-8') as f:json.dump(data,f,ensure_ascii=False,separators=(',',':'),allow_nan=False);f.write('\n');f.flush();os.fsync(f.fileno())
  os.replace(tmp,path)
 finally:
  if os.path.exists(tmp):os.unlink(tmp)
if __name__=='__main__':
 p=argparse.ArgumentParser();p.add_argument('--csv-gz',required=True);p.add_argument('--metadata',required=True);p.add_argument('--output',required=True);a=p.parse_args()
 d=normalize(Path(a.csv_gz).read_bytes(),json.loads(Path(a.metadata).read_text()))
 if not d['regions']:raise ValueError('empty snapshot')
 write_snapshot(d,a.output)
 print('REGIONS',len(d['regions']),'YEARS',sorted(set(y['year'] for r in d['regions'] for y in r['years'])))
