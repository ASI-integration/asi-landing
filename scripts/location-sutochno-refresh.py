#!/usr/bin/env python3
"""Daily refresh, disabled until an explicit provider-use approval record exists.
Run only in the product data workspace. No paid calls, no production deployment.
"""
import argparse, datetime as dt, fcntl, json, os, stat, tempfile
from pathlib import Path
from importlib.machinery import SourceFileLoader

feed=SourceFileLoader("asi_location_feed",str(Path(__file__).with_name("location-sutochno-feed-import.py"))).load_module()
UTC=dt.timezone.utc
def stamp(s):
    v=dt.datetime.fromisoformat(s)
    if v.tzinfo is None:raise ValueError("timezone required")
    return v.astimezone(UTC)
def approval_ok(a,now):
    try:
        return (a["schema"]=="asi-market-source-approval-v1" and a["status"]=="approved"
          and a["sourceUrl"]==feed.URL and a["scope"]=="daily_fetch_and_aggregate_commercial_analytics"
          and isinstance(a["providerPermissionRef"],str) and bool(a["providerPermissionRef"].strip())
          and stamp(a["approvedAt"])<=now<stamp(a["expiresAt"]))
    except (ValueError,TypeError,KeyError,AttributeError):return False
def read_json(p,limit=65536):
    with open(p,"rb") as f:
        data=f.read(limit+1)
    if len(data)>limit:raise ValueError("file too large")
    return json.loads(data)
def read_approval(path):
    info=path.stat()
    if not stat.S_ISREG(info.st_mode) or info.st_mode&0o022:raise ValueError("untrusted approval file mode")
    return read_json(path)
def atomic_json(path,value):
    fd,tmp=tempfile.mkstemp(prefix=".state-",dir=path.parent)
    try:
        with os.fdopen(fd,"w") as f:
            json.dump(value,f,separators=(",",":"));f.flush();os.fsync(f.fileno())
        os.replace(tmp,path)
    finally:
        if os.path.exists(tmp):os.unlink(tmp)
def refresh(folder,approval,now=None,fetch=None):
    now=now or dt.datetime.now(UTC)
    fetch=fetch or feed.fetch_verified
    folder=Path(folder);approval=Path(approval)
    try:
        if not approval_ok(read_approval(approval),now):return "WAIT_SOURCE_PERMISSION"
    except (OSError,ValueError,TypeError):return "WAIT_SOURCE_PERMISSION"
    if not folder.is_dir() or stat.S_IMODE(folder.stat().st_mode)&0o077:raise ValueError("private data directory required")
    # Reserve one attempt per Moscow civil day before any network call.
    day=(now+dt.timedelta(hours=3)).date().isoformat()
    lock=folder/"refresh.lock";state=folder/"refresh-state.json";output=folder/"sutochno-offers.json"
    with open(lock,"a+") as lk:
        try:fcntl.flock(lk,fcntl.LOCK_EX|fcntl.LOCK_NB)
        except BlockingIOError:return "BUSY"
        if state.exists():
            previous=read_json(state)
            if previous.get("attemptDay","")>=day:return "ALREADY_ATTEMPTED"
        if not approval_ok(read_approval(approval),now):return "WAIT_SOURCE_PERMISSION"
        atomic_json(state,{"attemptDay":day,"status":"STARTED","at":now.isoformat()})
        try:
            result=fetch()
            if result.get("coverage")!="complete_feed" or result.get("sourceVerification")!="verified_full_http" or result.get("sourceUrl")!=feed.URL or not result.get("rows"):raise ValueError("unverified result")
            generation=stamp(result["generationAt"])
            if generation>now+dt.timedelta(minutes=5) or now-generation>dt.timedelta(hours=72):raise ValueError("invalid generation")
            if output.exists():
                old=read_json(output,64*1024*1024)
                if generation<=stamp(old["generationAt"]):
                    atomic_json(state,{"attemptDay":day,"status":"UNCHANGED","generationAt":old["generationAt"]})
                    return "UNCHANGED"
            # Recheck source-use authorization before publication.
            if not approval_ok(read_approval(approval),dt.datetime.now(UTC) if fetch is feed.fetch_verified else now):raise ValueError("permission expired")
            feed.publish_result(result,str(output))
            atomic_json(state,{"attemptDay":day,"status":"UPDATED","generationAt":result["generationAt"]})
            return "UPDATED"
        except Exception:
            atomic_json(state,{"attemptDay":day,"status":"FAILED_RETAINED_PREVIOUS"})
            return "FAILED_RETAINED_PREVIOUS"

if __name__=="__main__":
    p=argparse.ArgumentParser()
    p.add_argument("--data-dir",required=True);p.add_argument("--approval-file",required=True)
    a=p.parse_args()
    result=refresh(a.data_dir,a.approval_file)
    print(result)
    raise SystemExit(1 if result=="FAILED_RETAINED_PREVIOUS" else 0)
