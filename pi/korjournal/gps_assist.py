"""GPS-hjälp vid start (u-blox AID): snabbare fix för mottagare utan backupbatteri (t.ex. VK-162).

Utan batteri glömmer mottagaren tid, position och satellitbanor varje gång bilen stängs av, och
varje start blir en kallstart (ofta flera minuter i en bil). Den här modulen

* **sparar** mottagarens satellitdata (UBX-AID-EPH/ALM/HUI) medan den har fix, och
* **återställer** den vid nästa start tillsammans med senaste position och aktuell tid (UBX-AID-INI),
  så att mottagaren slipper leta från noll.

Tid vid start kommer från en klockmodul (RTC) om den finns, annars från telefonen (appen skickar sin
klocka vid varje kontakt, se ``POST /api/system/time``). Utan pålitlig tid skickas ingen hjälp.

All kommunikation går via gpsd: rå UBX skickas på kontrollsocketen (``&/dev/gps0=<hex>``) och svar
läses med ``?WATCH={"raw":2}``. Fel ignoreras alltid – då blir det en vanlig kallstart som tidigare.
"""

from __future__ import annotations

import argparse
import json
import logging
import os
import socket
import sqlite3
import struct
import sys
import time
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from pathlib import Path

log = logging.getLogger("korjournal.gps_assist")

SYNC = b"\xb5\x62"
CLS_AID = 0x0B
ID_INI, ID_HUI, ID_ALM, ID_EPH = 0x01, 0x02, 0x30, 0x31

GPS_EPOCH = datetime(1980, 1, 6, tzinfo=timezone.utc)
LEAP_SECONDS = 18                      # GPS − UTC (oförändrat sedan 2017)
EPH_MAX_AGE_S = 4 * 3600               # ephemeris gäller ungefär ±2 h från sändning; 4 h är en säker gräns
ALM_MAX_AGE_S = 30 * 86400
PHONE_TIME_MAX_AGE_S = 6 * 3600


# ---------------------------------------------------------------------- UBX-ramar
def checksum(body: bytes) -> bytes:
    """8-bitars Fletcher över klass, id, längd och data."""
    a = b = 0
    for x in body:
        a = (a + x) & 0xFF
        b = (b + a) & 0xFF
    return bytes((a, b))


def ubx(cls: int, mid: int, payload: bytes = b"") -> bytes:
    body = struct.pack("<BBH", cls, mid, len(payload)) + payload
    return SYNC + body + checksum(body)


@dataclass
class Msg:
    cls: int
    id: int
    payload: bytes

    @property
    def raw(self) -> bytes:
        return ubx(self.cls, self.id, self.payload)


def split_ubx(data: bytes) -> tuple[list[Msg], bytes]:
    """Hittar giltiga UBX-meddelanden i en ström (NMEA, JSON och skräp hoppas över).

    Returnerar meddelandena och resten av bufferten (ett ofullständigt meddelande på slutet)."""
    out: list[Msg] = []
    i = 0
    n = len(data)
    while True:
        j = data.find(SYNC, i)
        if j < 0:
            return out, data[-1:] if data.endswith(b"\xb5") else b""
        if j + 6 > n:
            return out, data[j:]
        cls, mid, length = struct.unpack_from("<BBH", data, j + 2)
        end = j + 6 + length + 2
        if length > 4096:
            i = j + 2
            continue
        if end > n:
            return out, data[j:]
        if data[end - 2:end] == checksum(data[j + 2:end - 2]):
            out.append(Msg(cls, mid, data[j + 6:end - 2]))
            i = end
        else:
            i = j + 2


