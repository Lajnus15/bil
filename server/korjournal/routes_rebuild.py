"""Räknar om de förenklade rutterna för avslutade resor från rådata-punkterna.

Körs en gång automatiskt när toleransen ändrats (t.ex. 10 m → 3 m för mjukare kurvor), och kan köras
manuellt med ``korjournal-admin rebuild-routes``. Bara ``route_polyline`` ändras – sträcka, tider och
rådata är orörda.
"""

from __future__ import annotations

import json
import logging
import sqlite3

from .db import transaction
from .geo import simplify
from .phone_ingest import ID_BASE

log = logging.getLogger("korjournal.routes")
STATE_KEY = "route_simplify_m"


def rebuild_routes(conn: sqlite3.Connection, tolerance_m: float) -> int:
    trips = conn.execute("SELECT id, start_ts, end_ts, start_lat, start_lon, end_lat, end_lon FROM trips "
                         "WHERE status = 'closed' ORDER BY id").fetchall()
    n = 0
    for i in range(0, len(trips), 100):
        with transaction(conn):
            for t in trips[i:i + 100]:
                # Telefonens punkter har id ≥ ID_BASE; lägre id:n kommer från den tidigare bilenheten.
                cond = "id >= ?" if t["id"] >= ID_BASE else "id < ?"
                pts = conn.execute(f"SELECT lat, lon FROM gps_points WHERE ts >= ? AND ts <= ? AND {cond} ORDER BY ts",
                                   (t["start_ts"], t["end_ts"], ID_BASE)).fetchall()
                if len(pts) < 2:
                    continue
                route = json.dumps(simplify([(p[0], p[1]) for p in pts], tolerance_m))
                n += conn.execute("UPDATE trips SET route_polyline = ? WHERE id = ? AND route_polyline IS NOT ?",
                                  (route, t["id"], route)).rowcount
    return n


def rebuild_if_needed(conn: sqlite3.Connection, tolerance_m: float) -> int | None:
    row = conn.execute("SELECT v FROM settings WHERE k = ?", (STATE_KEY,)).fetchone()
    if row is not None and json.loads(row[0]) == tolerance_m:
        return None
    n = rebuild_routes(conn, tolerance_m)
    mark_rebuilt(conn, tolerance_m)
    log.info("Rutter omräknade med %.1f m tolerans: %d resor", tolerance_m, n)
    return n


def mark_rebuilt(conn: sqlite3.Connection, tolerance_m: float) -> None:
    with transaction(conn):
        conn.execute("INSERT OR REPLACE INTO settings (k, v) VALUES (?, ?)", (STATE_KEY, json.dumps(tolerance_m)))
