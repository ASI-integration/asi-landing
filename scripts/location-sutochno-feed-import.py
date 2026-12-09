#!/usr/bin/env python3
"""Stream a complete documented Sutochno YRL feed into a minimal local snapshot.
No network, no contact details, no raw XML persistence. Atomic publication only
after successful parsing of the entire input; a byte range is NOT a snapshot.
"""
import argparse, datetime as dt, json, math, os, re, sys, tempfile, time, urllib.request
from xml.parsers import expat

NS="http://webmaster.yandex.ru/schemas/feed/realty/2010-06"
URL="https://static.sutochno.ru/doc/files/xml/yrl_searchapp.xml"
FIELDS={"type","property-type","category","rooms","price/value","price/currency","price/period","location/country","location/latitude","location/longitude"}
MAX_BYTES=3_200_000_000
MAX_ROWS=750_000

def build(stream, now=None, max_bytes=MAX_BYTES):
    now=now or dt.datetime.now(dt.timezone.utc)
    parser=expat.ParserCreate("UTF-8"," ")
    stack=[]; fields={}; rows={}; conflicted=set(); seen=set()
    generation=None; active=None; chunks=[]; text_size=0; record_count=0; skipped=0; total=0; root_closed=False
    def reject(*args): raise ValueError("DTD/entity not permitted")
    parser.StartDoctypeDeclHandler=reject
    parser.EntityDeclHandler=reject
    parser.ExternalEntityRefHandler=reject
    def start(name, attrs):
        nonlocal active,chunks,text_size,fields,record_count
        if not name.startswith(NS+" "): raise ValueError("unexpected namespace")
        local=name.split(" ",1)[1]
        stack.append(local)
        if len(stack)>32: raise ValueError("nesting limit")
        if len(stack)==1 and local!="realty-feed": raise ValueError("wrong root")
        if len(stack)==2 and local=="offer":
            record_count+=1
            if record_count>MAX_ROWS: raise ValueError("offer limit")
            fields={"id":attrs.get("internal-id","")}
        path="/".join(stack[2:]) if len(stack)>=3 and stack[1]=="offer" else ""
        if path in FIELDS or stack==["realty-feed","generation-date"]:
            active=tuple(stack);chunks=[];text_size=0
    def chars(data):
        nonlocal text_size
        if active is not None and tuple(stack)==active:
            text_size+=len(data)
            if text_size>512: raise ValueError("field length")
            chunks.append(data)
    def end(name):
        nonlocal active,generation,skipped,root_closed
        if active is not None and tuple(stack)==active:
            value="".join(chunks).strip()
            if stack==["realty-feed","generation-date"]:
                if generation is not None: raise ValueError("duplicate generation date")
                generation=value
            else:
                key="/".join(stack[2:])
                if key in fields: raise ValueError("duplicate scalar")
                fields[key]=value
            active=None
        if stack==["realty-feed","offer"]:
            try:
                ident=fields["id"]
                if not re.fullmatch(r"[0-9]{1,20}",ident):raise ValueError()
                if fields.get("type")!="аренда" or fields.get("property-type")!="жилая" or fields.get("category") not in {"flat","house","room"} or fields.get("price/currency")!="RUB" or fields.get("price/period")!="день" or fields.get("location/country")!="Россия":raise ValueError()
                lat=float(fields["location/latitude"]);lon=float(fields["location/longitude"]);price=float(fields["price/value"])
                if not (-90<=lat<=90 and -180<=lon<=180 and 0<price<=1e7 and math.isfinite(price)):raise ValueError()
                room=fields.get("rooms","");rooms=int(room) if re.fullmatch(r"\d{1,2}",room) else None
                if rooms is not None and rooms>30:rooms=None
                # Retain no names, street addresses, phones, descriptions or listing IDs in published rows.
                row=[round(lat,4),round(lon,4),round(price,2),fields["category"],rooms]
                if ident in seen and rows.get(ident)!=row:conflicted.add(ident)
                seen.add(ident);rows[ident]=row
            except (ValueError,KeyError,OverflowError):skipped+=1
        if stack==["realty-feed"]:root_closed=True
        stack.pop()
    parser.StartElementHandler=start;parser.EndElementHandler=end;parser.CharacterDataHandler=chars
    while True:
        chunk=stream.read(65536)
        if not chunk:break
        total+=len(chunk)
        if total>max_bytes:raise ValueError("input byte limit")
        parser.Parse(chunk,False)
    parser.Parse(b"",True)
    if not root_closed or not generation or not record_count:raise ValueError("incomplete or empty feed")
    stamp=dt.datetime.fromisoformat(generation)
    if stamp.tzinfo is None or stamp>now+dt.timedelta(minutes=5) or now-stamp>dt.timedelta(hours=72):raise ValueError("stale or future feed")
    values=[row for ident,row in rows.items() if ident not in conflicted]
    if not values:raise ValueError("no eligible offers")
    return {"schema":"asi-sutochno-offer-snapshot-v1","sourceUrl":URL,"generationAt":stamp.astimezone(dt.timezone.utc).isoformat(),"coverage":"unverified_input","inputBytes":total,"recordsRead":record_count,"skipped":skipped,"conflictingIds":len(conflicted),"rows":values}

