"""Offline admission regression only; no staging database or SSH access."""
import os
from pathlib import Path
import sys
import subprocess
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).parent))
import backup_export as b

class AdmissionTests(unittest.TestCase):
    def good(self):
        return {
            "GITHUB_REPOSITORY": "ASI-integration/asi-landing",
            "GITHUB_REF": "refs/heads/main",
            "GITHUB_WORKFLOW_REF": b.WORKFLOW,
            "STAGING_SUPABASE_PROJECT_REF": b.PROJECT,
            "STAGING_DATABASE_URL": "postgresql://postgres.meeravcldnmocjtlqoeu:synthetic-only@aws-0-eu-central-1.pooler.supabase.com:5432/postgres",
            "STAGING_APP_PATH": "/var/www/asi-staging",
            "STAGING_PORT": "3001",
            "STAGING_SSH_HOST": "example.org",
            "STAGING_SSH_USER": "tester",
            "STAGING_SSH_PRIVATE_KEY": "synthetic-value",
            "STAGING_SSH_PORT": "22",
        }

    def test_main_only(self):
        e=self.good()
        e["GITHUB_REF"]="refs/heads/feature"
        with self.assertRaises(b.GateError): b.guard(e)

    def test_wrong_project(self):
        e=self.good()
        e["STAGING_SUPABASE_PROJECT_REF"]="jwinifeienvzejofmbua"
        with self.assertRaises(b.GateError): b.guard(e)

    def test_wrong_database(self):
        e=self.good()
        e["STAGING_DATABASE_URL"]=e["STAGING_DATABASE_URL"].replace(b.PROJECT,"jwinifeienvzejofmbua")
        with self.assertRaises(b.GateError): b.guard(e)

    def test_no_production_app_path(self):
        e=self.good()
        e["STAGING_APP_PATH"]="/var/www/asi"
        with self.assertRaises(b.GateError): b.guard(e)

    def test_shell_metacharacters_rejected(self):
        e=self.good()
        e["STAGING_SSH_HOST"]="example.org;rm -rf /"
        with self.assertRaises(b.GateError): b.guard(e)

    def test_missing_ssh_key(self):
        e=self.good()
        e.pop("STAGING_SSH_PRIVATE_KEY")
        with self.assertRaises(b.GateError): b.guard(e)

    def test_ssh_option_host_rejected(self):
        e = self.good()
        e['STAGING_SSH_HOST'] = '-example.org'
        with self.assertRaises(b.GateError): b.guard(e)

    def test_remote_setup_shell_guards(self):
        name = 'strigunov4-staging-123-1.tar.gz.cms'
        for case in ('fresh', 'directory_link', 'file_link', 'part_link', 'existing_part'):
            with self.subTest(case=case), tempfile.TemporaryDirectory() as td:
                home = Path(td)
                outside = home / 'unrelated'
                outside.mkdir(mode=0o755)
                outside.chmod(0o755)  # Fixture independent of the caller's umask.
                folder = home / '.strigunov4-staging-backups'
                if case == 'directory_link':
                    folder.symlink_to(outside, target_is_directory=True)
                else:
                    folder.mkdir()
                    if case in ('file_link', 'part_link'):
                        target = folder / (name if case == 'file_link' else '.' + name + '.part')
                        target.symlink_to(home / 'absent')
                    elif case == 'existing_part':
                        (folder / ('.' + name + '.part')).write_text('keep')
                result = subprocess.run(['sh', '-c', b.remote_setup_command(name)],
                                        env={'PATH': os.environ['PATH'], 'HOME': td},
                                        capture_output=True)
                self.assertEqual(result.returncode == 0, case == 'fresh')
                self.assertEqual(outside.stat().st_mode & 0o777, 0o755)
                if case == 'fresh':
                    self.assertEqual(folder.stat().st_mode & 0o777, 0o700)
                if case == 'existing_part':
                    self.assertEqual((folder / ('.' + name + '.part')).read_text(), 'keep')

    def test_valid_target(self):
        url, host, user, port=b.guard(self.good())
        self.assertEqual((host,user,port),("example.org","tester",22))
        self.assertIn(b.PROJECT,url)

    def test_forbid_libpq_override(self):
        e=self.good()
        with patch.dict(os.environ, {"PGHOSTADDR":"127.0.0.1","PGSERVICE":"hostile","PGSERVICEFILE":"hostile","STAGING_SSH_PRIVATE_KEY":"synthetic-ssh-secret"}):
            env=b.build_pg_env(e,e["STAGING_DATABASE_URL"],Path("roots.pem"))
        self.assertEqual(env["PGSSLMODE"],"verify-full")
        self.assertEqual(env["PGDATABASE"],"postgres")
        self.assertNotIn("PGHOSTADDR",env)
        self.assertNotIn("PGSERVICE",env)
        self.assertNotIn("PGSERVICEFILE",env)
        self.assertNotIn("STAGING_SSH_PRIVATE_KEY",env)

    def test_checked_timeout_and_safe_error(self):
        with patch.object(b.subprocess, 'run') as run:
            run.return_value.returncode = 0
            run.return_value.stdout = 'ok'
            self.assertEqual(b.checked(['synthetic'], timeout=900), 'ok')
            self.assertEqual(run.call_args.kwargs['timeout'], 900)
            b.checked(['synthetic'])
            self.assertEqual(run.call_args.kwargs['timeout'], 240)
            run.side_effect = subprocess.TimeoutExpired('synthetic-secret', 900)
            with self.assertRaisesRegex(b.GateError, '^EXPORT_UNAVAILABLE$'):
                b.checked(['synthetic'], category='EXPORT', timeout=900)

    def test_pinned_host_identity(self):
        expected = "SHA256:4jthmV4T6fPI1UfSOqqZ/21Qf0H0AcJ9GgE641Xzz4k"
        self.assertEqual(b.EXPECTED_HOST_FP, expected)
        for fingerprint, allowed in ((expected, True), ("SHA256:LeYiv/JvQBkIbDBo6J5LtLKOFEQTkf6xxbgWXNcKt3g", False), (expected + "extra", False), ("SHA256:untrusted", False)):
            with self.subTest(allowed=allowed), tempfile.TemporaryDirectory() as td, patch.object(b, "checked", side_effect=["stage.example.invalid ssh-ed25519 fixture\n", f"256 {fingerprint} fixture (ED25519)\n"]):
                if allowed:
                    known = b.ssh_identity(Path(td), "stage.example.invalid", 22)
                    self.assertEqual(known.stat().st_mode & 0o777, 0o600)
                else:
                    with self.assertRaisesRegex(b.GateError, "^SSH_HOSTKEY_MISMATCH$"):
                        b.ssh_identity(Path(td), "stage.example.invalid", 22)

    def test_host_mismatch_stops_before_database_export(self):
        with patch.object(b, "fingerprint_recipient"), patch.object(b, "ssh_identity", side_effect=b.GateError("SSH_HOSTKEY_MISMATCH")), patch.object(b, "checked") as run:
            e = dict(self.good(), GITHUB_RUN_ID="123", GITHUB_RUN_ATTEMPT="1")
            with self.assertRaisesRegex(b.GateError, "^SSH_HOSTKEY_MISMATCH$"):
                b.export(e)
            run.assert_not_called()

    def test_all_transfer_commands_use_only_pinned_trust(self):
        calls = []
        expected_key = None
        def fake_checked(argv, **kwargs):
            nonlocal expected_key
            category = kwargs.get("category")
            if category == "STAGING_EXPORT":
                mount = next(x for x in argv if x.startswith("type=bind,src="))
                tmp = Path(mount.split("src=", 1)[1].split(",dst=", 1)[0])
                for name in ("db.dump", "globals.sql", "toc.txt"):
                    (tmp / name).write_bytes(b"TABLE ACL synthetic " * 8)
            elif category == "ENCRYPTION":
                Path(argv[argv.index("-out") + 1]).write_bytes(b"synthetic ciphertext" * 40)
            elif argv[0] in ("ssh", "scp"):
                calls.append((category, list(argv)))
                self.assertEqual(argv[argv.index("-F") + 1], "/dev/null")
                options = [argv[i+1] for i,v in enumerate(argv[:-1]) if v == "-o"]
                wanted = {"StrictHostKeyChecking=yes", "GlobalKnownHostsFile=/dev/null",
                          "KnownHostsCommand=none", "VerifyHostKeyDNS=no",
                          "UpdateHostKeys=no", "HostKeyAlgorithms=ssh-ed25519"}
                self.assertTrue(wanted.issubset(options))
                self.assertEqual(len(options), len({o.split("=",1)[0] for o in options}))
                self.assertIn("UserKnownHostsFile=" + str(expected_key), options)
                self.assertEqual(expected_key.read_text(), "example.org ssh-ed25519 fixture\n")
                self.assertEqual(expected_key.stat().st_mode & 0o777, 0o600)
                port_flag = "-P" if argv[0] == "scp" else "-p"
                self.assertEqual(argv[argv.index(port_flag)+1], "22")
                # Actual OpenSSH effective configuration, without a network connection.
                config_args = ["ssh", "-G", "-F", "/dev/null"]
                for option in options:
                    config_args.extend(["-o", option])
                effective = subprocess.run(config_args + ["tester@example.org"],
                                           capture_output=True, text=True, check=True, timeout=5)
                config = dict(line.split(" ",1) for line in effective.stdout.splitlines() if " " in line)
                self.assertIn(config["stricthostkeychecking"], ("true", "yes"))
                self.assertEqual(config["userknownhostsfile"], str(expected_key))
                self.assertEqual(config["globalknownhostsfile"], "/dev/null")
                self.assertIn(config.get("knownhostscommand", "none"), ("none", ""))
                self.assertIn(config["verifyhostkeydns"], ("false", "no"))
                self.assertIn(config["updatehostkeys"], ("false", "no"))
                self.assertEqual(config["hostkeyalgorithms"], "ssh-ed25519")
            return ""
        def fake_identity(tmp, host, port):
            nonlocal expected_key
            expected_key = tmp / "known_hosts"
            expected_key.write_text("example.org ssh-ed25519 fixture\n")
            expected_key.chmod(0o600)
            return expected_key
        with patch.object(b, "fingerprint_recipient"), patch.object(b, "ssh_identity", side_effect=fake_identity), patch.object(b, "checked", side_effect=fake_checked), patch("builtins.print"):
            b.export(dict(self.good(), GITHUB_RUN_ID="123", GITHUB_RUN_ATTEMPT="1"))
        self.assertEqual([(c, a[0]) for c,a in calls],
                         [("REMOTE_STORAGE_PREP", "ssh"), ("CIPHERTEXT_TRANSFER", "scp"),
                          ("REMOTE_SHA256", "ssh")])

    def test_strict_host_key_enforcement_retained(self):
        source = Path(__file__).with_name("backup_export.py").read_text()
        self.assertIn('StrictHostKeyChecking=yes', source)
        self.assertIn('sys.exit(97)', source)
        self.assertNotIn('StrictHostKeyChecking=no', source)
        self.assertNotIn('accept-new', source)

    def test_image_pinned_and_role_acl_kept(self):
        self.assertIn("sha256:",b.PG_IMAGE)
        source=Path(__file__).with_name("backup_export.py").read_text()
        self.assertIn("pg_dumpall --globals-only --no-role-passwords",source)
        self.assertIn("ROLE_PASSWORDS=NOT_EXPORTED_RESTORE_REQUIRES_SEPARATE_CREDENTIALS",source)
        self.assertNotIn("--no-owner",source)
        self.assertNotIn("--no-acl",source)

if __name__=="__main__":
    unittest.main()

