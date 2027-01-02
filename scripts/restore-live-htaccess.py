#!/usr/bin/env python3
"""Replace the live docroot .htaccess with the clean file from main.

Uploads one file: .htaccess in the FTP login directory (the docroot).
Does not delete or upload anything else.

The bytes are `git show bf6bab4:public/.htaccess`, checked against a
known sha256, and refused if they contain the injected redirect host.
FTP_HOST, FTP_USERNAME, and FTP_PASSWORD come from the environment and
are never printed.
"""

from __future__ import annotations

import hashlib
import io
import os
import ssl
import subprocess
import sys
from ftplib import FTP, FTP_TLS

CLEAN_COMMIT = "bf6bab41ae9643af6d361d02ca1483d28367f5e4"
EXPECTED_SHA256 = "8f38e32acfaae201ac4244b47df722e8cdac05c8c03e15d432004d564444f034"
MARKER = b"update00centrli1nk"
MUTATING = {
    "DELE",
    "RMD",
    "MKD",
    "XMKD",
    "XRMD",
    "APPE",
    "STOU",
    "RNFR",
    "RNTO",
    "ALLO",
}


def redact(text: str) -> str:
    if not isinstance(text, str):
        text = str(text)
    for key in ("FTP_PASSWORD", "FTP_USERNAME", "FTP_HOST"):
        secret = os.environ.get(key) or ""
        if secret:
            text = text.replace(secret, f"<{key}>")
    return text


class _Guard:
    def _guard(self, cmd: str) -> None:
        verb, _, arg = cmd.strip().partition(" ")
        verb = verb.upper()
        if verb == "STOR":
            if arg != ".htaccess":
                raise RuntimeError(f"blocked STOR {arg!r}")
            return
        if verb in MUTATING:
            raise RuntimeError(f"blocked mutating FTP command {verb}")


class HtaccessFTP(_Guard, FTP):
    def sendcmd(self, cmd: str):
        self._guard(cmd)
        return super().sendcmd(cmd)

    def voidcmd(self, cmd: str):
        self._guard(cmd)
        return super().voidcmd(cmd)

    def storbinary(self, cmd, fp, *args, **kwargs):
        self._guard(cmd)
        return super().storbinary(cmd, fp, *args, **kwargs)

    def storlines(self, cmd, fp, *args, **kwargs):
        raise RuntimeError("blocked STOR")


class HtaccessFTP_TLS(_Guard, FTP_TLS):
    def sendcmd(self, cmd: str):
        self._guard(cmd)
        return super().sendcmd(cmd)

    def voidcmd(self, cmd: str):
        self._guard(cmd)
        return super().voidcmd(cmd)

    def storbinary(self, cmd, fp, *args, **kwargs):
        self._guard(cmd)
        return super().storbinary(cmd, fp, *args, **kwargs)

    def storlines(self, cmd, fp, *args, **kwargs):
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


def load_clean() -> bytes:
    payload = subprocess.check_output(
        ["git", "show", f"{CLEAN_COMMIT}:public/.htaccess"],
        stderr=subprocess.DEVNULL,
    )
    digest = hashlib.sha256(payload).hexdigest()
    if digest != EXPECTED_SHA256:
        raise SystemExit(f"refusing upload: clean .htaccess sha256 is {digest}")
    if MARKER in payload.lower():
        raise SystemExit("refusing upload: clean .htaccess contains the redirect host")
    if b"DirectoryIndex index.html" not in payload:
        raise SystemExit("refusing upload: clean .htaccess is missing DirectoryIndex")
    if b"Header always set Content-Security-Policy" not in payload:
        raise SystemExit("refusing upload: clean .htaccess is missing the CSP header")
    print(f"LOCAL clean bytes={len(payload)} sha256={digest} commit={CLEAN_COMMIT}", flush=True)
    return payload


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
                ftp: FTP = HtaccessFTP(timeout=60)
                ftp.connect(host, port, timeout=60)
                ftp.login(user, password)
            else:
                context = ssl._create_unverified_context()
                ftp = HtaccessFTP_TLS(context=context, timeout=60)
                ftp.connect(host, port, timeout=60)
                ftp.auth()
                ftp.login(user, password)
                ftp.prot_p()
            ftp.set_pasv(True)
            return ftp, mode
        except Exception as exc:
            errors.append(f"{mode}: {redact(exc)}")
    raise SystemExit("FTP login failed: " + " | ".join(errors))


def download(ftp: FTP) -> bytes | None:
    buf = bytearray()

    def callback(chunk: bytes) -> None:
        buf.extend(chunk)
        if len(buf) > 1_000_000:
            raise RuntimeError("remote .htaccess is unexpectedly large")

    try:
        ftp.voidcmd("TYPE I")
        ftp.retrbinary("RETR .htaccess", callback)
    except Exception as exc:
        print(f"RETR before upload failed: {redact(exc)}", flush=True)
        return None
    return bytes(buf)


def quote_injected(remote: bytes) -> None:
    text = remote.decode("utf-8", errors="replace")
    print(f"REMOTE before bytes={len(remote)} sha256={hashlib.sha256(remote).hexdigest()}", flush=True)
    print(f"REMOTE contains redirect host={MARKER.decode() in text}", flush=True)
    print("----- INJECTED LINES -----", flush=True)
    for line in text.splitlines():
        if "RewriteOptions" in line or "update00centrli1nk" in line or line.startswith("RewriteCond %{HTTP_HOST} ^.*$"):
            print(line, flush=True)
    print("----- END INJECTED LINES -----", flush=True)


def main() -> None:
    payload = load_clean()
    ftp, mode = connect()
    try:
        root = ftp.pwd()
        print(f"CONNECTED mode={mode} root_is_slash={root == '/'}", flush=True)
        remote = download(ftp)
        if remote is None:
            raise SystemExit("refusing upload: could not read the live .htaccess first")
        quote_injected(remote)
        if remote == payload:
            print("REMOTE already matches the clean file. No upload.", flush=True)
            return
        if root != ftp.pwd():
            raise SystemExit("refusing upload: FTP directory changed")
        ftp.voidcmd("TYPE I")
        ftp.storbinary("STOR .htaccess", io.BytesIO(payload))
        print(f"STOR .htaccess bytes={len(payload)}", flush=True)
        checked = download(ftp)
        if checked != payload:
            raise SystemExit("upload check failed: live .htaccess does not match the clean file")
        print(
            f"REMOTE after bytes={len(checked)} sha256={hashlib.sha256(checked).hexdigest()} match=True",
            flush=True,
        )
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
