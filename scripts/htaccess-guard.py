#!/usr/bin/env python3
"""Compare the live docroot .htaccess with public/.htaccess, or replace only that file.

`check` downloads `.htaccess` from the FTP login directory and prints a diff.
It never uploads or deletes. The login directory is the cPanel docroot: the
deploy workflow uploads to `./` for that reason.

`restore` uploads `public/.htaccess` from this checkout when the bytes differ.
It is manual. A scheduled upload is intentionally not wired: the December 2026
change was made with this hosting login, and a STOR that stops halfway can
leave a short file in front of the site. Restore runs only when GITHUB_REF is
refs/heads/main and HTACCESS_RESTORE_CONFIRM is restore-htaccess.

FTP_HOST, FTP_USERNAME, and FTP_PASSWORD come from the environment and are
never printed. Plain FTP, same as the cPanel deploy.

`wait-for-deploy` lists Deploy to cPanel runs with `gh` and waits until none
are in progress and the newest one has been finished for three minutes.
The guard workflow then checks. `--require-quiet` is the restore workflow:
if a deploy is still running after the wait budget, it exits without
uploading. Homepage fetch errors are retried in check-homepage-redirect.js.
FTP login timeouts and a live .htaccess that does not match yet are retried
here. A mismatch that is still there after those retries fails the run.
"""

from __future__ import annotations

import difflib
import errno
import hashlib
import io
import json
import os
import re
import socket
import subprocess
import sys
import time
from datetime import datetime, timedelta, timezone
from ftplib import FTP, error_perm, error_temp

MAX_BYTES = 1_000_000
DIFF_LINES = 200
ALLOWED_HOSTS = {"pulzivo.com"}
# Two more tries after the first failure. 25s sits in the 20–30s backoff.
CHECK_RETRIES = 2
RETRY_DELAY_SECONDS = 25
# A deploy that finished moments ago can still be flushing .htaccess.
QUIET_SECONDS = 180
# How long the guard will wait for an in-progress deploy before checking.
DEPLOY_WAIT_BUDGET_SECONDS = 600
POLL_SECONDS = 30
DEPLOY_WORKFLOW_NAME = "Deploy to cPanel"
DEPLOY_WORKFLOW_FILE = "deploy-cpanel.yml"
REQUIRED_MARKERS = (
    b"DirectoryIndex index.html",
    b"RewriteEngine On",
    b"Header always set Content-Security-Policy",
    b"Header always set Strict-Transport-Security",
    b"https://pulzivo.com/",
)
ATTACK_HOST = "update00centrli1nk"
SAFE_VERBS = {
    "USER",
    "PASS",
    "ACCT",
    "TYPE",
    "PASV",
    "EPSV",
    "PWD",
    "XPWD",
    "SYST",
    "FEAT",
    "NOOP",
    "QUIT",
}


def redact(text: str) -> str:
    if not isinstance(text, str):
        text = str(text)
    for key in ("FTP_PASSWORD", "FTP_USERNAME", "FTP_HOST", "GH_TOKEN", "GITHUB_TOKEN"):
        secret = os.environ.get(key) or ""
        if secret and len(secret) >= 4:
            text = text.replace(secret, f"<{key}>")
    return text


def sha256(payload: bytes) -> str:
    return hashlib.sha256(payload).hexdigest()


def parse_host(raw: str) -> tuple[str, int]:
    value = raw.strip()
    if "://" in value:
        value = value.split("://", 1)[1]
    value = value.split("/", 1)[0]
    if value.startswith("[") and "]" in value:
        host, rest = value[1:].split("]", 1)
        if rest.startswith(":") and rest[1:].isdigit():
            return host, int(rest[1:])
        return host, 21
    if value.count(":") == 1:
        host, port = value.rsplit(":", 1)
        if port.isdigit():
            return host, int(port)
    return value, 21


def repo_path() -> str:
    return os.path.join(os.path.dirname(__file__), "..", "public", ".htaccess")


def load_repo() -> bytes:
    with open(repo_path(), "rb") as handle:
        return handle.read()


def rewrite_rule_hosts(text: str) -> list[str]:
    hosts: list[str] = []
    for line in text.splitlines():
        if not re.match(r"\s*RewriteRule\b", line, re.I):
            continue
        flat = line.replace("\\", "")
        for match in re.finditer(r"(?:https?:)?//([^/\s\"']+)", flat, re.I):
            raw = match.group(1).split("@")[-1].split(":")[0].lower().rstrip(".")
            if raw:
                hosts.append(raw)
    return hosts


