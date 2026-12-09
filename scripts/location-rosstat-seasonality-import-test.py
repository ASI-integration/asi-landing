import csv,gzip,hashlib,io,unittest
from pathlib import Path
from importlib.machinery import SourceFileLoader
m=SourceFileLoader('regional',str(Path(__file__).with_name('location-rosstat-seasonality-import.py'))).load_module()
def fixture(change=None):
 f=io.StringIO();w=csv.writer(f)
 w.writerow(['Классификатор объектов административно-территориального деления (ОКАТО)','Единица измерения','Период','2023','2024','2025','2026'])
 for i,p in enumerate(m.PERIODS):
  n=100*(i+1);r=['40000000000 Город Санкт-Петербург город федерального значения','642 единица',p,str(n),str(n*2),str(n*3),'']
  if change:r=change(i,r)
  w.writerow(r)
 raw=gzip.compress(f.getvalue().encode())
 return raw,{'sha256':hashlib.sha256(raw).hexdigest(),'metadata':{'name':'emiss_62301','license_id':'cc-by','dataset_granularity_ru':'Месяц','dataset_methodology_ru':'Общее количество ночевок','metadata_modified':'2026-11-04'}}
class TestRegional(unittest.TestCase):
 def test_differencing(self):
  r=m.normalize(*fixture())['regions'][0]
  self.assertEqual(r['years'][0]['months'],[100]*12)
  self.assertEqual([x['year'] for x in r['years']],[2023,2024,2025])
 def test_exclude_nonmonotonic(self):
  def change(i,r):
   if i==3:r[3]='1'
   return r
  r=m.normalize(*fixture(change))['regions'][0]
  self.assertEqual([x['year'] for x in r['years']],[2024,2025])
 def test_checksum(self):
  raw,meta=fixture();meta['sha256']='bad'
  with self.assertRaises(ValueError):m.normalize(raw,meta)
 def test_licence(self):
  raw,meta=fixture();meta['metadata']['license_id']='unknown'
  with self.assertRaises(ValueError):m.normalize(raw,meta)
if __name__=='__main__':unittest.main()
