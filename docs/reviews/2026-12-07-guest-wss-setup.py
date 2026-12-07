import pathlib,subprocess,uuid,time,json,hashlib,sys,os,base64,tarfile,shutil
os.umask(0o077)
root=pathlib.Path(__file__).resolve().parent
base=pathlib.Path('/home/administrator/asi-eng03-pg-claim-ba5z5txe')
candidate=pathlib.Path('/home/administrator/asi-guest-binding-local-20261207/guest-finance-binding.CANDIDATE.sql')
assert hashlib.sha256(candidate.read_bytes()).hexdigest()=='19435fdab88adaa52286f672f9f5e4ba40496f3c54f23681bc683de8e5886915'
bundle=base64.b64decode((root/'guest-wss-bundle.b64').read_text().strip(),validate=True)
assert hashlib.sha256(bundle).hexdigest()=='81c9e43891b62cb3c3dd48d24301ab53df57eb2329a6fe9416e266b981d4fd75'
(root/'bundle.tgz').write_bytes(bundle)
with tarfile.open(root/'bundle.tgz') as t:
 for m in t.getmembers():
  assert m.isfile() and pathlib.Path(m.name).name==m.name and m.name.endswith('.js')
  (root/m.name).write_bytes(t.extractfile(m).read())
gate=pathlib.Path('/home/administrator/asi-eng01-tls-fence-oihqhi1u/global_spend_gate.py').read_bytes()
assert hashlib.sha256(gate).hexdigest()=='13ae3b662fc67edda37b1bacce46370fafb9728357e655ce6c7e3aeaef6d75a0'
s=gate.decode();old='phase not in ("CODEX","INDEPENDENT_REVIEW","DISCOVERY","BUILD","API_FALLBACK")';assert s.count(old)==1
(root/'global_spend_gate.py').write_text(s.replace(old,'phase not in ("CODEX","INDEPENDENT_REVIEW","DISCOVERY","BUILD","API_FALLBACK","VOICE_TTS")'))
cert=root/'fixture-cert.pem';key=root/'fixture-key.pem'
subprocess.run(['openssl','req','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN=localhost','-addext','subjectAltName=DNS:localhost','-keyout',str(key),'-out',str(cert)],check=True,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
sock=root/'pgsocket';sock.mkdir();sock.chmod(0o777)
name='asi-guest-wss-'+uuid.uuid4().hex[:12];created=False
def run(args,data=None):return subprocess.run(args,input=data,text=True,capture_output=True,timeout=30)
def pg(sql):
 r=run(['podman','exec','-i',name,'psql','-X','-qAt','-v','ON_ERROR_STOP=1','-U','postgres','-d','postgres'],sql)
 if r.returncode:raise RuntimeError(r.stderr[:1600])
 return r.stdout.strip()
A='10000000-0000-4000-8000-000000000001';S='20000000-0000-4000-8000-000000000001'
H=hashlib.sha256(json.dumps([A,'telegram','42'],separators=(',',':')).encode()).hexdigest()
try:
 r=run(['podman','run','--pull=never','--network','none','--name',name,'-v',str(sock)+':/var/run/postgresql:Z','-d','-e','POSTGRES_HOST_AUTH_METHOD=trust','docker.io/library/postgres:17.11','postgres','-c','listen_addresses='])
 if r.returncode:raise RuntimeError(r.stderr[:800])
 created=True
 for _ in range(60):
  if run(['podman','exec',name,'pg_isready','-U','postgres']).returncode==0:
   try:
    if pg('SELECT 1;')=='1':break
   except RuntimeError:pass
  time.sleep(.25)
 else:raise RuntimeError('PG not ready')
 pg("""CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN;
 CREATE TABLE public.guest_memory_profiles(account_id uuid NOT NULL,guest_id text NOT NULL,last_seen_at timestamptz NOT NULL,PRIMARY KEY(account_id,guest_id));
 CREATE TABLE public.guest_memory_channel_bindings(account_id uuid NOT NULL,guest_id text NOT NULL,channel text NOT NULL,external_ref_hash text NOT NULL,verified_at timestamptz NOT NULL,PRIMARY KEY(account_id,channel,external_ref_hash),FOREIGN KEY(account_id,guest_id) REFERENCES public.guest_memory_profiles ON DELETE CASCADE);
 ALTER TABLE public.guest_memory_profiles ENABLE ROW LEVEL SECURITY;
 ALTER TABLE public.guest_memory_channel_bindings ENABLE ROW LEVEL SECURITY;""")
 for n in ('20261206140000_comm_voice_spend_gate.sql','20261207100000_comm_voice_dispatch_claim.sql'):pg((base/n).read_text())
 pg(candidate.read_text())
 pg(f"""CREATE ROLE fixture_authorizer LOGIN NOINHERIT; CREATE ROLE fixture_executor LOGIN NOINHERIT;
 GRANT service_role TO fixture_authorizer; GRANT asi_comm_dispatch_executor TO fixture_executor;
 INSERT INTO public.guest_memory_profiles VALUES('{A}','guest-1',clock_timestamp());
 INSERT INTO public.guest_memory_channel_bindings VALUES('{A}','guest-1','telegram','{H}',clock_timestamp());
 INSERT INTO asi_comm_finance.session_binding(id,purpose,account_id,property_id,booking_id,active,guest_id,guest_channel,guest_external_ref_hash,guest_proof_at,guest_scope_expires_at)
 SELECT '{S}','guest','{A}','property-1','booking-1',true,'guest-1','telegram','{H}',verified_at,clock_timestamp()+interval '1 hour' FROM public.guest_memory_channel_bindings;
 INSERT INTO asi_comm_finance.rate VALUES('rate','cloudru','GigaChat/SaluteSpeech','tts','RUB',10000,1,0,10000,0,clock_timestamp()+interval '1 hour',true);
 INSERT INTO asi_comm_finance.cap VALUES('global','*',1000000),('daily','*',1000000),('monthly','*',1000000),('account','{A}',1000000),('session','{S}',1000000),('property',jsonb_build_array('{A}','property-1')::text,1000000),('booking',jsonb_build_array('{A}','property-1','booking-1')::text,1000000);
 UPDATE asi_comm_finance.gate SET enabled=true,hold=false;""")
 print('POSTGRES_SOCKET_NETWORK_NONE', (sock/'.s.PGSQL.5432').exists(),flush=True)
 result=subprocess.run(['/usr/bin/node',str(root/'guest-wss-runner.cjs')],env={'HOME':str(root),'PATH':'/usr/bin:/bin','PYTHONDONTWRITEBYTECODE':'1'},timeout=120)
 print('NODE_EXIT',result.returncode,flush=True);assert result.returncode==0
finally:
 if created:
  r=run(['podman','rm','-f','-v',name]);print('FIXTURE_REMOVED',r.returncode==0,flush=True)
 key.unlink(missing_ok=True);cert.unlink(missing_ok=True)