def guard_repo(payload: bytes) -> list[str]:
    problems: list[str] = []
    if not isinstance(payload, (bytes, bytearray)):
        return ["public/.htaccess is not bytes"]
    if not 1000 <= len(payload) <= 100_000:
        problems.append(f"public/.htaccess is {len(payload)} bytes, expected 1000 to 100000")
    text = payload.decode("utf-8", errors="replace")
    flat = text.replace("\\", "").lower()
    for marker in REQUIRED_MARKERS:
        if marker not in payload:
            problems.append(f"public/.htaccess is missing {marker.decode()}")
    if re.search(r"(?im)^\s*RewriteOptions\b", text):
        problems.append("public/.htaccess contains RewriteOptions")
    if ATTACK_HOST in flat:
        problems.append("public/.htaccess contains the Dec 2026 redirect host")
    for host in rewrite_rule_hosts(text):
        if host not in ALLOWED_HOSTS:
            problems.append(f"public/.htaccess RewriteRule redirects to {host}")
    return problems


def added_rewrite_lines(diff: str) -> list[str]:
    found: list[str] = []
    for line in diff.splitlines():
        if not line.startswith("+") or line.startswith("+++"):
            continue
        body = line[1:].strip()
        if "Rewrite" in body or ATTACK_HOST in body.lower():
            found.append(body)
    return found


def evaluate(repo: bytes, remote: bytes | None) -> dict:
    if remote is None:
        return {
            "problems": ["LIVE .htaccess MISSING from the docroot"],
            "diff": "",
        }
    if remote == repo:
        return {
            "problems": [],
            "diff": "",
            "sha256": sha256(repo),
            "bytes": len(repo),
        }
    repo_text = repo.decode("utf-8", errors="replace").splitlines(keepends=True)
    live_text = remote.decode("utf-8", errors="replace").splitlines(keepends=True)
    diff = "".join(
        difflib.unified_diff(
            repo_text,
            live_text,
            fromfile="public/.htaccess",
            tofile="live:.htaccess",
        )
    )
    diff_lines = diff.splitlines()
    if len(diff_lines) > DIFF_LINES:
        diff = "\n".join(diff_lines[:DIFF_LINES]) + f"\n... {len(diff_lines) - DIFF_LINES} more diff lines\n"
    problems = [
        "LIVE .htaccess DIFFERS FROM public/.htaccess "
        f"repo_sha256={sha256(repo)} live_sha256={sha256(remote)} "
        f"repo_bytes={len(repo)} live_bytes={len(remote)}"
    ]
    live_flat = remote.decode("utf-8", errors="replace")
    extra_hosts = [host for host in rewrite_rule_hosts(live_flat) if host not in ALLOWED_HOSTS]
    if extra_hosts:
        problems.append("LIVE .htaccess REDIRECTS OFF-SITE to " + ", ".join(dict.fromkeys(extra_hosts)))
    repo_has_options = re.search(r"(?im)^\s*RewriteOptions\b", repo.decode("utf-8", errors="replace"))
    if re.search(r"(?im)^\s*RewriteOptions\b", live_flat) and not repo_has_options:
        problems.append("LIVE .htaccess has RewriteOptions, which public/.htaccess does not")
    suspicious = added_rewrite_lines(diff)
    if suspicious:
        problems.append("LIVE .htaccess added: " + " | ".join(suspicious[:6]))
    return {"problems": problems, "diff": diff}


class GuardedFTP(FTP):
    allow_stor = False

    def reject(self, line: str) -> None:
        if "\n" in line or "\r" in line:
            raise RuntimeError("blocked multiline FTP command")
        verb, _, arg = line.strip().partition(" ")
        verb = verb.upper()
        if verb in SAFE_VERBS:
            return
        if verb == "RETR":
            if arg != ".htaccess":
                raise RuntimeError("blocked RETR of a file other than .htaccess")
            return
        if verb == "STOR":
            if not self.allow_stor:
                raise RuntimeError("blocked STOR")
            if arg != ".htaccess":
                raise RuntimeError("blocked STOR of a file other than .htaccess")
            return
        raise RuntimeError(f"blocked FTP command {verb}")

    def putcmd(self, line):
        self.reject(line)
        return super().putcmd(line)

    def abort(self):
        raise RuntimeError("blocked ABOR")

    def storbinary(self, cmd, fp, *args, **kwargs):
        self.reject(cmd)
        if not self.allow_stor:
            raise RuntimeError("blocked STOR")
        return super().storbinary(cmd, fp, *args, **kwargs)

    def storlines(self, *args, **kwargs):
        raise RuntimeError("blocked STOR")


