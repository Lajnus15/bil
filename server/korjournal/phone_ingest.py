"""Telefonen som loggare: servern tar emot telefonens GPS-punkter och detekterar resor.

Telefonen känner av beaconen i bilen och skickar punkter i sessioner (en session = en period då
beaconen syns). Punkterna matas genom ``TripDetector`` och ``Store``, som avgör resor, stopp,
bortfall, rutter och platsmatchning.

* Idempotent: varje punkt har ett löpnummer per session; redan mottagna löpnummer hoppas över.
* Telefonens rader får id från ``ID_BASE`` och uppåt (lägre id:n kommer från den tidigare bilenheten).
* Detektorn hålls i minnet per telefon. Efter en omstart av servern återställs den från databasen
  (öppen resa, senaste position).
"""

from __future__ import annotations

import logging
import sqlite3
import threading
from datetime import datetime, timezone

from .config import Config
from .db import iso, log_event, parse_ts, transaction, utcnow
from .trips.store import Store
from .trips.detector import Fix, TripDetector, TripEnded, TripStats

log = logging.getLogger("korjournal.phone")

ID_BASE = 1_000_000_000
MIN_INTERVAL_S = 0.2           # högst 5 punkter per sekund sparas
MAX_POINTS_PER_REQUEST = 50_000
# En resa som är öppen när telefonens session har avslutats stängs när den varit stilla så här länge
# utan att någon ny session börjat (t.ex. om telefonen stängdes av mitt i ett stopp).
CLOSE_AFTER_SESSION_S = 600

_lock = threading.RLock()
_loggers: dict[str, "PhoneLogger"] = {}


class PhoneStore(Store):
    """Store för en telefon: egna id:n, och bara telefonens egna punkter och resor."""

    def __init__(self, conn: sqlite3.Connection, cfg: Config, device_id: str):
        super().__init__(conn, cfg)
        self.device_id = device_id
        self.id_base = ID_BASE

    def route_points(self, start_ts: str, end_ts: str) -> list:
        return self.conn.execute(
            """SELECT p.lat, p.lon FROM gps_points p
               JOIN phone_sessions s ON s.boot_session_id = p.session_id AND s.device_id = ?
               WHERE p.ts >= ? AND p.ts <= ? ORDER BY p.ts""",
            (self.device_id, start_ts, end_ts)).fetchall()

    def _open_trip(self, s) -> None:
        super()._open_trip(s)
        self.conn.execute("UPDATE phone_devices SET open_trip_id = ? WHERE device_id = ?", (self.trip_id, self.device_id))

    def _close_trip(self, ev: TripEnded) -> None:
        super()._close_trip(ev)
        self.conn.execute("UPDATE phone_devices SET open_trip_id = NULL WHERE device_id = ?", (self.device_id,))


