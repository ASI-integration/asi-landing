import datetime as dt,json,tempfile,unittest
from pathlib import Path
from importlib.machinery import SourceFileLoader
m=SourceFileLoader("refresh",str(Path(__file__).with_name("location-sutochno-refresh.py"))).load_module()
NOW=dt.datetime(2026,12,8,7,tzinfo=dt.timezone.utc)
class RefreshTests(unittest.TestCase):
 def setUp(self):
    self.tmp=tempfile.TemporaryDirectory();self.folder=Path(self.tmp.name);self.approval=self.folder/"approval.json";self.calls=0
 def tearDown(self):self.tmp.cleanup()
 def allow(self):
    self.approval.write_text(json.dumps({"schema":"asi-market-source-approval-v1","status":"approved","sourceUrl":m.feed.URL,"scope":"daily_fetch_and_aggregate_commercial_analytics","providerPermissionRef":"TEST_FIXTURE_NOT_REAL_PERMISSION","approvedAt":"2026-12-01T00:00:00Z","expiresAt":"2026-12-31T00:00:00Z"}))
 def fetch(self):
    self.calls+=1
    return {"schema":"asi-sutochno-offer-snapshot-v1","sourceUrl":m.feed.URL,"coverage":"complete_feed","sourceVerification":"verified_full_http","generationAt":"2026-12-07T06:00:00Z","rows":[[59.94,30.32,4000,"flat",1]]}
 def runrefresh(self,now=NOW,fetch=None):return m.refresh(self.folder,self.approval,now,fetch or self.fetch)
 def test_no_permission_no_network(self):
    self.assertEqual(self.runrefresh(),"WAIT_SOURCE_PERMISSION");self.assertEqual(self.calls,0)
 def test_one_attempt_per_day_and_no_regression(self):
    self.allow();self.assertEqual(self.runrefresh(),"UPDATED");self.assertEqual(self.runrefresh(),"ALREADY_ATTEMPTED");self.assertEqual(self.calls,1)
    old=(self.folder/"sutochno-offers.json").read_bytes()
    self.assertEqual(self.runrefresh(NOW+dt.timedelta(days=1)),"UNCHANGED")
    self.assertEqual((self.folder/"sutochno-offers.json").read_bytes(),old)
 def test_failed_attempt_retains_previous(self):
    self.allow();self.assertEqual(self.runrefresh(),"UPDATED")
    old=(self.folder/"sutochno-offers.json").read_bytes()
    def fail():raise OSError()
    self.assertEqual(self.runrefresh(NOW+dt.timedelta(days=1),fail),"FAILED_RETAINED_PREVIOUS")
    self.assertEqual((self.folder/"sutochno-offers.json").read_bytes(),old)
    self.assertEqual(self.runrefresh(NOW+dt.timedelta(days=1)),"ALREADY_ATTEMPTED")
 def test_revoked_permission(self):
    self.allow();self.approval.unlink();self.assertEqual(self.runrefresh(),"WAIT_SOURCE_PERMISSION")
 def test_unverified_result(self):
    self.allow();self.assertEqual(self.runrefresh(fetch=lambda:{"rows":[1]}),"FAILED_RETAINED_PREVIOUS")
    self.assertFalse((self.folder/"sutochno-offers.json").exists())
if __name__=="__main__":unittest.main()