class ReadOnlyFTP(GuardedFTP):
    allow_stor = False


class RestoreFTP(GuardedFTP):
    allow_stor = True


def read_htaccess(ftp) -> bytes | None:
    buf = bytearray()

    def callback(chunk: bytes) -> None:
        buf.extend(chunk)
        if len(buf) > MAX_BYTES:
            raise RuntimeError(f"remote .htaccess is larger than {MAX_BYTES} bytes")

    try:
        ftp.voidcmd("TYPE I")
        ftp.retrbinary("RETR .htaccess", callback)
    except error_perm as exc:
        if str(exc).startswith("550"):
            return None
        raise
    return bytes(buf)


def execute_check(ftp, repo: bytes) -> dict:
    return evaluate(repo, read_htaccess(ftp))


def execute_restore(ftp, repo: bytes) -> dict:
    refusal = guard_repo(repo)
    if refusal:
        return {"uploaded": False, "problems": refusal, "diff": ""}
    remote = read_htaccess(ftp)
    if remote == repo:
        return {"uploaded": False, "problems": [], "diff": "", "sha256": sha256(repo), "bytes": len(repo)}
    before = evaluate(repo, remote)
    ftp.storbinary("STOR .htaccess", io.BytesIO(repo))
    checked = read_htaccess(ftp)
    if checked != repo:
        problems = list(before["problems"])
        problems.append("upload check failed: live .htaccess does not match public/.htaccess")
        return {"uploaded": True, "problems": problems, "diff": before["diff"]}
    return {"uploaded": True, "problems": [], "diff": before["diff"], "sha256": sha256(repo), "bytes": len(repo)}


def restore_allowed(env: dict) -> str | None:
    if env.get("GITHUB_REF") != "refs/heads/main":
        return "Restore runs only from refs/heads/main."
    if env.get("HTACCESS_RESTORE_CONFIRM") != "restore-htaccess":
        return "Refused. Re-run the workflow and type restore-htaccess."
    return None


def is_transient_ftp(exc: BaseException) -> bool:
    """Login and transfer failures worth one more try.

    A 530 or any other permanent FTP reply is not transient. Timeouts and
    dropped connections are: the cPanel host does that while a deploy is
    uploading.
    """
    if isinstance(exc, (TimeoutError, ConnectionError, socket.timeout, error_temp)):
        return True
    if isinstance(exc, OSError) and getattr(exc, "errno", None) in {
        errno.ETIMEDOUT,
        errno.ECONNRESET,
        errno.ECONNREFUSED,
        errno.EPIPE,
        errno.EHOSTUNREACH,
        errno.ENETUNREACH,
        errno.EAI_AGAIN,
    }:
        return True
    message = str(exc).lower()
    return "timed out" in message or "timeout" in message


def mismatch_can_wait(result: dict) -> bool:
    """A mid-upload file differs in bytes and has not grown an attack rule.

    An off-site host, RewriteOptions, or any other extra finding fails on the
    first read. Only a plain byte mismatch, or a missing file, is worth another
    look after a deploy has moved on.
    """
    problems = result.get("problems") or []
    if not problems:
        return False
    allowed = (
        "LIVE .htaccess DIFFERS FROM public/.htaccess",
        "LIVE .htaccess MISSING from the docroot",
    )
    return all(str(problem).startswith(allowed) for problem in problems)


