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


RATES_HZ = (1.0, 2.0, 5.0)


def read_rate_setting(path: str | None, default: float) -> float:
    """Önskad uppdateringsfrekvens: från appens inställningsfil, annars konfigurationen."""
    if path:
        try:
            with open(path, encoding="utf-8") as fh:
                v = float(json.load(fh).get("rate_hz", default))
            return min(10.0, max(0.5, v))
        except (OSError, ValueError, TypeError, AttributeError):
            pass
    return min(10.0, max(0.5, float(default)))


class GpsdSource:
    """Läser TPV/SKY från gpsd. Återansluter automatiskt.

    Ställer även in mottagarens uppdateringsfrekvens (``?DEVICE`` med ``cycle``) – varje gång
    mottagaren kopplas in, eftersom t.ex. VK-162 (u-blox) går tillbaka till 1 Hz utan ström.
    """

    RATE_RETRY_S = 30.0

    def __init__(self, host: str = "127.0.0.1", port: int = 2947, rate_hz: float = 2.0,
                 rate_file: str | None = None, assist_file: str | None = None):
        self.host, self.port = host, port
        # Tid till fix (TTFF) sedan mottagaren dök upp i gpsd; assist_file skrivs av GPS-hjälpen.
        self.assist_file = assist_file
        self.attached_at: float | None = None
        self.attached_wall: float | None = None
        self.ttff: dict | None = None
        self._ttff_pending: dict | None = None
        self.default_rate_hz = rate_hz
        self.rate_file = rate_file
        self._sock: socket.socket | None = None
        self._rate_sent: dict[str, float] = {}
        self._rate_checked = 0.0
        self.satellites_used: int | None = None
        self.last_message_at: float = 0.0
        self.has_fix = False
        self.gps_time: datetime | None = None
        # För att skilja "ingen GPS-mottagare" från "mottagare utan fix":
        self.connected = False
        self.connected_at = 0.0
        self.devices: dict[str, dict] = {}     # path → {"path", "driver"}
        self.last_tpv_at = 0.0

    NO_DATA_S = 20.0

    @property
    def receiver(self) -> str:
        """'ok', 'no_receiver' (gpsd har ingen enhet eller får inga data) eller 'gpsd_down'."""
        if not self.connected:
            return "gpsd_down"
        now = time.monotonic()
        if now - self.connected_at < 8:
            return "ok" if self.devices or self.last_tpv_at else "starting"
        if not self.devices and now - self.last_tpv_at > self.NO_DATA_S:
            return "no_receiver"
        if now - self.last_tpv_at > self.NO_DATA_S:
            return "no_receiver"
        return "ok"

    @property
    def device(self) -> dict | None:
        return next(iter(self.devices.values()), None)

    @staticmethod
    def _dev(d: dict, old: dict | None = None) -> dict:
        out = {"path": d["path"], "driver": d.get("driver") or (old or {}).get("driver"),
               "rate_hz": (old or {}).get("rate_hz"), "max_rate_hz": (old or {}).get("max_rate_hz")}
        if d.get("cycle"):
            out["rate_hz"] = round(1 / float(d["cycle"]), 2)
        if d.get("mincycle"):
            out["max_rate_hz"] = round(1 / float(d["mincycle"]), 2)
        return out

    def _on_devices(self, msg: dict) -> None:
        cls = msg.get("class")
        if cls == "DEVICES":
            self.devices = {d["path"]: self._dev(d, self.devices.get(d["path"]))
                            for d in msg.get("devices", []) if d.get("path")}
            if self.devices:
                self._mark_attached()
            for path in self.devices:
                self._rate_sent.pop(path, None)      # ny/återansluten mottagare → ställ in igen
                self.apply_rate(path)
        elif cls == "DEVICE" and msg.get("path"):
            if msg.get("activated") in (0, "0", None) and "driver" not in msg:
                self.devices.pop(msg["path"], None)
                self._rate_sent.pop(msg["path"], None)
                if not self.devices:
                    self.attached_at = None
                log.warning("GPS-mottagaren %s kopplades bort", msg["path"])
            else:
                old = self.devices.get(msg["path"])
                self.devices[msg["path"]] = self._dev(msg, old)
                if old is None:
                    log.info("GPS-mottagare: %s (%s)", msg["path"], msg.get("driver", "?"))
                    self._mark_attached()
                    self._rate_sent.pop(msg["path"], None)
                self.apply_rate(msg["path"])

    def _mark_attached(self) -> None:
        if self.attached_at is None:
            self.attached_at = time.monotonic()
            self.attached_wall = time.time()
            self.ttff = None

    def _assisted(self) -> dict | None:
        """Skickade GPS-hjälpen data efter att mottagaren kopplades in?"""
        if not self.assist_file:
            return None
        try:
            with open(self.assist_file, encoding="utf-8") as fh:
                d = json.load(fh)
            at = datetime.fromisoformat(d["at"]).timestamp()
        except (OSError, ValueError, KeyError, TypeError):
            return None
        return d if self.attached_wall is not None and at >= self.attached_wall - 5 else None

    def _on_fix(self, mode: int) -> None:
        if mode < 3 or self.ttff is not None or self.attached_at is None:
            return
        a = self._assisted()
        self.ttff = {"s": round(time.monotonic() - self.attached_at, 1), "assisted": bool(a),
                     "assist": (a or {}).get("sent"), "time_source": (a or {}).get("time_source")}
        self._ttff_pending = self.ttff
        log.info("GPS-fix efter %.0f s%s", self.ttff["s"], " (med GPS-hjälp)" if a else "")

    def take_ttff(self) -> dict | None:
        """Ny mätning att logga (en gång per inkoppling)."""
        t, self._ttff_pending = self._ttff_pending, None
        return t

    @property
    def wanted_rate_hz(self) -> float:
        return read_rate_setting(self.rate_file, self.default_rate_hz)

    def apply_rate(self, path: str) -> None:
        """Be gpsd ställa in mottagarens frekvens om den skiljer sig från den önskade."""
        dev = self.devices.get(path)
        sock = self._sock
        if dev is None or sock is None:
            return
        want = self.wanted_rate_hz
        if dev.get("max_rate_hz"):
            want = min(want, dev["max_rate_hz"])
        if dev.get("rate_hz") is not None and abs(dev["rate_hz"] - want) < 0.01:
            return
        now = time.monotonic()
        if now - self._rate_sent.get(path, -1e9) < self.RATE_RETRY_S:
            return
        self._rate_sent[path] = now
        cmd = json.dumps({"path": path, "cycle": round(1 / want, 3)})
        try:
            sock.sendall(f"?DEVICE={cmd};\n".encode())
            log.info("Ställer in GPS-mottagaren %s på %.1f Hz", path, want)
        except OSError as exc:
            log.warning("Kunde inte ställa in GPS-frekvensen: %s", exc)

    def check_rate(self) -> None:
        """Anropas regelbundet: följer ändringar från appen och mottagare som återställts."""
        now = time.monotonic()
        if now - self._rate_checked < 10:
            return
        self._rate_checked = now
        for path in list(self.devices):
            self.apply_rate(path)

    def messages(self) -> Iterator[dict]:
        backoff = 1.0
        while True:
            try:
                with socket.create_connection((self.host, self.port), timeout=10) as sock:
                    sock.sendall(b'?WATCH={"enable":true,"json":true};\n')
                    self._sock = sock
                    self._rate_sent.clear()
                    self.attached_at = None
                    sock.settimeout(5)
                    backoff = 1.0
                    self.connected = True
                    self.connected_at = time.monotonic()
                    self.devices = {}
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
                self._sock = None
                log.warning("gpsd ej tillgänglig (%s), försöker igen om %.0f s", exc, backoff)
                self.has_fix = False
                self.connected = False
                yield {"class": "_DISCONNECTED"}
                time.sleep(backoff)
                backoff = min(backoff * 2, 30)

    def fixes(self) -> Iterator[Fix | None]:
        """Ger Fix-objekt, eller None som 'tick' när ingen fix finns (för heartbeat)."""
        last_hdop = None
        for msg in self.messages():
            self.last_message_at = time.monotonic()
            cls = msg.get("class")
            if cls in ("DEVICES", "DEVICE"):
                self._on_devices(msg)
                continue
            if cls == "SKY":
                if msg.get("hdop") is not None:
                    last_hdop = msg["hdop"]
                if "uSat" in msg:
                    self.satellites_used = msg["uSat"]
                elif "satellites" in msg:
                    self.satellites_used = sum(1 for s in msg["satellites"] if s.get("used"))
                continue
            if cls == "TPV":
                self.last_tpv_at = time.monotonic()
                if msg.get("device"):
                    self.devices.setdefault(msg["device"], {"path": msg["device"], "driver": None,
                                                            "rate_hz": None, "max_rate_hz": None})
                self.check_rate()
                if msg.get("time"):
                    try:
                        self.gps_time = parse_ts(msg["time"])
                    except ValueError:
                        pass
                fix = tpv_to_fix(msg, last_hdop)
                self.has_fix = fix is not None
                if fix is not None:
                    self._on_fix(fix.mode)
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
        self.receiver = "ok"
        self.device = {"path": path, "driver": "fil"}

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
