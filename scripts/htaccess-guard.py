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
"""

from __future__ import annotations

import difflib
import hashlib
import io
import os
import re
import sys
from ftplib import FTP, error_perm

MAX_BYTES = 1_000_000
DIFF_LINES = 200
ALLOWED_HOSTS = {"pulzivo.com"}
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
    for key in ("FTP_PASSWORD", "FTP_USERNAME", "FTP_HOST"):
        secret = os.environ.get(key) or ""
        if secret:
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
    if command not in {"check", "restore"}:
        print("Usage: htaccess-guard.py check|restore", file=sys.stderr)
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
    cls = ReadOnlyFTP if command == "check" else RestoreFTP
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
        result = execute_check(ftp, repo) if command == "check" else execute_restore(ftp, repo)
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