def run_check_with_retries(repo: bytes, connect_fn, sleep, attempts: int | None = None, delay: int | None = None) -> dict:
    """Download .htaccess and compare it. Retry timeouts and a plain byte mismatch.

    `attempts` counts the first try. The default is CHECK_RETRIES extra tries.
    A plain mismatch that is still present on the last try is returned as-is.
    An off-site rule is returned on the first read.
    """
    total = CHECK_RETRIES + 1 if attempts is None else attempts
    pause = RETRY_DELAY_SECONDS if delay is None else delay
    last = {"problems": ["LIVE .htaccess check failed"], "diff": ""}
    for attempt in range(total):
        try:
            ftp = connect_fn(ReadOnlyFTP)
        except SystemExit:
            raise
        except Exception as exc:
            if is_transient_ftp(exc) and attempt + 1 < total:
                print(
                    f"FTP login failed ({exc.__class__.__name__}). "
                    f"Retry {attempt + 1} of {CHECK_RETRIES} in {pause}s.",
                    flush=True,
                )
                sleep(pause)
                continue
            raise
        try:
            try:
                pwd = ftp.pwd()
            except Exception:
                pwd = None
            print(f"login_directory_is_slash={pwd == '/'}", flush=True)
            result = execute_check(ftp, repo)
        except Exception as exc:
            if is_transient_ftp(exc) and attempt + 1 < total:
                print(
                    f"FTP read failed ({exc.__class__.__name__}). "
                    f"Retry {attempt + 1} of {CHECK_RETRIES} in {pause}s.",
                    flush=True,
                )
                sleep(pause)
                continue
            raise
        finally:
            close(ftp)
        problems = result.get("problems") or []
        if not problems:
            return result
        last = result
        if mismatch_can_wait(result) and attempt + 1 < total:
            print(
                "Live .htaccess does not match public/.htaccess. "
                f"Retry {attempt + 1} of {CHECK_RETRIES} in {pause}s.",
                flush=True,
            )
            sleep(pause)
            continue
        return result
    return last


def parse_time(value: str) -> datetime:
    text = str(value).strip()
    if text.endswith("Z"):
        text = text[:-1] + "+00:00"
    parsed = datetime.fromisoformat(text)
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=timezone.utc)
    return parsed.astimezone(timezone.utc)


def is_deploy_run(run: dict) -> bool:
    """True when this run is Deploy to cPanel, or the list was already filtered.

    `gh run list --workflow` returns only that workflow. A mixed list (tests,
    or a broader API call) must not let some other in-progress workflow pause
    the guard. `name` on a run is often the commit title, so it only counts
    when it is exactly the workflow name.
    """
    if not isinstance(run, dict):
        return False
    workflow = str(run.get("workflowName") or "")
    path = str(run.get("path") or "")
    name = str(run.get("name") or "")
    if workflow == DEPLOY_WORKFLOW_NAME or name == DEPLOY_WORKFLOW_NAME:
        return True
    if path.endswith(DEPLOY_WORKFLOW_FILE):
        return True
    if workflow or path:
        return False
    return True


def deploy_quiet_decision(runs: list, now: datetime, quiet_seconds: int = QUIET_SECONDS, poll_seconds: int = POLL_SECONDS) -> dict:
    """Decide whether it is safe to read the live docroot.

    An in-progress Deploy to cPanel run always waits. A run that finished
    less than `quiet_seconds` ago waits out the rest of that window. Anything
    older, or no runs at all, is ready.
    """
    deploys = [run for run in runs if is_deploy_run(run)]
    active = [run for run in deploys if str(run.get("status") or "").lower() != "completed"]
    if active:
        run = active[0]
        return {
            "action": "wait",
            "kind": "active",
            "seconds": poll_seconds,
            "reason": f"Deploy to cPanel run {run.get('databaseId')} is {run.get('status')}",
        }
    finished: list[tuple[datetime, dict]] = []
    for run in deploys:
        stamp = run.get("updatedAt") or run.get("createdAt")
        if not stamp:
            continue
        try:
            when = parse_time(stamp)
        except ValueError:
            continue
        finished.append((when, run))
    if not finished:
        return {
            "action": "ready",
            "kind": "none",
            "seconds": 0,
            "reason": "No completed Deploy to cPanel run to wait for.",
        }
    finished.sort(key=lambda item: item[0], reverse=True)
    when, run = finished[0]
    age = (now - when).total_seconds()
    if age < 0:
        age = 0
    if age < quiet_seconds:
        return {
            "action": "wait",
            "kind": "quiet",
            "seconds": max(1, int(quiet_seconds - age)),
            "reason": f"Deploy to cPanel run {run.get('databaseId')} finished {int(age)}s ago",
        }
    return {
        "action": "ready",
        "kind": "quiet",
        "seconds": 0,
        "reason": f"Deploy to cPanel run {run.get('databaseId')} finished {int(age)}s ago.",
    }


