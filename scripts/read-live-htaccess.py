#!/usr/bin/env python3
"""Read-only listing of the live cPanel docroot and a copy of .htaccess.

Uses FTP_HOST, FTP_USERNAME, and FTP_PASSWORD from the environment.
Never prints those values. Only sends inspection and download commands.
"""

from __future__ import annotations

import difflib
import hashlib
import os
import ssl
import sys
from ftplib import FTP, FTP_TLS, error_perm

MAX_BYTES = 200_000
MUTATING = {
    "DELE",
    "RMD",
    "MKD",
    "XMKD",
    "XRMD",
    "STOR",
    "APPE",
    "STOU",
    "RNFR",
    "RNTO",
    "ALLO",
}
TEXT_NAMES = {
    ".htaccess",
    ".user.ini",
    "php.ini",
    ".php.ini",
    ".htpasswd",
}


def redact(text: str) -> str:
    if not isinstance(text, str):
        text = str(text)
    for key in ("FTP_PASSWORD", "FTP_USERNAME", "FTP_HOST"):
        secret = os.environ.get(key) or ""
        if secret:
            text = text.replace(secret, f"<{key}>")
    return text


class ReadOnlyFTP(FTP):
    def _guard(self, cmd: str) -> None:
        verb = cmd.strip().split(" ", 1)[0].upper()
        if verb in MUTATING:
            raise RuntimeError(f"blocked mutating FTP command {verb}")

    def sendcmd(self, cmd: str):
        self._guard(cmd)
        return super().sendcmd(cmd)

    def voidcmd(self, cmd: str):
        self._guard(cmd)
        return super().voidcmd(cmd)

    def storbinary(self, *args, **kwargs):
        raise RuntimeError("blocked STOR")

    def storlines(self, *args, **kwargs):
        raise RuntimeError("blocked STOR")


class ReadOnlyFTP_TLS(FTP_TLS):
    def _guard(self, cmd: str) -> None:
        verb = cmd.strip().split(" ", 1)[0].upper()
        if verb in MUTATING:
            raise RuntimeError(f"blocked mutating FTP command {verb}")

    def sendcmd(self, cmd: str):
        self._guard(cmd)
        return super().sendcmd(cmd)

    def voidcmd(self, cmd: str):
        self._guard(cmd)
        return super().voidcmd(cmd)

    def storbinary(self, *args, **kwargs):
        raise RuntimeError("blocked STOR")

    def storlines(self, *args, **kwargs):
        raise RuntimeError("blocked STOR")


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


def connect() -> tuple[FTP, str]:
    host_raw = os.environ.get("FTP_HOST") or ""
    user = os.environ.get("FTP_USERNAME") or ""
    password = os.environ.get("FTP_PASSWORD") or ""
    if not host_raw or not user or not password:
        raise SystemExit("FTP credentials are missing from the environment")
    host, port = parse_host(host_raw)
    errors: list[str] = []
    for mode in ("plain", "tls"):
        try:
            if mode == "plain":
                ftp: FTP = ReadOnlyFTP(timeout=60)
                ftp.connect(host, port, timeout=60)
                ftp.login(user, password)
            else:
                context = ssl._create_unverified_context()
                ftp = ReadOnlyFTP_TLS(context=context, timeout=60)
                ftp.connect(host, port, timeout=60)
                ftp.auth()
                ftp.login(user, password)
                ftp.prot_p()
            ftp.set_pasv(True)
            try:
                ftp.sendcmd("OPTS UTF8 ON")
                ftp.encoding = "utf-8"
            except Exception:
                ftp.encoding = "latin-1"
            return ftp, mode
        except Exception as exc:
            errors.append(f"{mode}: {redact(exc)}")
    raise SystemExit("FTP login failed: " + " | ".join(errors))


def list_entries(ftp: FTP) -> list[dict]:
    try:
        entries = []
        for name, facts in ftp.mlsd("."):
            if name in {".", ".."}:
                continue
            entries.append(
                {
                    "name": name,
                    "type": facts.get("type", ""),
                    "size": facts.get("size", ""),
                    "modify": facts.get("modify", ""),
                }
            )
        return entries
    except Exception as exc:
        print(f"MLSD failed, using LIST: {redact(exc)}", flush=True)
        lines: list[str] = []
        try:
            ftp.retrlines("LIST -a", lines.append)
        except Exception:
            ftp.retrlines("LIST", lines.append)
        entries = []
        for line in lines:
            parts = line.split(maxsplit=8)
            if len(parts) < 9 or parts[0][:1] not in {"d", "-", "l"}:
                print(f"LIST {line}", flush=True)
                continue
            name = parts[8].split(" -> ", 1)[0]
            if name in {".", ".."}:
                continue
            kind = "dir" if parts[0].startswith("d") else "file"
            if parts[0].startswith("l"):
                kind = "link"
            entries.append({"name": name, "type": kind, "size": parts[4], "modify": "", "list": line})
        return entries


