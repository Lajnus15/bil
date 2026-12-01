"""Loggtjänsten: läser GPS, detekterar resor och lagrar allt i SQLite.

Startas av systemd vid uppstart (bilen startas → Pi:n får ström → tjänsten startar).
Inget manuellt ingrepp behövs. Vid SIGTERM (kontrollerad avstängning) skrivs
buffrad data och sessionen markeras som korrekt avslutad. Vid plötsligt
strömavbrott återupptas/avslutas resan automatiskt vid nästa start.
"""

from __future__ import annotations

import argparse
import json
import logging
import os
import signal
import sys
import time
from datetime import datetime, timedelta
from pathlib import Path

from ..config import Config, gps_rate_file, load_config
from ..db import iso, log_event, open_db, parse_ts, transaction
from .gps_reader import FileSource, GpsdSource, PowerCutSimulated
from .store import Store
from .trip_detector import Fix, TripDetector, TripEnded, TripStarted

log = logging.getLogger("korjournal.logger")


def _uptime_s() -> float:
    try:
        return float(Path("/proc/uptime").read_text().split()[0])
    except (OSError, ValueError, IndexError):
        return time.monotonic()


class LoggerService:
    def __init__(self, cfg: Config, source):
        self.cfg = cfg
        self.source = source
        self.conn = open_db(cfg.db_path)
        self.store = Store(self.conn, cfg)
        self.detector = TripDetector(cfg.trip)
        self._stop = False
        self._last_flush = time.monotonic()
        self._last_heartbeat = 0.0
        self._last_status_write = 0.0
        self._first_fix_seen = False
        self._last_fix: Fix | None = None
        self._boot_uptime_anchor = _uptime_s()

    # ------------------------------------------------------------------
    def setup(self) -> None:
        self.store.start_session()
        row = self.conn.execute("SELECT MAX(ts) FROM gps_points").fetchone()
        if row and row[0]:
            self.store._last_written_ts = parse_ts(row[0])
        open_trip = self.store.load_open_trip()
        if open_trip is not None:
            log.info("Återupptar öppen resa %s (senaste punkt %s)", self.store.trip_id, iso(open_trip.last_ts))
            self.detector.restore_open_trip(open_trip)
        self._pending_anchor = None if open_trip else self.store.last_known_position()

    def stop(self, *_):
        self._stop = True

    def _on_first_fix(self, fix: Fix) -> None:
        self._first_fix_seen = True
        # GPS-tiden är den enda pålitliga klockan. Starttiden beräknas från drifttiden.
        boot_ts = fix.ts - timedelta(seconds=max(0.0, _uptime_s()))
        self.store.set_first_fix(fix.ts, boot_ts)
        self.detector.session_start = max(boot_ts, fix.ts - timedelta(seconds=300))
        if self._pending_anchor is not None:
            lat, lon = self._pending_anchor
            # Bilen har stått på sista kända position sedan den startades.
            self.detector.restore_anchor(lat, lon, self.detector.session_start)
        log.info("Första GPS-fix %s (%.5f, %.5f)", iso(fix.ts), fix.lat, fix.lon)

    def handle_fix(self, fix: Fix) -> None:
        if not self._first_fix_seen:
            self._on_first_fix(fix)
        events = self.detector.process(fix)
        consumed = False
        for ev in events:
            self.store.handle(ev)
            if isinstance(ev, TripStarted):
                log.info("Resa påbörjad %s", iso(ev.stats.start_ts))
                consumed = True
            elif isinstance(ev, TripEnded):
                log.info("Resa avslutad %s (%s, %.2f km)", iso(ev.end_ts), ev.reason, ev.stats.distance_m / 1000)
            else:
                consumed = True
        if not consumed and self.detector.trip is None:
            self.store.record_idle(fix)
        self._last_fix = fix

    def periodic(self, force: bool = False) -> None:
        now = time.monotonic()
        if force or now - self._last_flush >= self.cfg.commit_interval_s:
            self.store.flush()
            self._last_flush = now
        if force or now - self._last_heartbeat >= self.cfg.heartbeat_interval_s:
            self.store.heartbeat(self.status_name(), self._last_fix)
            self._last_heartbeat = now
        take = getattr(self.source, "take_ttff", None)
        ttff = take() if take else None
        if ttff is not None:
            # Historik över tid till fix (visas i korjournal-admin gps-status).
            with transaction(self.store.conn):
                log_event(self.store.conn, "gps_fix", json.dumps(ttff, ensure_ascii=False))
        if force or now - self._last_status_write >= 2.0:
            self.write_status()
            self._last_status_write = now

    def status_name(self) -> str:
        receiver = getattr(self.source, "receiver", "ok")
        if receiver in ("no_receiver", "gpsd_down"):
            return receiver
        if not getattr(self.source, "has_fix", False):
            return "no_fix"
        return self.detector.state

    def write_status(self) -> None:
        f = self._last_fix
        t = self.detector.trip
        status = {
            "updated": iso(datetime.now().astimezone()),
            "gps_time": iso(self.source.gps_time) if getattr(self.source, "gps_time", None) else None,
            "has_fix": bool(getattr(self.source, "has_fix", False)),
            "satellites": getattr(self.source, "satellites_used", None),
            "receiver": getattr(self.source, "receiver", None),
            "device": getattr(self.source, "device", None),
            "ttff": getattr(self.source, "ttff", None),
            "state": self.status_name(),
            "position": {"lat": f.lat, "lon": f.lon, "speed": f.speed, "ts": iso(f.ts)} if f else None,
            "current_trip": {
                "id": self.store.trip_id,
                "start_ts": iso(t.start_ts),
                "distance_m": round(t.distance_m, 1),
            } if t else None,
            "pid": os.getpid(),
        }
        path = Path(self.cfg.status_path)
        try:
            path.parent.mkdir(parents=True, exist_ok=True)
            tmp = path.with_suffix(".tmp")
            tmp.write_text(json.dumps(status))
            tmp.replace(path)
        except OSError as exc:
            log.debug("Kunde inte skriva status: %s", exc)

    def run(self) -> None:
        self.setup()
        try:
            for fix in self.source.fixes():
                if fix is not None:
                    self.handle_fix(fix)
                self.periodic()
                if self._stop:
                    break
        except PowerCutSimulated:
            # Test: inget flush, ingen korrekt avstängning.
            self.conn.close()
            return
        self.shutdown()

    def shutdown(self) -> None:
        self.periodic(force=True)
        self.store.end_session("clean")
        self.write_status()
        self.conn.close()
        log.info("Loggtjänsten avslutad")


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="Körjournal – GPS-loggning")
    ap.add_argument("--config")
    ap.add_argument("--replay", help="spela upp gpsd-JSON-fil i stället för gpsd")
    ap.add_argument("--realtime", action="store_true", help="spela upp i realtid")
    ap.add_argument("--speedup", type=float, default=1.0)
    ap.add_argument("-v", "--verbose", action="store_true")
    args = ap.parse_args(argv)
    logging.basicConfig(level=logging.DEBUG if args.verbose else logging.INFO,
                        format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    cfg = load_config(args.config)
    if args.replay:
        source = FileSource(args.replay, args.realtime, args.speedup)
    else:
        source = GpsdSource(cfg.gpsd_host, cfg.gpsd_port, cfg.gps_rate_hz, gps_rate_file(cfg),
                            str(Path(cfg.status_path).parent / "gps-assist.json"))
    svc = LoggerService(cfg, source)
    signal.signal(signal.SIGTERM, svc.stop)
    signal.signal(signal.SIGINT, svc.stop)
    try:
        svc.run()
    except KeyboardInterrupt:
        svc.shutdown()
    return 0


if __name__ == "__main__":
    sys.exit(main())