class PhoneLogger:
    def __init__(self, conn: sqlite3.Connection, cfg: Config, device_id: str):
        self.cfg = cfg
        self.device_id = device_id
        self.store = PhoneStore(conn, cfg, device_id)
        self.detector = TripDetector(cfg.trip)
        self.session_key: str | None = None
        self._last_kept: datetime | None = None
        # Senast loggade besked per session (för felsökningen): skickas med varje uppladdning.
        self._left_seen: dict[str, datetime | None] = {}
        self._drive_end_seen: dict[str, datetime] = {}
        self._restore(conn)

    def _restore(self, conn: sqlite3.Connection) -> None:
        dev = conn.execute("SELECT * FROM phone_devices WHERE device_id = ?", (self.device_id,)).fetchone()
        if dev is None:
            return
        if dev["last_point_ts"]:
            self.store._last_written_ts = parse_ts(dev["last_point_ts"])
            self._last_kept = self.store._last_written_ts
        if dev["open_trip_id"] is not None:
            row = conn.execute("SELECT status FROM trips WHERE id = ?", (dev["open_trip_id"],)).fetchone()
            if row is not None and row["status"] == "open":
                stats = self._load_trip(conn, dev["open_trip_id"])
                self.store.trip_id = dev["open_trip_id"]
                self.detector.restore_open_trip(stats)
                return
        if dev["last_lat"] is not None and dev["last_point_ts"]:
            self.detector.restore_anchor(dev["last_lat"], dev["last_lon"], parse_ts(dev["last_point_ts"]))

    @staticmethod
    def _load_trip(conn, trip_id):
        row = conn.execute("SELECT * FROM trips WHERE id = ?", (trip_id,)).fetchone()
        last_ts = row["last_ts"] or row["start_ts"]
        return TripStats(
            start_ts=parse_ts(row["start_ts"]), start_lat=row["start_lat"], start_lon=row["start_lon"],
            last_ts=parse_ts(last_ts),
            last_lat=row["last_lat"] if row["last_lat"] is not None else row["start_lat"],
            last_lon=row["last_lon"] if row["last_lon"] is not None else row["start_lon"],
            distance_m=row["distance_m"], gap_distance_m=row["gap_distance_m"], moving_s=row["moving_s"],
            max_speed=row["max_speed"])

    # ------------------------------------------------------------------ sessioner
    def _session(self, conn: sqlite3.Connection, key: str, start: datetime | None) -> sqlite3.Row:
        row = conn.execute("SELECT * FROM phone_sessions WHERE device_id = ? AND session_key = ?",
                           (self.device_id, key)).fetchone()
        if row is not None:
            if self.session_key != key:
                self.session_key = key
                self.store.session_id = row["boot_session_id"]
            return row
        with transaction(conn):
            sid = self.store._next_id("boot_sessions")
            conn.execute("INSERT INTO boot_sessions (id, boot_ts, last_status) VALUES (?, ?, 'starting')",
                         (sid, iso(start) if start else None))
            conn.execute("INSERT INTO phone_sessions (device_id, session_key, boot_session_id) VALUES (?, ?, ?)",
                         (self.device_id, key, sid))
            # Telefonen har en session åt gången: äldre som aldrig fick sitt slut (appen startades om) är slut.
            conn.execute("UPDATE phone_sessions SET ended = 1 WHERE device_id = ? AND session_key != ? AND ended = 0",
                         (self.device_id, key))
            _log(conn, "phone_session", f"telefon {self._label(conn)}: session {sid}")
        self.session_key = key
        self.store.session_id = sid
        if start is not None:
            # Bilen har stått på sista kända position sedan sessionen började.
            self.detector.session_start = start
            if self.detector.trip is None and self.detector.anchor is not None:
                self.detector.anchor.ts = max(self.detector.anchor.ts, start)
        return conn.execute("SELECT * FROM phone_sessions WHERE device_id = ? AND session_key = ?",
                            (self.device_id, key)).fetchone()

    def _label(self, conn) -> str:
        r = conn.execute("SELECT label FROM phone_devices WHERE device_id = ?", (self.device_id,)).fetchone()
        return (r and r["label"]) or self.device_id[:8]

    # ------------------------------------------------------------------ punkter
    def _handle_fix(self, fix: Fix) -> None:
        events = self.detector.process(fix)
        consumed = False
        for ev in events:
            self.store.handle(ev)
            if not isinstance(ev, TripEnded):
                consumed = True
        if not consumed and self.detector.trip is None:
            self.store.record_idle(fix)

    def ingest_session(self, conn: sqlite3.Connection, s: dict) -> int:
        self.store.conn = conn
        start = _ts(s.get("start")) if s.get("start") is not None else None
        row = self._session(conn, str(s["key"]), start)
        last_seq = row["last_seq"]
        # När telefonen slutade höra beaconen i bilen (föraren gick därifrån). Skickas med varje uppladdning
        # så länge den gäller; saknas den hör telefonen bilen igen.
        left = s.get("left_car")
        self.detector.car_left = _ts(left) if left is not None else None
        key = str(s["key"])
        if self._left_seen.get(key, None) != self.detector.car_left and (key in self._left_seen or left is not None):
            msg = (f"lämnade bilen {iso(self.detector.car_left)}" if self.detector.car_left else "hör bilen igen")
            with transaction(conn):
                _log(conn, "car_left", f"telefon {self._label(conn)}: {msg} (session {row['boot_session_id']})")
        self._left_seen[key] = self.detector.car_left
        pts = sorted((p for p in s.get("points", []) if int(p[0]) > last_seq), key=lambda p: int(p[0]))
        first_fix = last_fix = None
        for p in pts:
            last_seq = int(p[0])
            fix = _fix(p)
            if fix is None:
                continue
            if self._last_kept is not None and (fix.ts - self._last_kept).total_seconds() < MIN_INTERVAL_S:
                continue
            self._last_kept = fix.ts
            self._handle_fix(fix)
            first_fix = first_fix or fix
            last_fix = fix
        ended = bool(s.get("end"))
        self.store.flush()
        if s.get("drive_end") is not None:
            self._drive_end(conn, key, _ts(s["drive_end"]))
        with transaction(conn):
            conn.execute("UPDATE phone_sessions SET last_seq = ?, ended = MAX(ended, ?) WHERE device_id = ? AND session_key = ?",
                         (last_seq, int(ended), self.device_id, row["session_key"]))
            if last_fix is not None:
                conn.execute("UPDATE boot_sessions SET first_fix_ts = COALESCE(first_fix_ts, ?), last_heartbeat_ts = ?, "
                             "last_lat = ?, last_lon = ?, last_status = ? WHERE id = ?",
                             (iso(first_fix.ts), iso(last_fix.ts), last_fix.lat, last_fix.lon,
                              self.detector.state, self.store.session_id))
                conn.execute("UPDATE phone_devices SET last_point_ts = ?, last_lat = ?, last_lon = ? WHERE device_id = ?",
                             (iso(last_fix.ts), last_fix.lat, last_fix.lon, self.device_id))
            if ended:
                conn.execute("UPDATE boot_sessions SET shutdown_kind = 'clean' WHERE id = ?", (self.store.session_id,))
            conn.execute("UPDATE phone_devices SET state = ? WHERE device_id = ?", (self.detector.state, self.device_id))
        return last_seq

    def _drive_end(self, conn: sqlite3.Connection, key: str, at: datetime) -> None:
        """Telefonen säger att körningen tog slut (ingen bilfart på en stund, eller telefonen har lämnat
        bilen). Avsluta resan direkt i stället för att vänta på att sessionen tar slut. Skickas med varje
        uppladdning så länge sessionen pågår, så det måste tåla upprepning: en resa som började efter
        tidpunkten, eller som fått punkter i fart efteråt, rörs inte."""
        t = self.detector.trip
        first = self._drive_end_seen.get(key) != at
        self._drive_end_seen[key] = at

        def note(what: str) -> None:
            if first:
                with transaction(conn):
                    _log(conn, "drive_end", f"telefon {self._label(conn)}: körningen slut {iso(at)} – {what}")
        if t is None:
            note("ingen öppen resa")
            return
        if t.start_ts > at or (t.last_ts - at).total_seconds() > 60:
            note("resan har punkter senare, ignoreras")
            return
        note("avslutar resan")
        ev = self.detector.force_end("phone_stop")
        if ev is None:
            return
        self.store.handle(ev)
        self.store.flush()
        self.detector.anchor = None
        self.detector.restore_anchor(ev.end_lat, ev.end_lon, ev.end_ts)

    def close_stale(self, conn: sqlite3.Connection, now: datetime) -> bool:
        """Stänger en öppen resa när telefonen slutat logga: sessionen är avslutad (eller inget har kommit
        på ett dygn) och telefonen har inte hörts av på en stund. Medan telefonen laddar upp avgör
        detektorn själv, så att en uppladdning i flera anrop aldrig delar en resa."""
        self.store.conn = conn
        if self.detector.trip is None:
            return False
        dev = conn.execute("SELECT last_seen_at FROM phone_devices WHERE device_id = ?", (self.device_id,)).fetchone()
        quiet = (now - parse_ts(dev["last_seen_at"])).total_seconds() if dev and dev["last_seen_at"] else 1e9
        open_sessions = conn.execute("SELECT COUNT(*) FROM phone_sessions WHERE device_id = ? AND ended = 0",
                                     (self.device_id,)).fetchone()[0]
        last = self.detector.last_fix.ts if self.detector.last_fix else self.detector.trip.last_ts
        # Telefonen har hört av sig långt efter resans sista punkt utan att ha något nyare att skicka
        # (t.ex. en session som blev kvar öppen när appen uppdaterades mitt i): då är resan slut.
        talked_after = (parse_ts(dev["last_seen_at"]) - last).total_seconds() if dev and dev["last_seen_at"] else 0
        long_silent = talked_after >= self.cfg.trip.max_gap_continue_s + self.cfg.trip.stop_timeout_s
        if quiet < CLOSE_AFTER_SESSION_S or (open_sessions and quiet < 24 * 3600 and not long_silent):
            return False
        if (now - last).total_seconds() < self.cfg.trip.stop_timeout_s + CLOSE_AFTER_SESSION_S:
            return False
        ev = self.detector.force_end("session_end")
        if ev is None:
            return False
        self.store.handle(ev)
        self.detector.anchor = None
        self.detector.restore_anchor(ev.end_lat, ev.end_lon, ev.end_ts)
        with transaction(conn):
            conn.execute("UPDATE phone_devices SET state = ? WHERE device_id = ?", (self.detector.state, self.device_id))
        return True


