from pathlib import Path
import sys
base=Path(sys.argv[1])
prefix=Path(sys.argv[2]).read_text()
out=Path(sys.argv[3])
pieces=[prefix]
for n,signature,old,new in [
 ('20261206140000_comm_voice_spend_gate.sql','authorize_once','moment:=clock_timestamp();\n SELECT * INTO r','IF NOT asi_comm_finance.guest_scope_current(b.id) THEN RETURN jsonb_build_object(\'allowed\',false,\'reason\',\'guest_binding_denied\'); END IF;\n moment:=clock_timestamp();\n SELECT * INTO r'),
 ('20261207100000_comm_voice_dispatch_claim.sql','claim_committed_dispatch','SELECT * INTO r FROM asi_comm_finance.rate','IF NOT asi_comm_finance.guest_scope_current(b.id) THEN RETURN jsonb_build_object(\'allowed\',false); END IF;\n SELECT * INTO r FROM asi_comm_finance.rate')]:
 s=(base/n).read_text()
 begin=s.index('CREATE FUNCTION asi_comm_finance.'+signature+'(')
 end=s.index('END $$;',begin)+len('END $$;')
 s=s[begin:end]
 assert s.count(old)==1
 pieces.append(s.replace('CREATE FUNCTION','CREATE OR REPLACE FUNCTION',1).replace(old,new))
out.write_text('\n\n'.join(pieces)+'\nCOMMIT;\n')