def interesting(name: str) -> bool:
    lower = name.lower()
    if lower in TEXT_NAMES or lower.startswith(".htaccess"):
        return True
    if lower.endswith((".php", ".phtml", ".phar", ".php5", ".php7", ".php8", ".cgi", ".pl")):
        return True
    if lower.startswith("google") and lower.endswith(".html"):
        return True
    if "update" in lower or "centr" in lower or "htaccess" in lower:
        return True
    return False


def download(ftp: FTP, name: str) -> bytes:
    buf = bytearray()
    too_big = False

    def callback(chunk: bytes) -> None:
        nonlocal too_big
        if too_big:
            return
        if len(buf) + len(chunk) > MAX_BYTES:
            buf.extend(chunk[: MAX_BYTES - len(buf)])
            too_big = True
            return
        buf.extend(chunk)

    ftp.voidcmd("TYPE I")
    ftp.retrbinary(f"RETR {name}", callback)
    if too_big:
        print(f"TRUNCATED {name} after {MAX_BYTES} bytes", flush=True)
    return bytes(buf)


def show_file(label: str, name: str, data: bytes, repo: bytes | None) -> None:
    digest = hashlib.sha256(data).hexdigest()
    print(f"FILE {label} name={name} bytes={len(data)} sha256={digest}", flush=True)
    text = data.decode("utf-8", errors="replace")
    print(f"----- BEGIN {label} -----", flush=True)
    sys.stdout.write(text)
    if not text.endswith("\n"):
        sys.stdout.write("\n")
    print(f"----- END {label} -----", flush=True)
    if repo is None:
        return
    repo_digest = hashlib.sha256(repo).hexdigest()
    print(f"REPO public/.htaccess sha256={repo_digest} match={digest == repo_digest}", flush=True)
    diff = difflib.unified_diff(
        repo.decode("utf-8", errors="replace").splitlines(keepends=True),
        text.splitlines(keepends=True),
        fromfile="public/.htaccess",
        tofile=label,
    )
    diff_text = "".join(diff)
    print("----- BEGIN DIFF -----", flush=True)
    sys.stdout.write(diff_text if diff_text.endswith("\n") or not diff_text else diff_text + "\n")
    if not diff_text:
        print("(no diff)", flush=True)
    print("----- END DIFF -----", flush=True)


def probe_parent(ftp: FTP, root: str) -> None:
    try:
        ftp.cwd("..")
        parent = ftp.pwd()
        same = parent == root
        print(f"PARENT accessible same_as_root={same}", flush=True)
        if same:
            ftp.cwd(root)
            return
        entries = list_entries(ftp)
        names = sorted(item["name"] for item in entries)
        print("PARENT names: " + ", ".join(names), flush=True)
        lowered = {name.lower() for name in names}
        wide = len({"etc", "usr", "bin", "var", "boot"} & lowered) >= 2 or len(names) > 80
        if wide:
            print("PARENT listed only (wide root)", flush=True)
        elif ".htaccess" in names:
            data = download(ftp, ".htaccess")
            show_file("parent/.htaccess", ".htaccess", data, None)
        ftp.cwd(root)
    except Exception as exc:
        print(f"PARENT not listed: {redact(exc)}", flush=True)
        try:
            ftp.cwd(root)
        except Exception:
            pass


def main() -> None:
    repo_path = os.path.join(os.path.dirname(__file__), "..", "public", ".htaccess")
    repo = open(repo_path, "rb").read()
    ftp, mode = connect()
    try:
        root = ftp.pwd()
        print(f"CONNECTED mode={mode} root_is_slash={root == '/'}", flush=True)
        entries = list_entries(ftp)
        print(f"ROOT entries={len(entries)}", flush=True)
        for item in sorted(entries, key=lambda row: row["name"].lower()):
            extra = item.get("list", "")
            print(
                f"ENTRY type={item['type']} size={item['size']} modify={item['modify']} name={item['name']}"
                + (f" list={extra}" if extra else ""),
                flush=True,
            )
        names = {item["name"] for item in entries}
        targets = [name for name in sorted(names) if interesting(name)]
        if ".htaccess" not in targets and ".htaccess" in names:
            targets.insert(0, ".htaccess")
        print("DOWNLOAD " + (", ".join(targets) if targets else "(none)"), flush=True)
        for name in targets:
            try:
                data = download(ftp, name)
            except error_perm as exc:
                print(f"RETR {name} FAILED {redact(exc)}", flush=True)
                continue
            repo_bytes = repo if name == ".htaccess" else None
            show_file(name, name, data, repo_bytes)
        probe_parent(ftp, root)
    finally:
        try:
            ftp.quit()
        except Exception:
            pass


if __name__ == "__main__":
    try:
        main()
    except SystemExit:
        raise
    except Exception as exc:
        print("FATAL " + redact(exc), flush=True)
        raise SystemExit(1) from exc
