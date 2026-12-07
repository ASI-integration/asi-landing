#!/usr/bin/env python3
import contextlib
import io
import json
import os
from pathlib import Path
import subprocess
import unittest
from unittest.mock import patch

source = Path(__file__).with_name('guest-memory-expire.sh').read_text().split("<<'PY'\n", 1)[1].rsplit('\nPY\n',1)[0]
COUNTS = dict(bindings=2, preferences=1, events=1, profiles=1, corporate=1, stays=1)

class RetentionConfigTest(unittest.TestCase):
    def run_script(self, url, result=None):
        output, error = io.StringIO(), io.StringIO()
        with patch.dict(os.environ, {'DATABASE_URL':url}, clear=True), patch('subprocess.run', return_value=result) as run, contextlib.redirect_stdout(output), contextlib.redirect_stderr(error):
            status=0
            try: exec(compile(source,'guest-memory-expire.sh','exec'),{})
            except SystemExit as exc: status=exc.code
            return status, output.getvalue()+error.getvalue(), run
    def test_explicit_config_uses_verified_tls_and_role(self):
        status, output, run = self.run_script('postgresql://maintenance:private%40fixture@db.example.test:5432/fixture',subprocess.CompletedProcess([],0,json.dumps(COUNTS),'ignored'))
        self.assertEqual(status,0)
        self.assertIn('GUEST_MEMORY_RETENTION_COUNTS=',output)
        args, kwargs=run.call_args
        self.assertEqual(args[0],['/usr/bin/psql','-X','-qAt','-v','ON_ERROR_STOP=1','-w'])
        self.assertEqual(kwargs['env']['PGPASSWORD'],'private@fixture')
        self.assertEqual(kwargs['env']['PGSSLMODE'],'verify-full')
        self.assertNotIn('DATABASE_URL',kwargs['env'])
        self.assertNotIn('private',output)
        for required in ('SET LOCAL ROLE service_role','pg_try_advisory_xact_lock','pg_cron','expire_guest_memory()','COMMIT;'):
            self.assertIn(required,kwargs['input'])
    def test_fail_closed_missing_insecure_or_unknown_options(self):
        for value in ('','postgresql://u:p@db.example.test/d?sslmode=disable','postgresql://u:p@db.example.test/d?options=bad','postgresql://u:p@db.example.test/d?sslmode=verify-full&sslmode=disable'):
            status,output,run=self.run_script(value)
            self.assertEqual(status,1);run.assert_not_called();self.assertNotIn(value,output) if value else None
    def test_provider_failure_never_logs_diagnostics(self):
        status,output,run=self.run_script('postgresql://u:private@127.0.0.1/d?sslmode=disable',subprocess.CompletedProcess([],1,'','private diagnostic'))
        self.assertEqual(status,1);self.assertNotIn('private',output);run.assert_called_once()

if __name__=='__main__': unittest.main()
