"""Serveruppdatering: versionskontroll mot GitHub Releases och status för uppdateringen.

API:t skriver en begäran (update/request.json); korjournal-server-update.path startar då
korjournal-server-update.sh, som hämtar senaste paketet och kör install-lxc.sh --update.
Status skrivs till update/status.json och visas i appen och på webben.
"""

from __future__ import annotations

import json
import os
import tempfile
import urllib.request
from pathlib import Path

from .db import iso, utcnow
from .version import installed_version, parse_version

DEFAULT_URL = "https://github.com/Lajnus15/bil/releases/download/android-latest/version.json"
STATE_DIR = Path(os.environ.get("KORJOURNAL_UPDATE_DIR", "/var/lib/korjournal/update"))
PREFIX = Path(os.environ.get("KORJOURNAL_PREFIX", "/opt/korjournal"))


def status_path() -> Path:
    return STATE_DIR / "status.json"


def request_path() -> Path:
    return STATE_DIR / "request.json"


def write_status(state: str, **extra) -> dict:
    st = {"state": state, "ts": iso(utcnow()), "installed": installed_version(), **extra}
    STATE_DIR.mkdir(parents=True, exist_ok=True)
    # Skrivs även av uppdateringen (som root) i en katalog som servern kan skriva i: skapa alltid en ny fil
    # (O_EXCL, följer inga symboliska länkar) med ett slumpat namn, och byt sedan namn.
    fd, tmp = tempfile.mkstemp(prefix=".status-", dir=STATE_DIR)
    try:
        with os.fdopen(fd, "w") as fh:
            fh.write(json.dumps(st, ensure_ascii=False))
        os.chmod(tmp, 0o644)
        os.replace(tmp, status_path())
    except BaseException:
        Path(tmp).unlink(missing_ok=True)
        raise
    return st


def read_status() -> dict | None:
    try:
        return json.loads(status_path().read_text())
    except (OSError, ValueError):
        return None


def fetch_manifest(url: str = DEFAULT_URL, timeout: float = 10) -> dict:
    req = urllib.request.Request(url, headers={"User-Agent": "korjournal-updater"})
    with urllib.request.urlopen(req, timeout=timeout) as r:  # noqa: S310 – fast https-adress
        return json.loads(r.read().decode("utf-8"))


def is_newer(latest: str | None, current: str | None) -> bool:
    if not latest:
        return False
    if not current or current.startswith("dev"):
        return True
    return parse_version(latest) > parse_version(current)