def _log(conn, kind: str, message: str) -> None:
    # Serverns egna händelser hamnar ovanför ID_BASE så att de aldrig krockar med äldre rader.
    m = conn.execute("SELECT MAX(id) FROM system_events").fetchone()[0] or 0
    if m < ID_BASE:
        conn.execute("INSERT INTO system_events (id, kind, message) VALUES (?, ?, ?)", (ID_BASE, kind, message))
    else:
        log_event(conn, kind, message)


def _ts(v) -> datetime:
    if isinstance(v, (int, float)):
        return datetime.fromtimestamp(v / 1000, tz=timezone.utc)
    return parse_ts(str(v))


def _fix(p) -> Fix | None:
    """[seq, ts_ms, lat, lon, speed m/s, heading, alt, noggrannhet m]."""
    try:
        acc = p[7] if len(p) > 7 else None
        f = Fix(_ts(p[1]), float(p[2]), float(p[3]),
                speed=None if len(p) <= 4 or p[4] is None else float(p[4]),
                heading=None if len(p) <= 5 or p[5] is None else float(p[5]),
                alt=None if len(p) <= 6 or p[6] is None else float(p[6]),
                # Telefonen anger noggrannhet i meter; ungefär 5 m per HDOP-enhet.
                hdop=None if acc is None else round(float(acc) / 5.0, 2),
                mode=3)
    except (TypeError, ValueError, IndexError, OverflowError):
        return None
    return f


