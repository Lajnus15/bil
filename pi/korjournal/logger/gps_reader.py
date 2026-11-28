"""GPS-källor. Standard är gpsd (JSON-protokollet över TCP), utan externa beroenden.

Tidsstämplar tas från GPS-tiden i TPV-meddelandet – Raspberry Pi saknar
realtidsklocka och har ingen internet-NTP, så systemklockan kan vara fel vid start.
"""

from __future__ import annotations

import json
import logging
import socket
import time
from datetime import datetime
from typing import Iterator

from ..db import parse_ts
from .trip_detector import Fix

log = logging.getLogger(__name__)


def tpv_to_fix(msg: dict, last_hdop: float | None = None) -> Fix | None:
    if msg.get("class") != "TPV":
        return None
    mode = int(msg.get("mode", 0))
    if mode < 2 or "lat" not in msg or "lon" not in msg or "time" not in msg:
        return None
    try:
        ts = parse_ts(msg["time"])
    except ValueError:
        return None
    if ts.year < 2020:          # GPS-veckoöverslag/ogiltig tid
        return None
    hdop = msg.get("hdop", last_hdop)
    return Fix(
        ts=ts,
        lat=float(msg["lat"]),
        lon=float(msg["lon"]),
        speed=float(msg["speed"]) if msg.get("speed") is not None else None,
        heading=float(msg["track"]) if msg.get("track") is not None else None,
        alt=float(msg.get("altMSL", msg.get("alt"))) if msg.get("altMSL", msg.get("alt")) is not None else None,
        hdop=float(hdop) if hdop is not None else None,
        mode=mode,
    )


class GpsdSource:
    """Läser TPV/SKY från gpsd. Återansluter automatiskt."""

    def __init__(self, host: str = "127.0.0.1", port: int = 2947):
        self.host, self.port = host, port
        self.satellites_used: int | None = None
        self.last_message_at: float = 0.0
        self.has_fix = False
        self.gps_time: datetime | None = None

    def messages(self) -> Iterator[dict]:
        backoff = 1.0
        while True:
            try:
                with socket.create_connection((self.host, self.port), timeout=10) as sock:
                    sock.sendall(b'?WATCH={"enable":true,"json":true};\n')
                    sock.settimeout(5)
                    backoff = 1.0
                    buf = b""
                    while True:
                        try:
                            chunk = sock.recv(65536)
                        except socket.timeout:
                            yield {"class": "_TIMEOUT"}
                            continue
                        if not chunk:
                            raise ConnectionError("gpsd stängde anslutningen")
                        buf += chunk
                        while b"\n" in buf:
                            line, buf = buf.split(b"\n", 1)
                            if not line.strip():
                                continue
                            try:
                                yield json.loads(line)
                            except json.JSONDecodeError:
                                continue
            except OSError as exc:
                log.warning("gpsd ej tillgänglig (%s), försöker igen om %.0f s", exc, backoff)
                self.has_fix = False
                yield {"class": "_DISCONNECTED"}
                time.sleep(backoff)
                backoff = min(backoff * 2, 30)

    def fixes(self) -> Iterator[Fix | None]:
        """Ger Fix-objekt, eller None som 'tick' när ingen fix finns (för heartbeat)."""
        last_hdop = None
        for msg in self.messages():
            self.last_message_at = time.monotonic()
            cls = msg.get("class")
            if cls == "SKY":
                if msg.get("hdop") is not None:
                    last_hdop = msg["hdop"]
                if "uSat" in msg:
                    self.satellites_used = msg["uSat"]
                elif "satellites" in msg:
                    self.satellites_used = sum(1 for s in msg["satellites"] if s.get("used"))
                continue
            if cls == "TPV":
                if msg.get("time"):
                    try:
                        self.gps_time = parse_ts(msg["time"])
                    except ValueError:
                        pass
                fix = tpv_to_fix(msg, last_hdop)
                self.has_fix = fix is not None
                yield fix
            elif cls in ("_TIMEOUT", "_DISCONNECTED"):
                self.has_fix = False if cls == "_DISCONNECTED" else self.has_fix
                yield None


class FileSource:
    """Spelar upp en fil med gpsd-JSON (en TPV/SKY per rad). För test och simulering.

    ``realtime=False`` spelar upp så snabbt som möjligt (tider tas ändå från filen).
    """

    def __init__(self, path: str, realtime: bool = False, speedup: float = 1.0):
        self.path, self.realtime, self.speedup = path, realtime, speedup
        self.satellites_used: int | None = None
        self.has_fix = False
        self.gps_time: datetime | None = None
        self.last_message_at = 0.0

    def fixes(self) -> Iterator[Fix | None]:
        prev_ts = None
        last_hdop = None
        with open(self.path, encoding="utf-8") as fh:
            for line in fh:
                line = line.strip()
                if not line:
                    continue
                msg = json.loads(line)
                if msg.get("class") == "SKY":
                    last_hdop = msg.get("hdop", last_hdop)
                    continue
                if msg.get("class") == "_POWER_CUT":
                    raise PowerCutSimulated()
                fix = tpv_to_fix(msg, last_hdop)
                self.has_fix = fix is not None
                if fix is not None:
                    self.gps_time = fix.ts
                    if self.realtime and prev_ts is not None:
                        time.sleep(max(0.0, (fix.ts - prev_ts).total_seconds() / self.speedup))
                    prev_ts = fix.ts
                yield fix


class PowerCutSimulated(Exception):
    """Används av FileSource för att simulera strömavbrott i tester."""