def wait_until_quiet(
    list_runs,
    sleep,
    now,
    *,
    budget_seconds: int = DEPLOY_WAIT_BUDGET_SECONDS,
    quiet_seconds: int = QUIET_SECONDS,
    poll_seconds: int = POLL_SECONDS,
    require_quiet: bool = False,
    list_retries: int = CHECK_RETRIES,
    retry_delay: int = RETRY_DELAY_SECONDS,
) -> dict:
    """Poll until the deploy window is clear.

    The in-progress budget is `budget_seconds` for one uninterrupted stretch
    of running deploys. The three-minute quiet window after a deploy finishes
    is extra, and a deploy that starts after that window gets its own budget.
    When the budget runs out and a deploy is still in progress, the guard
    checks anyway (`status` ready) and restore refuses (`status` busy). A
    `gh` failure is retried; restore then refuses, and the guard checks anyway
    so a GitHub API blip cannot hide a real hijack.
    """
    active_deadline = None
    list_failures = 0
    while True:
        try:
            runs = list_runs()
        except Exception as exc:
            list_failures += 1
            reason = "Could not list Deploy to cPanel runs: " + redact(exc)
            if list_failures > list_retries:
                if require_quiet:
                    reason += " Refusing to replace .htaccess."
                    print(reason, flush=True)
                    return {"status": "unknown", "reason": reason}
                print(reason + " Checking anyway.", flush=True)
                return {"status": "ready", "reason": reason}
            print(f"{reason} Retry {list_failures} of {list_retries} in {retry_delay}s.", flush=True)
            sleep(retry_delay)
            continue
        list_failures = 0
        decision = deploy_quiet_decision(
            runs,
            now(),
            quiet_seconds=quiet_seconds,
            poll_seconds=poll_seconds,
        )
        if decision["action"] == "ready":
            print(decision["reason"], flush=True)
            return {"status": "ready", "reason": decision["reason"]}
        if decision["kind"] != "active":
            active_deadline = None
            delay = max(0, min(int(decision["seconds"]), poll_seconds))
            if delay <= 0:
                reason = decision["reason"] + ". Nothing left to wait."
                if require_quiet:
                    reason += " Refusing to replace .htaccess."
                    print(reason, flush=True)
                    return {"status": "busy", "reason": reason}
                print(reason + " Checking anyway.", flush=True)
                return {"status": "ready", "reason": reason}
            print(f"{decision['reason']}. Waiting {delay}s.", flush=True)
            sleep(delay)
            continue
        current = now()
        if active_deadline is None:
            active_deadline = current + timedelta(seconds=budget_seconds)
        if current >= active_deadline:
            reason = f"{decision['reason']}. Waited {budget_seconds}s for Deploy to cPanel."
            if require_quiet:
                reason += " Refusing to replace .htaccess."
                print(reason, flush=True)
                return {"status": "busy", "reason": reason}
            print(reason + " Checking anyway.", flush=True)
            return {"status": "ready", "reason": reason}
        remaining = int((active_deadline - current).total_seconds())
        delay = max(0, min(int(decision["seconds"]), remaining))
        if delay <= 0:
            reason = decision["reason"] + ". Nothing left to wait."
            if require_quiet:
                reason += " Refusing to replace .htaccess."
                print(reason, flush=True)
                return {"status": "busy", "reason": reason}
            print(reason + " Checking anyway.", flush=True)
            return {"status": "ready", "reason": reason}
        print(f"{decision['reason']}. Waiting {delay}s.", flush=True)
        sleep(delay)


def list_deploy_runs(runner=None) -> list:
    """Return recent Deploy to cPanel runs. The token stays in the environment."""
    repo = os.environ.get("GITHUB_REPOSITORY") or ""
    cmd = [
        "gh",
        "run",
        "list",
        "--workflow",
        DEPLOY_WORKFLOW_FILE,
        "--limit",
        "20",
        "--json",
        "databaseId,status,conclusion,updatedAt,createdAt,workflowName,name,headBranch,event,url",
    ]
    if repo:
        cmd.extend(["--repo", repo])
    run = runner or subprocess.run
    completed = run(cmd, capture_output=True, text=True, timeout=60, check=False)
    if completed.returncode != 0:
        detail = (completed.stderr or completed.stdout or "gh run list failed").strip()
        raise RuntimeError(redact(detail))
    try:
        payload = json.loads(completed.stdout or "[]")
    except json.JSONDecodeError as exc:
        raise RuntimeError("gh run list did not return JSON") from exc
    if not isinstance(payload, list):
        raise RuntimeError("gh run list did not return a list")
    return [item for item in payload if is_deploy_run(item)]