def gps_week_tow(t: datetime) -> tuple[int, int]:
    """UTC → GPS-vecka och tid i veckan (ms)."""
    gps = t.astimezone(timezone.utc) - GPS_EPOCH + timedelta(seconds=LEAP_SECONDS)
    secs = gps.total_seconds()
    week = int(secs // (7 * 86400))
    tow_ms = int(round((secs - week * 7 * 86400) * 1000))
    return week, tow_ms


def aid_ini(lat: float | None, lon: float | None, pos_acc_m: float, t: datetime | None, t_acc_s: float) -> bytes:
    """UBX-AID-INI (48 byte): ungefärlig position (lat/lon) och tid."""
    flags = 0
    lat_i = lon_i = 0
    acc_cm = 0
    if lat is not None and lon is not None:
        flags |= 0x01 | 0x20 | 0x40            # pos, lla, altInv (höjd okänd)
        lat_i, lon_i = int(round(lat * 1e7)), int(round(lon * 1e7))
        acc_cm = int(min(pos_acc_m, 4.0e7) * 100)
    wn = tow = 0
    t_ms = t_ns = 0
    if t is not None:
        flags |= 0x02                          # time
        wn, tow = gps_week_tow(t)
        t_ms = int(t_acc_s * 1000)
    payload = struct.pack("<iiiIHHIiIIiII", lat_i, lon_i, 0, acc_cm, 0, wn, tow, 0, t_ms, t_ns, 0, 0, flags)
    assert len(payload) == 48
    return ubx(CLS_AID, ID_INI, payload)


# Fullständiga svar (kortare = "ingen data för satelliten").
EPH_FULL = 104
ALM_FULL = 40
HUI_FULL = 72


def useful(m: Msg) -> bool:
    if m.cls != CLS_AID:
        return False
    return (m.id == ID_EPH and len(m.payload) == EPH_FULL) or (m.id == ID_ALM and len(m.payload) == ALM_FULL) \
        or (m.id == ID_HUI and len(m.payload) == HUI_FULL)


# ---------------------------------------------------------------------- tid
@dataclass
class TrustedTime:
    now: datetime
    accuracy_s: float
    source: str


def boot_id() -> str:
    try:
        return Path("/proc/sys/kernel/random/boot_id").read_text().strip()
    except OSError:
        return ""


def rtc_synced(sys_rtc: Path = Path("/sys/class/rtc/rtc0")) -> bool:
    """Klockmodul som satt systemklockan vid start (hctosys) – då är systemklockan pålitlig."""
    try:
        return (sys_rtc / "hctosys").read_text().strip() == "1"
    except OSError:
        return False


def trusted_time(run_dir: Path, *, rtc: bool | None = None, now_mono: float | None = None,
                 current_boot: str | None = None, wall: datetime | None = None) -> TrustedTime | None:
    """Pålitlig tid just nu: klockmodul (RTC) i första hand, annars telefonens senaste tid."""
    wall = wall or datetime.now(timezone.utc)
    if rtc if rtc is not None else rtc_synced():
        return TrustedTime(wall, 2.0, "rtc")
    p = run_dir / "phone-time.json"
    try:
        d = json.loads(p.read_text())
        if d.get("boot_id") != (current_boot if current_boot is not None else boot_id()):
            return None
        mono = now_mono if now_mono is not None else time.monotonic()
        elapsed = mono - float(d["received_monotonic"])
        if elapsed < 0 or elapsed > PHONE_TIME_MAX_AGE_S:
            return None
        phone = datetime.fromisoformat(str(d["phone_ts"]).replace("Z", "+00:00"))
        return TrustedTime(phone + timedelta(seconds=elapsed), 3.0, "phone")
    except (OSError, ValueError, KeyError, TypeError):
        return None


# ---------------------------------------------------------------------- gpsd
class Gpsd:
    """Rå UBX till och från mottagaren via gpsd."""

    def __init__(self, device: str = "/dev/gps0", host: str = "127.0.0.1", port: int = 2947,
                 control: str | None = None):
        self.device, self.host, self.port = device, host, port
        self.control = control or os.environ.get("GPSD_SOCKET", "/var/run/gpsd.sock")

    def send(self, frames: list[bytes]) -> int:
        """Skickar UBX-ramar; returnerar antal som gpsd godkände."""
        ok = 0
        with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as s:
            s.settimeout(3)
            s.connect(self.control)
            for f in frames:
                s.sendall(f"&{self.device}={f.hex()}\n".encode())
                if s.recv(64).startswith(b"OK"):
                    ok += 1
                time.sleep(0.02)               # mottagarens indatabuffert är liten
        return ok

    def collect(self, polls: list[bytes], seconds: float = 6.0) -> list[Msg]:
        return self._collect(polls, seconds)

    def _collect(self, polls: list[bytes], seconds: float) -> list[Msg]:
        """Skickar frågor och samlar UBX-svar från den råa strömmen under `seconds`."""
        msgs: list[Msg] = []
        with socket.create_connection((self.host, self.port), timeout=3) as tcp:
            tcp.sendall(('?WATCH={"enable":true,"raw":2,"device":"%s"};\n' % self.device).encode())
            # Vänta på gpsd:s svar (VERSION/DEVICES) så att bevakningen är igång innan frågorna skickas.
            buf = tcp.recv(65536)
            self.send(polls)
            end = time.monotonic() + seconds
            while time.monotonic() < end:
                try:
                    chunk = tcp.recv(65536)
                except socket.timeout:
                    continue
                if not chunk:
                    break
                found, buf = split_ubx(buf + chunk)
                msgs.extend(found)
        return msgs


# ---------------------------------------------------------------------- spara / återställa
def state_dir(cfg) -> Path:
    return Path(os.environ.get("KORJOURNAL_ASSIST_DIR") or Path(cfg.db_path).parent / "gps-assist")


def run_dir(cfg) -> Path:
    return Path(os.environ.get("KORJOURNAL_RUN_DIR") or Path(cfg.status_path).parent)


def _write(p: Path, data) -> None:
    p.parent.mkdir(parents=True, exist_ok=True)
    tmp = p.with_name(p.name + ".tmp")
    tmp.write_text(json.dumps(data))
    os.replace(tmp, p)


def read_status(cfg) -> dict:
    try:
        return json.loads(Path(cfg.status_path).read_text())
    except (OSError, ValueError):
        return {}


def fresh_fix(cfg, max_age_s: float = 10.0) -> bool:
    """Har loggtjänsten fix just nu (statusfilen skrivs varannan sekund)?"""
    try:
        age = time.time() - Path(cfg.status_path).stat().st_mtime
    except OSError:
        return False
    return age < max_age_s and bool(read_status(cfg).get("has_fix"))


def last_position(cfg) -> tuple[float, float] | None:
    try:
        conn = sqlite3.connect(f"file:{cfg.db_path}?mode=ro", uri=True, timeout=5)
        try:
            r = conn.execute("SELECT lat, lon FROM gps_points ORDER BY ts DESC LIMIT 1").fetchone()
        finally:
            conn.close()
        return (r[0], r[1]) if r else None
    except sqlite3.Error:
        return None


def save(cfg, gpsd: Gpsd, *, now: datetime | None = None) -> dict | None:
    """Sparar satellitdata från mottagaren (kräver fix). Returnerar det sparade eller None."""
    st = read_status(cfg)
    if not st.get("has_fix"):
        log.info("Ingen fix – sparar inte GPS-hjälp")
        return None
    polls = [ubx(CLS_AID, ID_HUI), ubx(CLS_AID, ID_ALM), ubx(CLS_AID, ID_EPH)]
    msgs = [m for m in gpsd.collect(polls) if useful(m)]
    eph = {m.payload[:4]: m for m in msgs if m.id == ID_EPH}
    alm = {m.payload[:4]: m for m in msgs if m.id == ID_ALM}
    hui = [m for m in msgs if m.id == ID_HUI][-1:]
    if not eph and not alm:
        log.warning("Mottagaren svarade inte på AID-frågor (ingen u-blox?)")
        return None
    pos = (st.get("position") or {})
    data = {
        "saved_at": (now or datetime.now(timezone.utc)).isoformat(),
        "lat": pos.get("lat"), "lon": pos.get("lon"),
        "eph": [m.raw.hex() for m in eph.values()],
        "alm": [m.raw.hex() for m in alm.values()],
        "hui": [m.raw.hex() for m in hui],
    }
    _write(state_dir(cfg) / "aid.json", data)
    log.info("GPS-hjälp sparad: %d ephemeris, %d almanacka", len(eph), len(alm))
    return data


def plan_restore(saved: dict | None, t: TrustedTime | None, pos: tuple[float, float] | None) -> tuple[list[bytes], list[str]]:
    """Vilka ramar som ska skickas (ren logik). Utan pålitlig tid skickas inget."""
    if t is None:
        return [], []
    frames: list[bytes] = []
    what: list[str] = []
    saved = saved or {}
    lat, lon = (pos if pos else (saved.get("lat"), saved.get("lon")))
    frames.append(aid_ini(lat, lon, 5000.0, t.now, t.accuracy_s))
    what.append("tid" + (" och position" if lat is not None else ""))
    try:
        age = (t.now - datetime.fromisoformat(saved["saved_at"])).total_seconds()
    except (KeyError, ValueError, TypeError):
        age = None
    if age is not None and 0 <= age <= ALM_MAX_AGE_S:
        hui = [bytes.fromhex(h) for h in saved.get("hui", [])]
        alm = [bytes.fromhex(h) for h in saved.get("alm", [])]
        frames += hui + alm
        if alm:
            what.append(f"almanacka ({len(alm)})")
        if age <= EPH_MAX_AGE_S:
            eph = [bytes.fromhex(h) for h in saved.get("eph", [])]
            frames += eph
            if eph:
                what.append(f"ephemeris ({len(eph)}, {round(age / 60)} min gammal)")
    return frames, what


def restore(cfg, gpsd: Gpsd, *, wait_s: float = 180.0, poll_s: float = 2.0) -> dict | None:
    """Vid start: vänta på pålitlig tid och skicka hjälpen. Avbryts om mottagaren redan har fix."""
    end = time.monotonic() + wait_s
    try:
        saved = json.loads((state_dir(cfg) / "aid.json").read_text())
    except (OSError, ValueError):
        saved = None
    pos = last_position(cfg)
    while time.monotonic() < end:
        if fresh_fix(cfg):
            log.info("Mottagaren har redan fix – ingen hjälp behövs")
            return None
        t = trusted_time(run_dir(cfg))
        if t is not None:
            frames, what = plan_restore(saved, t, pos)
            try:
                sent = gpsd.send(frames)
            except OSError as exc:
                log.warning("Kunde inte skicka GPS-hjälp: %s", exc)
                return None
            result = {"at": datetime.now(timezone.utc).isoformat(), "boot_id": boot_id(), "time_source": t.source,
                      "sent": what, "frames": len(frames), "accepted": sent}
            _write(run_dir(cfg) / "gps-assist.json", result)
            log.info("GPS-hjälp skickad (%s, tid från %s): %d/%d ramar", ", ".join(what), t.source, sent, len(frames))
            return result
        time.sleep(poll_s)
    log.info("Ingen pålitlig tid inom %d s – ingen GPS-hjälp (kallstart)", wait_s)
    return None


def main(argv: list[str] | None = None) -> int:
    from .config import load_config

    ap = argparse.ArgumentParser(description="Körjournal – GPS-hjälp (u-blox AID)")
    ap.add_argument("cmd", choices=["save", "restore"])
    ap.add_argument("--device", default="/dev/gps0")
    ap.add_argument("--wait", type=float, default=180.0)
    ap.add_argument("--config")
    args = ap.parse_args(argv)
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(name)s: %(message)s")
    cfg = load_config(args.config)
    g = Gpsd(args.device, cfg.gpsd_host, cfg.gpsd_port)
    try:
        if args.cmd == "save":
            save(cfg, g)
        else:
            restore(cfg, g, wait_s=args.wait)
    except Exception as exc:  # noqa: BLE001 – GPS-hjälp får aldrig störa något annat
        log.warning("GPS-hjälp misslyckades: %s", exc)
    return 0


if __name__ == "__main__":
    sys.exit(main())
