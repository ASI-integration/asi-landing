"""Loopback-only transport candidate for existing StopCock. Not a production route."""
import base64,contextlib,hashlib,ipaddress,json,os,pathlib,re,select,socket,ssl,sqlite3,struct,sys,threading,time
from contextlib import closing
from global_spend_gate import StopCock
ROOT=pathlib.Path(__file__).resolve().parent
GUID=b'258EAFA5-E914-47DA-95CA-C5AB0DC85B11'
MAX_MSG=4*1024*1024;MAX_PCM=48000*90
def bad():raise RuntimeError('LOCAL_WSS_UNKNOWN_NO_REPLAY')
def remaining(deadline):
 r=deadline-time.monotonic()
 if r<=0:bad()
 return r
def exact(s,n,deadline):
 out=bytearray()
 while len(out)<n:
  s.settimeout(remaining(deadline));chunk=s.recv(n-len(out))
  if not chunk:bad()
  out.extend(chunk)
 return bytes(out)
def headers(s,deadline):
 b=bytearray()
 while not b.endswith(b'\r\n\r\n'):
  if len(b)>=8192:bad()
  b.extend(exact(s,1,deadline))
 lines=bytes(b[:-4]).split(b'\r\n');h={}
 for line in lines[1:]:
  k,sep,v=line.partition(b':');k=k.lower()
  if not sep or k in h:bad()
  h[k]=v.strip()
 return lines[0],h
def accept(k):return base64.b64encode(hashlib.sha1(k+GUID).digest())
def frame(payload,op=1,fin=True,masked=False):
 n=len(payload)
 if n>MAX_MSG or (op>=8 and (n>125 or not fin)):bad()
 b=bytes([(128 if fin else 0)|op])
 b+=bytes([(128 if masked else 0)|(n if n<126 else 126 if n<=65535 else 127)])
 if 126<=n<=65535:b+=struct.pack('!H',n)
 elif n>65535:b+=struct.pack('!Q',n)
 if not masked:return b+payload
 m=os.urandom(4);return b+m+bytes(v^m[i%4] for i,v in enumerate(payload))
def read_frame(s,masked,deadline):
 a,b=exact(s,2,deadline);fin=bool(a&128);op=a&15;n=b&127
 if a&112 or bool(b&128)!=masked or op not in (0,1,2,8,9,10):bad()
 if n==126:
  n=struct.unpack('!H',exact(s,2,deadline))[0]
  if n<126:bad()
 elif n==127:
  n=struct.unpack('!Q',exact(s,8,deadline))[0]
  if n<=65535:bad()
 if n>MAX_MSG or (op>=8 and (not fin or n>125)):bad()
 m=exact(s,4,deadline) if masked else b'';p=exact(s,n,deadline)
 return fin,op,bytes(v^m[i%4] for i,v in enumerate(p)) if masked else p
def hold(p):
 with closing(sqlite3.connect(p,timeout=3)) as c:
  c.execute("UPDATE policy SET paused=1,reason='TEST_OWNER_HOLD' WHERE id=1");c.commit()
def send(g,op,phase,amount,s,data,deadline):
 s.setblocking(False)
 for off in range(0,len(data),8192):
  if not select.select([], [s], [], remaining(deadline))[1]:bad()
  g._send_tls_chunk(op,phase,amount,s,data[off:off+8192])