def connect(cls: type[GuardedFTP]) -> GuardedFTP:
    host_raw = os.environ.get("FTP_HOST") or ""
    user = os.environ.get("FTP_USERNAME") or ""
    password = os.environ.get("FTP_PASSWORD") or ""
    if not host_raw or not user or not password:
        raise SystemExit("FTP_HOST, FTP_USERNAME, and FTP_PASSWORD are required.")
    host, port = parse_host(host_raw)
    if not host:
        raise SystemExit("FTP_HOST is empty after parsing.")
    ftp = cls(timeout=60)
    ftp.debugging = 0
    ftp.connect(host, port, timeout=60)
    ftp.login(user, password)
    ftp.set_pasv(True)
    return ftp


def close(ftp) -> None:
    try:
        ftp.quit()
    except Exception:
        pass


def workflow_error(text: str) -> str:
    # GitHub treats %0A inside a ::command as a newline. Collapse first, then
    # escape % so a line from the live file cannot start a second command.
    flat = " ".join(str(text).split())
    return flat.replace("%", "%25")[:500]


def emit(result: dict) -> int:
    diff = result.get("diff") or ""
    if diff:
        printable = "\n".join(f"| {line}" for line in diff.splitlines())
        sys.stdout.write(printable + "\n")
    problems = result.get("problems") or []
    for problem in problems:
        line = workflow_error(problem)
        print(f"::error::{line}", flush=True)
        print(f"- {line}", flush=True)
    if problems:
        return 1
    if result.get("uploaded"):
        print(
            f"RESTORED .htaccess bytes={result.get('bytes')} sha256={result.get('sha256')}",
            flush=True,
        )
        print("The hosting password is still the way back in. Rotate it in cPanel.", flush=True)
    elif "sha256" in result:
        print(
            f"Live .htaccess matches public/.htaccess bytes={result.get('bytes')} sha256={result.get('sha256')}",
            flush=True,
        )
    return 0


def main(argv: list[str]) -> int:
    command = argv[1] if len(argv) > 1 else ""
    if command == "wait-for-deploy":
        require_quiet = "--require-quiet" in argv[2:]
        outcome = wait_until_quiet(
            list_deploy_runs,
            time.sleep,
            lambda: datetime.now(timezone.utc),
            require_quiet=require_quiet,
        )
        if outcome["status"] == "ready":
            return 0
        print(f"::error::{workflow_error(outcome['reason'])}", flush=True)
        return 1
    if command not in {"check", "restore"}:
        print("Usage: htaccess-guard.py check|restore|wait-for-deploy", file=sys.stderr)
        return 2
    if command == "restore":
        reason = restore_allowed(os.environ)
        if reason:
            print(f"::error::{workflow_error(reason)}", flush=True)
            return 1
    repo = load_repo()
    if command == "restore":
        refusal = guard_repo(repo)
        if refusal:
            return emit({"problems": refusal})
    if command == "check":
        try:
            result = run_check_with_retries(repo, connect, time.sleep)
        except SystemExit:
            raise
        except Exception as exc:
            print(f"::error::{workflow_error('FTP login failed: ' + redact(exc))}", flush=True)
            return 1
        return emit(result)
    cls = RestoreFTP
    try:
        ftp = connect(cls)
    except SystemExit:
        raise
    except Exception as exc:
        print(f"::error::{workflow_error('FTP login failed: ' + redact(exc))}", flush=True)
        return 1
    try:
        try:
            pwd = ftp.pwd()
        except Exception:
            pwd = None
        print(f"login_directory_is_slash={pwd == '/'}", flush=True)
        result = execute_restore(ftp, repo)
        return emit(result)
    except Exception as exc:
        print(f"::error::{workflow_error(redact(exc))}", flush=True)
        return 1
    finally:
        close(ftp)


if __name__ == "__main__":
    try:
        raise SystemExit(main(sys.argv))
    except SystemExit:
        raise
    except Exception as exc:
        print("FATAL " + redact(exc), flush=True)
        raise SystemExit(1) from exc
