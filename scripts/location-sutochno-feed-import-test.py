import datetime as dt, io, unittest
from importlib.machinery import SourceFileLoader
from pathlib import Path
m=SourceFileLoader("feed",str(Path(__file__).with_name("location-sutochno-feed-import.py"))).load_module()
NOW=dt.datetime(2026,12,8,tzinfo=dt.timezone.utc)
def offer(id="1",price="4000",period="день",currency="RUB"):
    return f'<offer internal-id="{id}"><type>аренда</type><property-type>жилая</property-type><category>flat</category><rooms>1</rooms><location><country>Россия</country><latitude>59.94</latitude><longitude>30.32</longitude><address>private</address></location><price><value>{price}</value><currency>{currency}</currency><period>{period}</period></price><sales-agent><phone>private</phone></sales-agent></offer>'
def document(body):
    return f'<realty-feed xmlns="{m.NS}"><generation-date>2026-12-07T06:03:36+03:00</generation-date>{body}</realty-feed>'.encode()
class FeedTest(unittest.TestCase):
    def runfeed(self,b):return m.build(io.BytesIO(b),NOW)
    def test_minimal_and_duplicates(self):
        r=self.runfeed(document(offer()+offer()+offer("2",period="месяц")+offer("3",currency="USD")))
        self.assertEqual(r["rows"],[[59.94,30.32,4000.0,"flat",1]])
        self.assertEqual(r["recordsRead"],4);self.assertEqual(r["skipped"],2)
        self.assertNotIn("private",str(r));self.assertNotIn("internal-id",str(r))
    def test_conflict(self):
        r=self.runfeed(document(offer()+offer(price="5000")+offer("2")))
        self.assertEqual(len(r["rows"]),1);self.assertEqual(r["conflictingIds"],1)
    def test_truncation(self):
        with self.assertRaises(Exception):self.runfeed(document(offer())[:-12])
    def test_dtd(self):
        with self.assertRaises(ValueError):self.runfeed(b'<!DOCTYPE realty-feed [<!ENTITY x "x">]>'+document(offer()))
    def test_stale(self):
        with self.assertRaises(ValueError):self.runfeed(document(offer()).replace(b'2026-12-07',b'2026-11-07'))
    def test_budget(self):
        with self.assertRaises(ValueError):m.build(io.BytesIO(document(offer())),NOW,max_bytes=20)
if __name__=="__main__":unittest.main()