def local_wss_once(g,operation,phase,amount,s,payload,mode,p):
 if type(s) is not ssl.SSLSocket or not ipaddress.ip_address(s.getpeername()[0]).is_loopback or s.context.verify_mode!=ssl.CERT_REQUIRED or not s.context.check_hostname or not s.getpeercert() or s.version() not in ('TLSv1.2','TLSv1.3'):bad()
 deadline=time.monotonic()+(.7 if mode=='deadline' else 5)
 k=base64.b64encode(os.urandom(16))
 upgrade=b'GET /v1/realtime HTTP/1.1\r\nHost: localhost\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: '+k+b'\r\nAuthorization: Bearer fixture-only\r\n\r\n'
 g._claim_transport_once(operation,phase,amount)
 try:
  send(g,operation,phase,amount,s,upgrade,deadline)
  status,h=headers(s,deadline)
  if status!=b'HTTP/1.1 101 Switching Protocols' or h.get(b'upgrade',b'').lower()!=b'websocket' or b'upgrade' not in [v.strip() for v in h.get(b'connection',b'').lower().split(b',')] or h.get(b'sec-websocket-accept')!=accept(k) or any(x in h for x in (b'sec-websocket-extensions',b'sec-websocket-protocol')):bad()
  if mode=='hold-between':hold(p)
  if mode=='cancel-before-text':bad()
  send(g,operation,phase,amount,s,frame(payload,masked=True),deadline)
  chunks=[];total=0;message=bytearray();fragmented=False;rid=None
  for _ in range(4096):
   fin,op,b=read_frame(s,False,deadline)
   if op==9:
    send(g,operation,phase,amount,s,frame(b,op=10,masked=True),deadline);continue
   if op==10:continue
   if op==8 or op==2:bad()
   if op==1:
    if fragmented:bad()
    message=bytearray(b);fragmented=not fin
   elif op==0:
    if not fragmented or len(message)+len(b)>MAX_MSG:bad()
    message.extend(b);fragmented=not fin
   else:bad()
   if fragmented:continue
   e=json.loads(message.decode('utf-8','strict'));message=bytearray()
   if not isinstance(e,dict) or not isinstance(e.get('type'),str) or e['type']=='error':bad()
   response=e.get('response',{})
   x=e.get('response_id') or (response.get('id') if isinstance(response,dict) else None)
   if x is not None:
    if not isinstance(x,str) or not x or len(x)>128 or (rid is not None and x!=rid):bad()
    rid=x
   if e['type']=='response.output_audio.delta':
    if rid is not None and x!=rid:bad()
    d=e.get('delta')
    if not isinstance(d,str) or not d:bad()
    pcm=base64.b64decode(d,validate=True)
    if base64.b64encode(pcm).decode()!=d or not pcm or total+len(pcm)>MAX_PCM:bad()
    chunks.append(pcm);total+=len(pcm)
   elif e['type']=='response.done':
    if not isinstance(response,dict) or response.get('status')!='completed' or not total or total%2 or (rid is not None and x!=rid):bad()
    result=b''.join(chunks)
    g.settle(operation,phase,amount) # fixture only: retain maximum, no refund
    return result
  bad()
 except BaseException:
  with contextlib.suppress(Exception):g.settle(operation,phase,None)
  raise
 finally:s.close()
def load_path(name):
 if not isinstance(name,str) or not re.fullmatch(r'[a-z0-9-]{1,60}',name):bad()
 return ROOT/('fixture-'+name+'.sqlite3')
