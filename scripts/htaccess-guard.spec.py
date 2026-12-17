#!/usr/bin/env python3
"""Behavior tests for the docroot .htaccess guard. No network."""

from __future__ import annotations

import importlib.util
import inspect
import json
import os
import pathlib
import unittest
from datetime import datetime, timedelta, timezone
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
        self.assertEqual(len(self.repo), 9001)
        self.assertEqual(
            guard.sha256(self.repo),
            "9ec56c94b8d4d8890f2394fff1509f0e95a67fcc63dc85051f13a746a9769a2c",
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

    def test_retry_budget_is_two_tries_and_a_twenty_to_thirty_second_pause(self):
        self.assertEqual(guard.CHECK_RETRIES, 2)
        self.assertGreaterEqual(guard.RETRY_DELAY_SECONDS, 20)
        self.assertLessEqual(guard.RETRY_DELAY_SECONDS, 30)
        self.assertEqual(guard.QUIET_SECONDS, 180)
        self.assertEqual(guard.DEPLOY_WAIT_BUDGET_SECONDS, 600)
        source = inspect.getsource(guard.run_check_with_retries)
        self.assertNotIn("STOR", source)
        self.assertNotIn("storbinary", source)

    def test_ftp_login_timeout_retries_twice_then_can_succeed(self):
        calls = {"n": 0}

        def connect(cls):
            calls["n"] += 1
            if calls["n"] <= guard.CHECK_RETRIES:
                raise TimeoutError("timed out")
            return MemoryFTP(self.repo)

        sleeps = []
        result = guard.run_check_with_retries(self.repo, connect, sleeps.append)
        self.assertEqual(result["problems"], [])
        self.assertEqual(sleeps, [guard.RETRY_DELAY_SECONDS, guard.RETRY_DELAY_SECONDS])

    def test_ftp_login_timeout_fails_after_two_retries(self):
        def connect(cls):
            raise TimeoutError("timed out")

        sleeps = []
        with self.assertRaises(TimeoutError):
            guard.run_check_with_retries(self.repo, connect, sleeps.append)
        self.assertEqual(sleeps, [guard.RETRY_DELAY_SECONDS, guard.RETRY_DELAY_SECONDS])

    def test_ftp_auth_failure_is_not_retried(self):
        def connect(cls):
            raise error_perm("530 Login incorrect")

        sleeps = []
        with self.assertRaises(error_perm):
            guard.run_check_with_retries(self.repo, connect, sleeps.append)
        self.assertEqual(sleeps, [])

    def test_read_timeout_is_retried_and_a_permanent_reply_is_not(self):
        state = {"n": 0}

        def connect_timeout(cls):
            state["n"] += 1
            ftp = MemoryFTP(self.repo)

            def retrbinary(cmd, callback):
                raise TimeoutError("timed out")

            if state["n"] == 1:
                ftp.retrbinary = retrbinary
            return ftp

        sleeps = []
        result = guard.run_check_with_retries(self.repo, connect_timeout, sleeps.append)
        self.assertEqual(result["problems"], [])
        self.assertEqual(sleeps, [guard.RETRY_DELAY_SECONDS])

        def connect_denied(cls):
            ftp = MemoryFTP(self.repo)

            def retrbinary(cmd, callback):
                raise error_perm("530 Login incorrect")

            ftp.retrbinary = retrbinary
            return ftp

        sleeps = []
        with self.assertRaises(error_perm):
            guard.run_check_with_retries(self.repo, connect_denied, sleeps.append)
        self.assertEqual(sleeps, [])

    def test_plain_byte_mismatch_retries_and_an_offsite_rule_fails_immediately(self):
        partial = self.repo + b"\n# pz-deploy-partial\n"
        state = {"n": 0}

        def connect_recovers(cls):
            state["n"] += 1
            return MemoryFTP(partial if state["n"] == 1 else self.repo)

        sleeps = []
        recovered = guard.run_check_with_retries(self.repo, connect_recovers, sleeps.append)
        self.assertEqual(recovered["problems"], [])
        self.assertEqual(sleeps, [guard.RETRY_DELAY_SECONDS])
        self.assertEqual(state["n"], 2)

        def connect_stuck(cls):
            return MemoryFTP(partial)

        sleeps = []
        stuck = guard.run_check_with_retries(self.repo, connect_stuck, sleeps.append)
        text = "\n".join(stuck["problems"])
        self.assertIn("LIVE .htaccess DIFFERS", text)
        self.assertNotIn("REDIRECTS OFF-SITE", text)
        self.assertEqual(len(sleeps), guard.CHECK_RETRIES)

        sleeps = []
        hijack = guard.run_check_with_retries(
            self.repo, lambda cls: MemoryFTP(injected(self.repo)), sleeps.append
        )
        text = "\n".join(hijack["problems"])
        self.assertIn("LIVE .htaccess REDIRECTS OFF-SITE to update00centrli1nk.info", text)
        self.assertIn("RewriteOptions", text)
        self.assertEqual(sleeps, [])

        sleeps = []
        options = guard.run_check_with_retries(
            self.repo, lambda cls: MemoryFTP(b"RewriteOptions inherit\n" + self.repo), sleeps.append
        )
        self.assertTrue(any("RewriteOptions" in problem for problem in options["problems"]))
        self.assertEqual(sleeps, [])

    def test_missing_htaccess_is_retried_and_still_fails_if_it_stays_missing(self):
        state = {"n": 0}

        def connect_appears(cls):
            state["n"] += 1
            return MemoryFTP(None if state["n"] == 1 else self.repo)

        sleeps = []
        found = guard.run_check_with_retries(self.repo, connect_appears, sleeps.append)
        self.assertEqual(found["problems"], [])
        self.assertEqual(sleeps, [guard.RETRY_DELAY_SECONDS])

        def connect_missing(cls):
            return MemoryFTP(None)

        sleeps = []
        missing = guard.run_check_with_retries(self.repo, connect_missing, sleeps.append)
        self.assertEqual(missing["problems"], ["LIVE .htaccess MISSING from the docroot"])
        self.assertEqual(len(sleeps), guard.CHECK_RETRIES)

    def test_in_progress_or_recent_deploy_is_not_a_time_to_check(self):
        now = datetime(2026, 12, 17, 11, 17, tzinfo=timezone.utc)
        active = guard.deploy_quiet_decision(
            [
                {
                    "status": "in_progress",
                    "databaseId": 42,
                    "updatedAt": "2026-12-17T11:16:00Z",
                    "workflowName": "Deploy to cPanel",
                },
                {
                    "status": "completed",
                    "databaseId": 41,
                    "updatedAt": "2026-12-17T10:00:00Z",
                    "workflowName": "Deploy to cPanel",
                },
            ],
            now,
        )
        self.assertEqual(active["action"], "wait")
        self.assertEqual(active["kind"], "active")

        queued = guard.deploy_quiet_decision(
            [{"status": "queued", "databaseId": 43, "workflowName": "Deploy to cPanel"}],
            now,
        )
        self.assertEqual(queued["action"], "wait")

        recent = guard.deploy_quiet_decision(
            [
                {
                    "status": "completed",
                    "conclusion": "success",
                    "databaseId": 42,
                    "updatedAt": "2026-12-17T11:16:30Z",
                    "workflowName": "Deploy to cPanel",
                }
            ],
            now,
        )
        self.assertEqual(recent["action"], "wait")
        self.assertEqual(recent["kind"], "quiet")
        self.assertGreaterEqual(recent["seconds"], 20)
        self.assertLessEqual(recent["seconds"], guard.QUIET_SECONDS)

        settled = guard.deploy_quiet_decision(
            [
                {
                    "status": "completed",
                    "databaseId": 42,
                    "updatedAt": "2026-12-17T11:10:00Z",
                    "workflowName": "Deploy to cPanel",
                }
            ],
            datetime(2026, 12, 17, 11, 25, tzinfo=timezone.utc),
        )
        self.assertEqual(settled["action"], "ready")

        idle = guard.deploy_quiet_decision([], now)
        self.assertEqual(idle["action"], "ready")

        other = guard.deploy_quiet_decision(
            [
                {
                    "status": "in_progress",
                    "databaseId": 7,
                    "workflowName": "Checks",
                    "updatedAt": "2026-12-17T11:16:00Z",
                }
            ],
            now,
        )
        self.assertEqual(other["action"], "ready")

    def test_wait_budget_lets_the_guard_check_and_blocks_restore(self):
        start = datetime(2026, 12, 17, 11, 0, tzinfo=timezone.utc)

        def scenario(require_quiet):
            current = {"t": start}

            def now():
                return current["t"]

            def sleep(seconds):
                current["t"] = current["t"] + timedelta(seconds=seconds)

            def list_runs():
                return [
                    {
                        "status": "in_progress",
                        "databaseId": 9,
                        "updatedAt": current["t"].strftime("%Y-%m-%dT%H:%M:%SZ"),
                        "workflowName": "Deploy to cPanel",
                    }
                ]

            return guard.wait_until_quiet(
                list_runs,
                sleep,
                now,
                budget_seconds=60,
                poll_seconds=30,
                require_quiet=require_quiet,
            )

        blocked = scenario(True)
        self.assertEqual(blocked["status"], "busy")
        self.assertIn("Refusing", blocked["reason"] + "")
        allowed = scenario(False)
        self.assertEqual(allowed["status"], "ready")

    def test_quiet_window_is_waited_out_before_a_check_or_a_restore(self):
        start = datetime(2026, 12, 17, 11, 17, tzinfo=timezone.utc)
        finished = "2026-12-17T11:16:00Z"
        current = {"t": start}

        def now():
            return current["t"]

        def sleep(seconds):
            current["t"] = current["t"] + timedelta(seconds=seconds)

        def list_runs():
            return [
                {
                    "status": "completed",
                    "databaseId": 9,
                    "updatedAt": finished,
                    "workflowName": "Deploy to cPanel",
                }
            ]

        outcome = guard.wait_until_quiet(
            list_runs,
            sleep,
            now,
            budget_seconds=0,
            quiet_seconds=180,
            poll_seconds=1000,
            require_quiet=True,
        )
        self.assertEqual(outcome["status"], "ready")
        self.assertGreaterEqual((current["t"] - start).total_seconds(), 120)

    def test_a_deploy_that_starts_after_the_quiet_window_gets_its_own_wait(self):
        start = datetime(2026, 12, 17, 11, 0, tzinfo=timezone.utc)
        current = {"t": start}

        def now():
            return current["t"]

        def sleep(seconds):
            current["t"] = current["t"] + timedelta(seconds=seconds)

        def list_runs():
            elapsed = (current["t"] - start).total_seconds()
            if elapsed < 30:
                return [
                    {
                        "status": "in_progress",
                        "databaseId": 1,
                        "workflowName": "Deploy to cPanel",
                        "updatedAt": "2026-12-17T11:00:00Z",
                    }
                ]
            if elapsed < 60:
                return [
                    {
                        "status": "completed",
                        "databaseId": 1,
                        "workflowName": "Deploy to cPanel",
                        "updatedAt": current["t"].strftime("%Y-%m-%dT%H:%M:%SZ"),
                    }
                ]
            return [
                {
                    "status": "in_progress",
                    "databaseId": 2,
                    "workflowName": "Deploy to cPanel",
                    "updatedAt": current["t"].strftime("%Y-%m-%dT%H:%M:%SZ"),
                }
            ]

        outcome = guard.wait_until_quiet(
            list_runs,
            sleep,
            now,
            budget_seconds=60,
            quiet_seconds=180,
            poll_seconds=30,
            require_quiet=False,
        )
        self.assertEqual(outcome["status"], "ready")
        self.assertGreaterEqual((current["t"] - start).total_seconds(), 120)

    def test_a_failed_deploy_list_blocks_restore_and_does_not_hide_the_guard(self):
        def list_runs():
            raise RuntimeError("timed out talking to api")

        def now():
            return datetime(2026, 12, 17, 11, 0, tzinfo=timezone.utc)

        restore_sleeps = []
        blocked = guard.wait_until_quiet(
            list_runs,
            restore_sleeps.append,
            now,
            require_quiet=True,
            list_retries=2,
            retry_delay=25,
        )
        self.assertEqual(blocked["status"], "unknown")
        self.assertEqual(restore_sleeps, [25, 25])

        guard_sleeps = []
        allowed = guard.wait_until_quiet(
            list_runs,
            guard_sleeps.append,
            now,
            require_quiet=False,
            list_retries=2,
            retry_delay=25,
        )
        self.assertEqual(allowed["status"], "ready")
        self.assertEqual(guard_sleeps, [25, 25])

    def test_deploy_list_command_targets_the_cpanel_workflow_only(self):
        seen = {}

        class Result:
            returncode = 0
            stdout = json.dumps(
                [
                    {"workflowName": "Checks", "status": "in_progress", "databaseId": 1},
                    {
                        "workflowName": "Deploy to cPanel",
                        "status": "completed",
                        "databaseId": 2,
                        "updatedAt": "2026-12-17T11:00:00Z",
                    },
                ]
            )
            stderr = ""

        def runner(cmd, **kwargs):
            seen["cmd"] = cmd
            return Result()

        previous = os.environ.get("GITHUB_REPOSITORY")
        os.environ["GITHUB_REPOSITORY"] = "Arulmurugan1207/PulzivoAnalytics"
        try:
            runs = guard.list_deploy_runs(runner)
        finally:
            if previous is None:
                os.environ.pop("GITHUB_REPOSITORY", None)
            else:
                os.environ["GITHUB_REPOSITORY"] = previous
        self.assertEqual([run["databaseId"] for run in runs], [2])
        self.assertIn("deploy-cpanel.yml", seen["cmd"])
        self.assertIn("--repo", seen["cmd"])
        joined = " ".join(seen["cmd"])
        self.assertNotIn("FTP_PASSWORD", joined)
        self.assertNotIn("token", joined.lower())


if __name__ == "__main__":
    unittest.main()