def _logger(conn: sqlite3.Connection, cfg: Config, device_id: str) -> PhoneLogger:
    lg = _loggers.get(device_id)
    if lg is None or lg.cfg is not cfg:
        lg = PhoneLogger(conn, cfg, device_id)
        _loggers[device_id] = lg
    return lg


def ingest(conn: sqlite3.Connection, cfg: Config, body: dict) -> dict:
    device_id = str(body.get("device_id") or "").strip()
    if not device_id or len(device_id) > 64:
        raise ValueError("device_id saknas")
    sessions = body.get("sessions") or []
    if sum(len(s.get("points", [])) for s in sessions) > MAX_POINTS_PER_REQUEST:
        raise ValueError("för många punkter i ett anrop")
    with _lock:
        now = iso(utcnow())
        with transaction(conn):
            conn.execute("INSERT INTO phone_devices (device_id, label, last_seen_at) VALUES (?, ?, ?) "
                         "ON CONFLICT(device_id) DO UPDATE SET last_seen_at = excluded.last_seen_at, "
                         "label = COALESCE(excluded.label, phone_devices.label)",
                         (device_id, (body.get("label") or None), now))
        lg = _logger(conn, cfg, device_id)
        acks = {}
        for s in sessions:
            acks[str(s["key"])] = lg.ingest_session(conn, s)
        return {"acks": acks, "state": lg.detector.state, "trip_id": lg.store.trip_id}


def close_stale_all(conn: sqlite3.Connection, cfg: Config, now: datetime | None = None) -> int:
    """Körs regelbundet av servern."""
    now = now or utcnow()
    n = 0
    with _lock:
        n += close_orphaned(conn, cfg, now)
        for (device_id,) in conn.execute("SELECT device_id FROM phone_devices WHERE open_trip_id IS NOT NULL").fetchall():
            if _logger(conn, cfg, device_id).close_stale(conn, now):
                n += 1
    return n


