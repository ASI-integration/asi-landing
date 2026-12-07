import pathlib,subprocess,uuid,time,json,hashlib,sys,os
os.umask(0o077)
root=pathlib.Path(__file__).resolve().parent
base=pathlib.Path('/home/administrator/asi-eng03-pg-claim-ba5z5txe')
candidate=root/'guest-finance-binding.CANDIDATE.sql'
subprocess.run(['python3',str(root/'build-guest-finance-binding.py'),str(base),str(root/'guest-finance-binding-prefix.sql'),str(candidate)],check=True)
print('SQL_SHA256',hashlib.sha256(candidate.read_bytes()).hexdigest(),flush=True)
name='asi-guest-binding-'+uuid.uuid4().hex[:12]
created=False;checks={}
def run(args,data=None):return subprocess.run(args,input=data,text=True,capture_output=True,timeout=30)
def pg(sql,ok=True):
 r=run(['podman','exec','-i',name,'psql','-X','-qAt','-v','ON_ERROR_STOP=1','-U','postgres','-d','postgres'],sql)
 if ok and r.returncode:raise RuntimeError(r.stderr[:1600])
 return r.stdout.strip() if ok else r.returncode
def check(n,v):
 checks[n]=bool(v);print('PASS' if v else 'FAIL',n,flush=True)
 assert v,n
A='10000000-0000-4000-8000-000000000001';S='20000000-0000-4000-8000-000000000001';U='20000000-0000-4000-8000-000000000002'
H=hashlib.sha256(json.dumps([A,'telegram','42'],separators=(',',':')).encode()).hexdigest()
RH='a'*64
def verify(s=S,a=A,g='guest-1',p='property-1',b='booking-1',h=H):
 return pg(f"SET ROLE service_role; SELECT asi_comm_finance.verify_guest_binding('{s}','{a}','{g}','{p}','{b}','telegram','{h}');")=='t'
def auth(s=S):
 i=str(uuid.uuid4())
 r=json.loads(pg(f"SET ROLE service_role; SELECT asi_comm_finance.authorize_once('{i}','{s}','rate','{RH}','regular',5,0);"))
 return i,r
def claim(i):
 return json.loads(pg(f"SET ROLE asi_comm_dispatch_executor; SELECT asi_comm_finance.claim_committed_dispatch('{i}','{RH}','cloudru','GigaChat/SaluteSpeech','tts',10005);"))['allowed']
try:
 r=run(['podman','run','--pull=never','--network','none','--name',name,'-d','-e','POSTGRES_HOST_AUTH_METHOD=trust','docker.io/library/postgres:17.11','postgres','-c','listen_addresses='])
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
 ALTER TABLE public.guest_memory_channel_bindings ENABLE ROW LEVEL SECURITY;
 """)
 for n in ('20261206140000_comm_voice_spend_gate.sql','20261207100000_comm_voice_dispatch_claim.sql'):pg((base/n).read_text())
 pg(candidate.read_text())
 pg(f"""INSERT INTO public.guest_memory_profiles VALUES('{A}','guest-1',clock_timestamp());
 INSERT INTO public.guest_memory_channel_bindings VALUES('{A}','guest-1','telegram','{H}',clock_timestamp());
 INSERT INTO asi_comm_finance.session_binding(id,purpose,account_id,property_id,booking_id,active,guest_id,guest_channel,guest_external_ref_hash,guest_proof_at,guest_scope_expires_at)
 SELECT '{S}','guest','{A}','property-1','booking-1',true,'guest-1','telegram','{H}',verified_at,clock_timestamp()+interval '1 hour' FROM public.guest_memory_channel_bindings;
 INSERT INTO asi_comm_finance.session_binding(id,purpose,account_id,property_id,booking_id,active) VALUES('{U}','guest','{A}','property-1','booking-1',true);
 INSERT INTO asi_comm_finance.rate VALUES('rate','cloudru','GigaChat/SaluteSpeech','tts','RUB',10000,1,0,10000,0,clock_timestamp()+interval '1 hour',true);
 INSERT INTO asi_comm_finance.cap VALUES('global','*',1000000),('daily','*',1000000),('monthly','*',1000000),('account','{A}',1000000),('session','{S}',1000000),('session','{U}',1000000),('property',jsonb_build_array('{A}','property-1')::text,1000000),('booking',jsonb_build_array('{A}','property-1','booking-1')::text,1000000);
 UPDATE asi_comm_finance.gate SET enabled=true,hold=false;""")
 check('exact_verified_scope',verify())
 check('wrong_account',not verify(a=str(uuid.uuid4())))
 check('wrong_guest',not verify(g='other'))
 check('wrong_property',not verify(p='other'))
 check('wrong_booking',not verify(b='other'))
 check('wrong_channel_hash',not verify(h='b'*64))
 check('legacy_unbound_denied',not verify(s=U) and not auth(U)[1]['allowed'])
 check('anon_no_access',pg(f"SET ROLE anon; SELECT asi_comm_finance.verify_guest_binding('{S}','{A}','guest-1','property-1','booking-1','telegram','{H}');",False)!=0)
 check('service_role_no_table_access',pg('SET ROLE service_role; SELECT * FROM asi_comm_finance.session_binding;',False)!=0)
 i,r=auth();check('real_authorization',r['allowed']);check('real_claim',claim(i));check('no_replay',not claim(i))
 i,r=auth();assert r['allowed']
 pg(f"UPDATE public.guest_memory_channel_bindings SET verified_at=clock_timestamp() WHERE account_id='{A}';")
 check('changed_proof_denies_claim_and_authorization',not claim(i) and not verify() and not auth()[1]['allowed'])
 check('unknown_reserve_retained',pg(f"SELECT charged_micros FROM asi_comm_finance.attempt WHERE request_id='{i}';")=='10005')
 pg(f"UPDATE public.guest_memory_channel_bindings c SET verified_at=(SELECT guest_proof_at FROM asi_comm_finance.session_binding WHERE id='{S}') WHERE account_id='{A}';")
 check('immutable_scope',pg(f"UPDATE asi_comm_finance.session_binding SET guest_id='other' WHERE id='{S}';",False)!=0)
 i,r=auth();assert r['allowed']
 pg(f"UPDATE public.guest_memory_profiles SET last_seen_at=clock_timestamp()-interval '25 months' WHERE account_id='{A}';")
 check('expired_memory_denied',not verify() and not claim(i) and not auth()[1]['allowed'])
 pg(f"UPDATE public.guest_memory_profiles SET last_seen_at=clock_timestamp() WHERE account_id='{A}';")
 i,r=auth();assert r['allowed'];pg(f"DELETE FROM public.guest_memory_channel_bindings WHERE account_id='{A}';")
 check('deleted_binding_denied',not verify() and not claim(i) and not auth()[1]['allowed'])
 pg(f"UPDATE asi_comm_finance.session_binding SET active=false WHERE id='{S}';")
 check('revoked_cannot_reactivate',pg(f"UPDATE asi_comm_finance.session_binding SET active=true WHERE id='{S}';",False)!=0)
 check('hold_denied',not verify())
 (root/'RESULT.json').write_text(json.dumps(checks,indent=2))
 print('RESULT',sum(checks.values()),'/',len(checks),flush=True)
finally:
 if created:
  r=run(['podman','rm','-f','-v',name]);print('FIXTURE_REMOVED',r.returncode==0,flush=True)