def publish_result(result,output_file):
    folder=os.path.dirname(os.path.abspath(output_file))
    fd,tmp=tempfile.mkstemp(prefix=".sutochno-",dir=folder)
    try:
        with os.fdopen(fd,"w",encoding="utf-8") as file:
            json.dump(result,file,ensure_ascii=False,separators=(",",":"),allow_nan=False);file.flush();os.fsync(file.fileno())
        os.replace(tmp,output_file)
    finally:
        if os.path.exists(tmp):os.unlink(tmp)
    return {k:v for k,v in result.items() if k!="rows"}|{"eligible":len(result["rows"])}

class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        raise ValueError("redirect not permitted")

def fetch_verified(timeout_seconds=150):
    deadline=time.monotonic()+timeout_seconds
    opener=urllib.request.build_opener(NoRedirect())
    req=urllib.request.Request(URL,headers={"User-Agent":"ASI-Global-Location/1.0","Accept-Encoding":"identity","Accept":"text/xml, application/xml"})
    with opener.open(req,timeout=12) as res:
        length=int(res.headers.get("Content-Length","0"))
        mime=res.headers.get("Content-Type","").split(";")[0].strip().lower()
        if res.status!=200 or res.geturl()!=URL or res.headers.get("Content-Encoding","identity")!="identity" or mime not in {"text/xml","application/xml"} or not 1<=length<=MAX_BYTES:
            raise ValueError("unverified HTTP feed")
        class Bounded:
            count=0
            next_log=256*1024*1024
            def read(self,n):
                if time.monotonic()>deadline:raise TimeoutError("feed elapsed limit")
                b=res.read(n);self.count+=len(b)
                if self.count>length:raise ValueError("response length exceeded")
                if self.count>=self.next_log:
                    print("STREAM_BYTES",self.count,"OF",length,flush=True,file=sys.stderr)
                    self.next_log+=256*1024*1024
                return b
        stream=Bounded()
        result=build(stream,max_bytes=length)
        if stream.count!=length or result["inputBytes"]!=length:raise ValueError("incomplete HTTP body")
        result["coverage"]="complete_feed"
        result["sourceVerification"]="verified_full_http"
        result["observedAt"]=dt.datetime.now(dt.timezone.utc).isoformat()
        return result

if __name__=="__main__":
    cli=argparse.ArgumentParser()
    mode=cli.add_mutually_exclusive_group(required=True)
    mode.add_argument("--input")
    mode.add_argument("--fetch",action="store_true")
    cli.add_argument("--output",required=True)
    cli.add_argument("--timeout-seconds",type=int,default=150)
    args=cli.parse_args()
    if not 1<=args.timeout_seconds<=180:cli.error("timeout must be 1..180 seconds")
    if args.fetch:
        result=fetch_verified(args.timeout_seconds)
    else:
        with (sys.stdin.buffer if args.input=="-" else open(args.input,"rb")) as source:
            result=build(source)
    print(json.dumps(publish_result(result,args.output),ensure_ascii=False),flush=True)