def close_orphaned(conn: sqlite3.Connection, cfg: Config, now: datetime) -> int:
    """Stänger öppna resor som ingen telefon loggar, t.ex. den sista resan från den tidigare bilenheten.
    Resan slutar vid sin senaste position, när inget har hänt på en stund."""
    from .trips.detector import TripEnded, TripStats
    from .trips.store import Store
    rows = conn.execute(
        """SELECT * FROM trips WHERE status = 'open'
           AND id NOT IN (SELECT open_trip_id FROM phone_devices WHERE open_trip_id IS NOT NULL)""").fetchall()
    n = 0
    for row in rows:
        last = parse_ts(row["last_ts"] or row["start_ts"])
        if (now - last).total_seconds() < cfg.trip.stop_timeout_s + CLOSE_AFTER_SESSION_S:
            continue
        stats = TripStats(
            start_ts=parse_ts(row["start_ts"]), start_lat=row["start_lat"], start_lon=row["start_lon"],
            last_ts=last,
            last_lat=row["last_lat"] if row["last_lat"] is not None else row["start_lat"],
            last_lon=row["last_lon"] if row["last_lon"] is not None else row["start_lon"],
            distance_m=row["distance_m"] or 0.0, gap_distance_m=row["gap_distance_m"] or 0.0,
            moving_s=row["moving_s"] or 0.0, max_speed=row["max_speed"] or 0.0)
        store = Store(conn, cfg)
        store.trip_id = row["id"]
        store._close_trip(TripEnded(stats, last, stats.last_lat, stats.last_lon, "orphaned"))
        log.info("Stängde övergiven resa %s (senaste position %s)", row["id"], row["last_ts"])
        n += 1
    return n


def status(conn: sqlite3.Connection) -> list[dict]:
    rows = conn.execute(
        """SELECT d.*, t.start_ts AS trip_start, t.distance_m AS trip_distance_m
           FROM phone_devices d LEFT JOIN trips t ON t.id = d.open_trip_id ORDER BY d.last_seen_at DESC""").fetchall()
    return [{"device_id": r["device_id"], "label": r["label"], "state": r["state"], "last_seen_at": r["last_seen_at"],
             "last_point_ts": r["last_point_ts"],
             "position": {"lat": r["last_lat"], "lon": r["last_lon"]} if r["last_lat"] is not None else None,
             "current_trip": {"id": r["open_trip_id"], "start_ts": r["trip_start"],
                              "distance_m": r["trip_distance_m"]} if r["open_trip_id"] else None}
            for r in rows]


def recent_trips(conn: sqlite3.Connection, device_id: str, after_id: int | None, tz: str = "Europe/Stockholm") -> dict:
    """Resor från telefonen som avslutats efter ``after_id``, med förslag – för notisen efter en resa.

    Utan ``after_id`` (första gången) skickas inga resor, bara högsta id:t, så att telefonen inte
    visar notiser för gamla resor."""
    from .journal import Journal
    dev = conn.execute("SELECT open_trip_id FROM phone_devices WHERE device_id = ?", (device_id,)).fetchone()
    max_id = conn.execute("SELECT COALESCE(MAX(id), 0) FROM trips WHERE status = 'closed'").fetchone()[0]
    out = {"max_id": max_id, "open_trip_id": dev["open_trip_id"] if dev else None, "trips": []}
    if after_id is None:
        return out
    rows = conn.execute(
        """SELECT t.id FROM trips t
           WHERE t.status = 'closed' AND t.id > ? AND t.closed_at >= strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-2 days')
             AND NOT EXISTS (SELECT 1 FROM trip_merges m WHERE m.trip_id = t.id AND m.removed_at IS NULL)
             AND EXISTS (SELECT 1 FROM gps_points p JOIN phone_sessions s ON s.boot_session_id = p.session_id
                         AND s.device_id = ? WHERE p.ts >= t.start_ts AND p.ts <= t.end_ts)
           ORDER BY t.id LIMIT 10""", (int(after_id), device_id)).fetchall()
    j = Journal(conn, tz)
    for (tid,) in rows:
        t = j.get_trip(tid, include_route=False)
        out["trips"].append({k: t.get(k) for k in (
            "id", "start_ts", "end_ts", "distance_km", "duration_s", "start_place", "end_place",
            "start_address", "end_address", "classification", "purpose", "customer", "visit_address",
            "revision", "suggestion")})
    return out


def reset_cache() -> None:
    """Tester: glöm detektorerna i minnet (som en omstart av servern)."""
    with _lock:
        _loggers.clear()

