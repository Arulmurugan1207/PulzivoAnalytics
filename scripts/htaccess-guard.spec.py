#!/usr/bin/env python3
"""Behavior tests for the docroot .htaccess guard. No network."""

from __future__ import annotations

import importlib.util
import inspect
import pathlib
import unittest
from ftplib import error_perm

ROOT = pathlib.Path(__file__).resolve().parents[1]
SPEC = importlib.util.spec_from_file_location("htaccess_guard", ROOT / "scripts" / "htaccess-guard.py")
guard = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(guard)

ATTACK_TAIL = (
    "RewriteCond %{HTTP_HOST} ^.*$\n"
    'RewriteRule ^/?$ "https\\:\\/\\/update00centrli1nk\\.info\\/aut\\/" [R=301,L]\n'
)


def injected(repo: bytes) -> bytes:
    prefix = b"RewriteOptions inherit\n"
    return prefix + repo + b"\n" + ATTACK_TAIL.encode("ascii")


class MemoryFTP:
    def __init__(self, remote, allow_store=False):
        self.remote = remote
        self.allow_store = allow_store
        self.stores = []
        self.commands = []

    def voidcmd(self, cmd):
        self.commands.append(cmd)
        if cmd.split()[0].upper() in {"DELE", "RMD", "MKD", "STOR"}:
            raise AssertionError(cmd)

    def retrbinary(self, cmd, callback):
        self.commands.append(cmd)
        if cmd != "RETR .htaccess":
            raise AssertionError(cmd)
        if self.remote is None:
            raise error_perm("550 .htaccess: No such file")
        callback(self.remote)

    def storbinary(self, cmd, fp):
        if not self.allow_store:
            raise AssertionError(cmd)
        if cmd != "STOR .htaccess":
            raise AssertionError(cmd)
        data = fp.read()
        self.stores.append(data)
        self.remote = data

    def pwd(self):
        return "/"


class HtaccessGuardTest(unittest.TestCase):
    def setUp(self):
        self.repo = (ROOT / "public" / ".htaccess").read_bytes()

    def test_repo_file_is_the_restored_bytes_and_is_safe_to_upload(self):
        self.assertEqual(len(self.repo), 8470)
        self.assertEqual(
            guard.sha256(self.repo),
            "8f38e32acfaae201ac4244b47df722e8cdac05c8c03e15d432004d564444f034",
        )
        self.assertEqual(guard.guard_repo(self.repo), [])

    def test_dec3_injection_diffs_and_names_the_offsite_rule(self):
        live = injected(self.repo)
        result = guard.evaluate(self.repo, live)
        text = "\n".join(result["problems"]) + "\n" + result["diff"]
        self.assertIn("LIVE .htaccess DIFFERS", text)
        self.assertIn("LIVE .htaccess REDIRECTS OFF-SITE to update00centrli1nk.info", text)
        self.assertIn("RewriteOptions inherit", text)
        self.assertIn("update00centrli1nk.info", text)
        self.assertIn("+RewriteOptions inherit", result["diff"])
        self.assertTrue(guard.guard_repo(live))
        self.assertEqual(guard.evaluate(self.repo, self.repo)["problems"], [])

    def test_missing_remote_file_fails_closed(self):
        result = guard.evaluate(self.repo, None)
        self.assertEqual(result["problems"], ["LIVE .htaccess MISSING from the docroot"])

    def test_check_reads_only_the_one_file(self):
        ftp = MemoryFTP(injected(self.repo))
        result = guard.execute_check(ftp, self.repo)
        self.assertTrue(result["problems"])
        self.assertEqual(ftp.stores, [])
        self.assertIn("RETR .htaccess", ftp.commands)
        self.assertNotIn("storbinary", inspect.getsource(guard.execute_check))
        source = inspect.getsource(guard.run_check) if hasattr(guard, "run_check") else inspect.getsource(guard.execute_check)
        self.assertNotIn("STOR", source)

    def test_restore_uploads_the_repo_bytes_only_when_they_differ(self):
        same = MemoryFTP(self.repo, allow_store=True)
        clean = guard.execute_restore(same, self.repo)
        self.assertEqual(clean["uploaded"], False)
        self.assertEqual(same.stores, [])

        dirty = MemoryFTP(injected(self.repo), allow_store=True)
        restored = guard.execute_restore(dirty, self.repo)
        self.assertEqual(restored["uploaded"], True)
        self.assertEqual(restored["problems"], [])
        self.assertEqual(dirty.stores, [self.repo])
        self.assertEqual(dirty.remote, self.repo)

        refused = MemoryFTP(self.repo, allow_store=True)
        blocked = guard.execute_restore(refused, injected(self.repo))
        self.assertEqual(blocked["uploaded"], False)
        self.assertTrue(blocked["problems"])
        self.assertEqual(refused.stores, [])

    def test_command_gate_allows_one_stor_target(self):
        reader = guard.ReadOnlyFTP()
        writer = guard.RestoreFTP()
        sent = []

        def capture(line):
            sent.append(line)

        reader.putline = capture
        writer.putline = capture
        reader.putcmd("PWD")
        reader.putcmd("RETR .htaccess")
        writer.putcmd("STOR .htaccess")
        for client, command in (
            (reader, "STOR .htaccess"),
            (reader, "DELE .htaccess"),
            (reader, "CWD public_html"),
            (reader, "RETR index.html"),
            (writer, "STOR index.html"),
            (writer, "STOR public/.htaccess"),
            (writer, "DELE .htaccess"),
            (writer, "RMD blog"),
            (reader, "STOR .htaccess\nDELE index.html"),
        ):
            with self.assertRaises(RuntimeError):
                client.putcmd(command)
        self.assertEqual(sent, ["PWD", "RETR .htaccess", "STOR .htaccess"])

    def test_workflow_errors_cannot_break_the_log_line(self):
        escaped = guard.workflow_error("added %0A::add-mask::secret")
        self.assertNotIn("\n", escaped)
        self.assertIn("%250A", escaped)
        self.assertNotIn("%0A", escaped)

    def test_restore_confirmation_and_host_parsing(self):
        self.assertIsNone(
            guard.restore_allowed(
                {"GITHUB_REF": "refs/heads/main", "HTACCESS_RESTORE_CONFIRM": "restore-htaccess"}
            )
        )
        self.assertIsNotNone(guard.restore_allowed({"GITHUB_REF": "refs/heads/main"}))
        self.assertIsNotNone(
            guard.restore_allowed(
                {
                    "GITHUB_REF": "refs/heads/cursor/htaccess-hijack-guard-a751",
                    "HTACCESS_RESTORE_CONFIRM": "restore-htaccess",
                }
            )
        )
        self.assertEqual(guard.parse_host("ftp.example:2121"), ("ftp.example", 2121))
        self.assertEqual(guard.parse_host("ftp://ftp.example/public_html"), ("ftp.example", 21))


if __name__ == "__main__":
    unittest.main()
