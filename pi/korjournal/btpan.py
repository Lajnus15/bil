"""Bluetooth-internetdelning (Bluetooth PAN): telefonen delar internet till bilenheten.

Delas av API:t, BLE-tjänsten och korjournal-admin. Själva nätanslutningen sköts av
netwatch.sh (root, NetworkManager), som skriver nätstatus till ``network.json``.

Filer:

* ``<datakatalog>/bt-pan.json`` – kopplade telefoner (BLE-tjänsten skriver, netwatch läser)
* ``<körkatalog>/network.json`` – aktuell nätväg (netwatch skriver)
* ``<körkatalog>/bt-pair-request.json`` – begäran från API:t (öppna fönster / glöm telefon)
* ``<körkatalog>/bt-pair-state.json`` – ihopkopplingsfönstrets läge (BLE-tjänsten skriver)
"""

from __future__ import annotations

import json
import os
import re
import time
from pathlib import Path

PAIR_WINDOW_S = 120
NETWORK_STALE_S = 120
MAC_RE = re.compile(r"^[0-9A-F]{2}(:[0-9A-F]{2}){5}$")


def run_dir(cfg) -> Path:
    return Path(os.environ.get("KORJOURNAL_RUN_DIR") or Path(cfg.status_path).parent)


def pan_file(cfg) -> Path:
    return Path(os.environ.get("KORJOURNAL_PAN_FILE") or Path(cfg.db_path).parent / "bt-pan.json")


def network_file(cfg) -> Path:
    return run_dir(cfg) / "network.json"


def request_file(cfg) -> Path:
    return run_dir(cfg) / "bt-pair-request.json"


def state_file(cfg) -> Path:
    return run_dir(cfg) / "bt-pair-state.json"


def _read_json(p: Path):
    try:
        return json.loads(p.read_text())
    except (OSError, ValueError):
        return None


def write_json(p: Path, data) -> None:
    """Atomiskt: skriv till temporär fil och byt namn."""
    p.parent.mkdir(parents=True, exist_ok=True)
    tmp = p.with_name(p.name + ".tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False))
    os.replace(tmp, p)


def normalize_mac(addr: str) -> str | None:
    a = str(addr or "").strip().upper().replace("-", ":")
    return a if MAC_RE.match(a) else None


# ---------------------------------------------------------------------- kopplade telefoner
def read_paired(cfg) -> list[dict]:
    data = _read_json(pan_file(cfg))
    out = []
    for d in data if isinstance(data, list) else []:
        mac = normalize_mac(d.get("address", "")) if isinstance(d, dict) else None
        if mac:
            out.append({"address": mac, "name": str(d.get("name") or ""), "paired_at": d.get("paired_at")})
    return out


def add_paired(cfg, address: str, name: str = "") -> list[dict]:
    mac = normalize_mac(address)
    if not mac:
        raise ValueError("ogiltig Bluetooth-adress")
    lst = [d for d in read_paired(cfg) if d["address"] != mac]
    lst.insert(0, {"address": mac, "name": name, "paired_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())})
    write_json(pan_file(cfg), lst)
    return lst


def remove_paired(cfg, address: str) -> list[dict]:
    mac = normalize_mac(address)
    lst = [d for d in read_paired(cfg) if d["address"] != mac]
    write_json(pan_file(cfg), lst)
    return lst


# ---------------------------------------------------------------------- nätstatus
def read_network(cfg, now: float | None = None) -> dict | None:
    """Nätstatus från netwatch. ``None`` om den saknas; ``stale`` om netwatch inte skrivit på länge."""
    p = network_file(cfg)
    data = _read_json(p)
    if not isinstance(data, dict):
        return None
    try:
        age = (now or time.time()) - p.stat().st_mtime
    except OSError:
        return None
    via = data.get("via") if data.get("via") in ("bluetooth", "wifi", "ap", "none") else "none"
    addrs = [a for a in data.get("addresses") or [] if isinstance(a, dict) and a.get("ip")]
    return {
        "via": via,
        "internet": data.get("internet") if isinstance(data.get("internet"), bool) else None,
        "addresses": [{"iface": str(a.get("iface", "")), "ip": str(a["ip"])} for a in addrs],
        "bt_connected": bool(data.get("bt_connected")),
        "stale": age > NETWORK_STALE_S,
    }


# ---------------------------------------------------------------------- begäran från appen
def request_pair(cfg) -> None:
    write_json(request_file(cfg), {"action": "pair", "ts": time.time()})


def request_forget(cfg, address: str) -> None:
    mac = normalize_mac(address)
    if not mac:
        raise ValueError("ogiltig Bluetooth-adress")
    remove_paired(cfg, mac)   # netwatch slutar använda den direkt
    write_json(request_file(cfg), {"action": "forget", "address": mac, "ts": time.time()})


def take_request(cfg) -> dict | None:
    """Läser och tar bort en väntande begäran (BLE-tjänsten). Gamla begäranden ignoreras."""
    p = request_file(cfg)
    data = _read_json(p)
    if data is None:
        return None
    try:
        p.unlink()
    except OSError:
        pass
    if not isinstance(data, dict) or time.time() - float(data.get("ts", 0)) > 60:
        return None
    return data


def read_state(cfg, now: float | None = None) -> dict:
    data = _read_json(state_file(cfg)) or {}
    until = float(data.get("window_until", 0) or 0) if isinstance(data, dict) else 0
    left = max(0, round(until - (now or time.time())))
    return {"window_open": left > 0, "window_left_s": left, "error": data.get("error") if isinstance(data, dict) else None}


def status(cfg) -> dict:
    return {"paired": read_paired(cfg), **read_state(cfg), "network": read_network(cfg)}


class PairWindow:
    """Ihopkopplingsfönstret: bara medan det är öppet godkänns nya telefoner (ren logik, testbar)."""

    def __init__(self, clock=time.monotonic, length_s: float = PAIR_WINDOW_S):
        self.clock = clock
        self.length_s = length_s
        self.until = 0.0

    def open(self) -> None:
        self.until = self.clock() + self.length_s

    def close(self) -> None:
        self.until = 0.0

    def is_open(self) -> bool:
        return self.clock() < self.until

    def left_s(self) -> float:
        return max(0.0, self.until - self.clock())

    def accept(self) -> bool:
        """Ska en ihopkopplingsbegäran godkännas nu?"""
        return self.is_open()
