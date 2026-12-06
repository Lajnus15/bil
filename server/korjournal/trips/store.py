"""Lagring av resedetekteringens händelser.

Punkterna skrivs till databasen i en transaktion per mottagen sändning.
Start och slut av resa skrivs omedelbart. Med WAL + synchronous=FULL är varje
commit beständig.
"""

from __future__ import annotations

import json
import sqlite3
from datetime import datetime

from ..config import Config
from ..db import iso, log_event, parse_ts, transaction
from ..geo import match_place, simplify
from .detector import Fix, PointAdded, TripEnded, TripStarted, TripStats


class Store:
    def __init__(self, conn: sqlite3.Connection, cfg: Config):
        self.conn = conn
        self.cfg = cfg
        self.session_id: int | None = None
        self.trip_id: int | None = None
        self._points: list[Fix] = []
        self._dirty_stats: TripStats | None = None
        self._last_idle_record: datetime | None = None
        self._last_written_ts: datetime | None = None
        # Telefonernas rader får id från ``id_base`` och uppåt (lägre id:n finns kvar från den tidigare
        # bilenheten och får inte återanvändas).
        self.id_base = 0

    def _next_id(self, table: str) -> int | None:
        if not self.id_base:
            return None
        m = self.conn.execute(f"SELECT MAX(id) FROM {table}").fetchone()[0] or 0
        return max(self.id_base, m + 1)

    # ------------------------------------------------------------------ sessioner
    def start_session(self) -> int:
        with transaction(self.conn):
            n = self.conn.execute(
                "UPDATE boot_sessions SET shutdown_kind = 'power_loss' WHERE shutdown_kind IS NULL"
            ).rowcount
            cur = self.conn.execute("INSERT INTO boot_sessions (last_status) VALUES ('starting')")
            self.session_id = cur.lastrowid
            if n:
                log_event(self.conn, "power_loss", f"{n} tidigare session(er) avslutades utan kontrollerad avstängning")
            log_event(self.conn, "boot", f"session {self.session_id}")
        return self.session_id

    def set_first_fix(self, fix_ts: datetime, boot_ts: datetime) -> None:
        self.conn.execute(
            "UPDATE boot_sessions SET first_fix_ts = ?, boot_ts = ? WHERE id = ? AND first_fix_ts IS NULL",
            (iso(fix_ts), iso(boot_ts), self.session_id),
        )

    def end_session(self, kind: str = "clean") -> None:
        self.flush()
        self.conn.execute("UPDATE boot_sessions SET shutdown_kind = ? WHERE id = ?", (kind, self.session_id))
        log_event(self.conn, "shutdown", kind)

    def heartbeat(self, status: str, fix: Fix | None) -> None:
        if fix is not None:
            self.conn.execute(
                "UPDATE boot_sessions SET last_heartbeat_ts = ?, last_lat = ?, last_lon = ?, last_status = ? WHERE id = ?",
                (iso(fix.ts), fix.lat, fix.lon, status, self.session_id),
            )
        else:
            self.conn.execute("UPDATE boot_sessions SET last_status = ? WHERE id = ?", (status, self.session_id))

    # ------------------------------------------------------------------ återställning
    def load_open_trip(self) -> TripStats | None:
        row = self.conn.execute("SELECT * FROM trips WHERE status = 'open' ORDER BY id DESC LIMIT 1").fetchone()
        if row is None:
            return None
        self.trip_id = row["id"]
        last_ts = row["last_ts"] or row["start_ts"]
        return TripStats(
            start_ts=parse_ts(row["start_ts"]),
            start_lat=row["start_lat"],
            start_lon=row["start_lon"],
            last_ts=parse_ts(last_ts),
            last_lat=row["last_lat"] if row["last_lat"] is not None else row["start_lat"],
            last_lon=row["last_lon"] if row["last_lon"] is not None else row["start_lon"],
            distance_m=row["distance_m"],
            gap_distance_m=row["gap_distance_m"],
            moving_s=row["moving_s"],
            max_speed=row["max_speed"],
        )

    def last_known_position(self) -> tuple[float, float] | None:
        row = self.conn.execute(
            "SELECT lat, lon FROM gps_points ORDER BY ts DESC LIMIT 1"
        ).fetchone()
        if row:
            return row["lat"], row["lon"]
        row = self.conn.execute(
            "SELECT last_lat, last_lon FROM boot_sessions WHERE last_lat IS NOT NULL ORDER BY id DESC LIMIT 1"
        ).fetchone()
        return (row[0], row[1]) if row else None

    # ------------------------------------------------------------------ händelser
    def record_idle(self, fix: Fix) -> None:
        """Positionshistorik även när ingen resa pågår (glesare)."""
        if self._last_idle_record is None or (
            (fix.ts - self._last_idle_record).total_seconds() >= self.cfg.trip.idle_record_interval_s
        ):
            self._points.append(fix)
            self._last_idle_record = fix.ts

    def handle(self, event) -> None:
        if isinstance(event, TripStarted):
            self._points.extend(event.points)
            self._open_trip(event.stats)
        elif isinstance(event, PointAdded):
            self._points.append(event.fix)
            self._dirty_stats = event.stats
        elif isinstance(event, TripEnded):
            self._dirty_stats = event.stats
            self.flush()
            self._close_trip(event)

    def _open_trip(self, s: TripStats) -> None:
        with transaction(self.conn):
            self._write_points()
            cur = self.conn.execute(
                """INSERT INTO trips (id, status, start_ts, start_lat, start_lon, last_ts, last_lat, last_lon,
                       distance_m, gap_distance_m, moving_s, max_speed)
                   VALUES (?, 'open', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                (self._next_id("trips"), iso(s.start_ts), s.start_lat, s.start_lon, iso(s.last_ts), s.last_lat,
                 s.last_lon, s.distance_m, s.gap_distance_m, s.moving_s, s.max_speed),
            )
            self.trip_id = cur.lastrowid
            log_event(self.conn, "trip_start", f"resa {self.trip_id}")

    def _write_points(self) -> None:
        if not self._points:
            return
        # Punkter kan förekomma både som glesa vilologgningar och i startbufferten;
        # skriv varje tidpunkt bara en gång och alltid i tidsordning.
        pts = []
        for p in sorted(self._points, key=lambda q: q.ts):
            if self._last_written_ts is not None and p.ts <= self._last_written_ts:
                continue
            pts.append(p)
            self._last_written_ts = p.ts
        self._points = pts
        if not pts:
            return
        first = self._next_id("gps_points")
        self.conn.executemany(
            """INSERT INTO gps_points (id, session_id, ts, lat, lon, speed, heading, alt, hdop, fix_mode, after_gap, synthetic)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
            [
                (first + i if first is not None else None, self.session_id, iso(p.ts), p.lat, p.lon, p.speed,
                 p.heading, p.alt, p.hdop, p.mode, int(p.after_gap), int(p.synthetic))
                for i, p in enumerate(self._points)
            ],
        )
        self._points = []

    def _update_stats(self, s: TripStats) -> None:
        self.conn.execute(
            """UPDATE trips SET last_ts = ?, last_lat = ?, last_lon = ?, distance_m = ?, gap_distance_m = ?,
                   moving_s = ?, max_speed = ?, duration_s = ? WHERE id = ? AND status = 'open'""",
            (iso(s.last_ts), s.last_lat, s.last_lon, s.distance_m, s.gap_distance_m, s.moving_s, s.max_speed,
             (s.last_ts - s.start_ts).total_seconds(), self.trip_id),
        )

    def flush(self) -> None:
        if not self._points and self._dirty_stats is None:
            return
        with transaction(self.conn):
            self._write_points()
            if self._dirty_stats is not None and self.trip_id is not None:
                self._update_stats(self._dirty_stats)
            self._dirty_stats = None

    def route_points(self, start_ts: str, end_ts: str) -> list:
        return self.conn.execute(
            "SELECT lat, lon FROM gps_points WHERE ts >= ? AND ts <= ? ORDER BY ts", (start_ts, end_ts)).fetchall()

    def _close_trip(self, ev: TripEnded) -> None:
        trip_id = self.trip_id
        if trip_id is None:
            return
        s = ev.stats
        row = self.conn.execute("SELECT start_ts FROM trips WHERE id = ?", (trip_id,)).fetchone()
        pts = self.route_points(row["start_ts"], iso(ev.end_ts))
        route = simplify([(p["lat"], p["lon"]) for p in pts] or [(s.start_lat, s.start_lon), (ev.end_lat, ev.end_lon)],
                         self.cfg.trip.route_simplify_m)
        places = self.conn.execute("SELECT * FROM places WHERE active = 1").fetchall()
        sp = match_place(s.start_lat, s.start_lon, places)
        ep = match_place(ev.end_lat, ev.end_lon, places)
        driver = self.conn.execute("SELECT default_driver FROM vehicle WHERE id = 1").fetchone()[0]

        with transaction(self.conn):
            self.conn.execute(
                """UPDATE trips SET status = 'closed', end_ts = ?, end_lat = ?, end_lon = ?,
                       last_ts = ?, last_lat = ?, last_lon = ?, distance_m = ?, gap_distance_m = ?,
                       moving_s = ?, max_speed = ?, duration_s = ?, start_place_id = ?, end_place_id = ?,
                       route_polyline = ?, walk_m = ?, closed_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
                   WHERE id = ?""",
                (iso(ev.end_ts), ev.end_lat, ev.end_lon, iso(s.last_ts), s.last_lat, s.last_lon,
                 s.distance_m, s.gap_distance_m, s.moving_s, s.max_speed,
                 max(0.0, (ev.end_ts - s.start_ts).total_seconds()),
                 sp["id"] if sp else None, ep["id"] if ep else None, json.dumps(route), round(ev.walk_m) if ev.walk_m else None, trip_id),
            )
            # Förifyll från sparad plats (t.ex. kund) – användaren klassificerar själv.
            customer = ep.get("default_customer") if ep else None
            self.conn.execute(
                "INSERT OR IGNORE INTO trip_details (trip_id, classification, driver) VALUES (?, 'unclassified', ?)",
                (trip_id, driver),
            )
            for which, place in (("start", sp), ("end", ep)):
                if place and place.get("address"):
                    self.conn.execute(
                        "INSERT OR REPLACE INTO trip_geocode (trip_id, which, address, source) VALUES (?, ?, ?, 'place')",
                        (trip_id, which, f"{place['name']}, {place['address']}"),
                    )
            left = f", lämnade bilen {iso(ev.car_left)}" if ev.car_left else ", inget besked om att föraren lämnat bilen"
            log_event(self.conn, "trip_end", f"resa {trip_id} ({ev.reason}, {s.distance_m / 1000:.1f} km{left})"
                      + (f", slutplats {ep['name']}" if ep else "") + (f", kund {customer}" if customer else ""))
        self.trip_id = None