def dispatch(p,cap,d):
 req=d['request'];a=req['attempt'];grant=req['reservation'];w=d['wire'];mode=d.get('mode','normal')
 if mode not in ('normal','hold-after-claim','hold-between','bad-upgrade','lost','bad-id','partial','cancel-before-text','deadline'):bad()
 keys=('requestId','sessionId','rateId','provider','model','operation','purpose','inputUnits','outputUnits','payload')
 h=hashlib.sha256(json.dumps([a[k] for k in keys],ensure_ascii=False,separators=(',',':')).encode()).hexdigest()
 if not re.fullmatch(r'[a-f0-9-]{36}',a['requestId']) or grant['requestId']!=a['requestId'] or grant['requestHash']!=h or w['requestHash']!=h or grant['currency']!='RUB':bad()
 if (a['provider'],a['model'],a['operation'])!=('cloudru','GigaChat/SaluteSpeech','tts') or any(grant[k]!=a[k] for k in ('provider','model','operation')) or req['wireVersion']!='asi-voice-wss-1':bad()
 if type(grant['maximumMicros']) is not int or not 0<grant['maximumMicros']<=9007199254740991:bad()
 amount=(grant['maximumMicros']+9999)//10000
 if amount!=req['minimumGlobalKopecks'] or w['endpoint']!='wss://foundation-models.api.cloud.ru/v1/realtime' or w['transport']!='websocket' or w['authKind']!='bearer':bad()
 body=base64.b64decode(w['body'],validate=True)
 if body!=a['payload'].encode() or not 0<len(body)<=40000 or len(body)!=w['contentLength'] or hashlib.sha256(body).hexdigest()!=w['wireBodySha256'] or w['maxResponseBytes']!=MAX_PCM:bad()
 e=json.loads(body);m=e['response']['input'][0]['content'][0]['text']
 if e['response']['audio']['output']['voice'] not in ('Bab-Debate','Bab-Freespeech') or len(m.encode())!=a['inputUnits'] or a['outputUnits']!=0:bad()
 gate=StopCock(p,cap);operation='asi-voice-'+a['requestId'];phase='VOICE_TTS'
 if mode=='hold-after-claim':hold(p)
 if not gate.reserve(operation,phase,amount):bad()
 listener=socket.socket();listener.bind(('127.0.0.1',0));listener.listen(1);listener.settimeout(5)
 server=ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER);server.load_cert_chain(ROOT/'fixture-cert.pem',ROOT/'fixture-key.pem')
 errors=[]
 def mark(ext):(ROOT/(p.stem+'-'+a['requestId']+'.'+ext)).write_text(h)
 def peer():
  try:
   c,_=listener.accept()
   with server.wrap_socket(c,server_side=True) as ss:
    deadline=time.monotonic()+6
    line,hdr=headers(ss,deadline)
    if line!=b'GET /v1/realtime HTTP/1.1' or hdr.get(b'authorization')!=b'Bearer fixture-only':bad()
    mark('upgrade')
    v=b'invalid' if mode=='bad-upgrade' else accept(hdr[b'sec-websocket-key'])
    ss.sendall(b'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: '+v+b'\r\n\r\n')
    fin,op,actual=read_frame(ss,True,deadline)
    if not fin or op!=1 or actual!=body:bad()
    mark('received')
    if mode=='lost':return
    if mode=='deadline':time.sleep(1.0);return
    ss.sendall(frame(b'fixture-ping',op=9))
    if read_frame(ss,True,deadline)!=(True,10,b'fixture-ping'):bad()
    mark('pong')
    first=json.dumps({'type':'response.output_audio.delta','response_id':'fixture-1','delta':'AAEC'},separators=(',',':')).encode()
    ss.sendall(frame(first[:20],fin=False)+frame(first[20:],op=0))
    if mode!='partial':ss.sendall(frame(b'{"type":"response.output_audio.delta","response_id":"fixture-1","delta":"Aw=="}'))
    rid='wrong' if mode=='bad-id' else 'fixture-1'
    ss.sendall(frame(json.dumps({'type':'response.done','response':{'id':rid,'status':'completed'}},separators=(',',':')).encode()))
  except (RuntimeError,OSError,ValueError) as ex:errors.append(type(ex).__name__)
  finally:listener.close()
 t=threading.Thread(target=peer,daemon=True);t.start();tls=None
 try:
  ctx=ssl.create_default_context(cafile=str(ROOT/'fixture-cert.pem'))
  tls=ctx.wrap_socket(socket.create_connection(listener.getsockname(),timeout=4),server_hostname='localhost')
  pcm=local_wss_once(gate,operation,phase,amount,tls,body,mode,p)
  t.join(7)
  if t.is_alive() or errors or not (ROOT/(p.stem+'-'+a['requestId']+'.received')).exists():bad()
  return {'status':'completed','requestId':a['requestId'],'requestHash':h,'globalReservationId':operation+':'+phase,'reservedKopecks':amount,'wireVersion':'asi-voice-wss-1','websocketStatus':'completed','contentType':'audio/pcm','bytes':base64.b64encode(pcm).decode()}
 except BaseException:
  with contextlib.suppress(Exception):gate.settle(operation,phase,None)
  raise
 finally:
  if tls:tls.close()
  t.join(7)
  if t.is_alive():bad()
def main():
 d=json.load(sys.stdin);p=load_path(d['scenario']);action=d['action']
 if action=='init':
  if p.exists() or type(d['cap']) is not int or d['cap'] not in (0,1000):bad()
  StopCock(p,d['cap']);return {'ok':True}
 if not p.is_file():bad()
 with closing(sqlite3.connect(p.as_uri()+'?mode=ro',uri=True)) as c:
  cap,paused,reason=c.execute('SELECT cap,paused,reason FROM policy WHERE id=1').fetchone()
  if action=='status':
   calls=c.execute('SELECT operation,phase,reserved,actual,status FROM calls ORDER BY operation').fetchall()
   table=c.execute("SELECT 1 FROM sqlite_master WHERE name='dispatch_claims'").fetchone()
   claims=c.execute('SELECT count(*) FROM dispatch_claims').fetchone()[0] if table else 0
   return {'cap':cap,'paused':bool(paused),'calls':calls,'claims':claims,**{ext:len(list(ROOT.glob(p.stem+'-*.'+ext))) for ext in ('upgrade','received','pong')}}
 if action=='dispatch':return dispatch(p,cap,d)
 bad()
if __name__=='__main__':
 try:print(json.dumps(main()))
 except Exception as exc:
  print(type(exc).__name__+': LOCAL_WSS_DENIED_OR_UNKNOWN',file=sys.stderr);sys.exit(1)
