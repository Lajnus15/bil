"""Installerad version av bilenheten (skrivs av installation/uppdatering till /opt/korjournal/VERSION)."""

from __future__ import annotations

import os
from pathlib import Path

DEFAULT_VERSION_FILE = "/opt/korjournal/VERSION"


def version_file() -> Path:
    return Path(os.environ.get("KORJOURNAL_VERSION_FILE", DEFAULT_VERSION_FILE))


def installed_version() -> str | None:
    try:
        v = version_file().read_text().strip()
        return v or None
    except OSError:
        return None


def parse_version(v: str | None) -> tuple[int, ...]:
    """'1.0.12' → (1, 0, 12). Okänd version sorteras först."""
    if not v:
        return (0,)
    out = []
    for part in v.strip().lstrip("v").split("."):
        num = "".join(ch for ch in part if ch.isdigit())
        out.append(int(num) if num else 0)
    return tuple(out)
