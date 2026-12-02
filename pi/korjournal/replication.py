"""Replikering mellan bilenheten och servern (Proxmox), där servern är huvudlager.

* **Rådata** (boot_sessions, gps_points, trips, system_events) skapas bara på bilenheten och laddas
  upp i batchar. Servern sparar med bilenhetens id:n och är idempotent: samma batch kan skickas om.
* **Manuella uppgifter** (trip_details, trip_geocode, places, odometer_readings, vehicle,
  trip_merges) ägs av servern. Bilenheten hämtar dem och skriver över sin kopia (efter att först ha
  vidarebefordrat sina egna väntande ändringar, så inget skrivs över innan servern fått det).
* **Första gången** (tom server) laddas även bilenhetens manuella uppgifter och ändringslogg upp.

Ren databaslogik utan nätverk – se ``uplink.py`` för klienten och ``api/uplink_routes.py`` för servern.
"""

from __future__ import annotations

import json
import sqlite3
from datetime import datetime, timezone

from .db import iso, transaction
from .geo import match_place

POINT_BATCH = 5000
EVENT_BATCH = 2000

SESSION_COLS = ("id", "boot_ts", "first_fix_ts", "last_heartbeat_ts", "last_lat", "last_lon", "last_status",
                "shutdown_kind")
POINT_COLS = ("id", "session_id", "ts", "lat", "lon", "speed", "heading", "alt", "hdop", "fix_mode", "after_gap",
              "synthetic")
TRIP_COLS = ("id", "status", "start_ts", "end_ts", "start_lat", "start_lon", "end_lat", "end_lon", "last_ts",
             "last_lat", "last_lon", "distance_m", "gap_distance_m", "duration_s", "moving_s", "max_speed",
             "route_polyline", "created_at", "closed_at")
EVENT_COLS = ("id", "ts", "kind", "message")
DETAIL_COLS = ("trip_id", "classification", "purpose", "customer", "visit_address", "contact", "notes", "driver",
               "start_address", "end_address", "odometer_start", "odometer_end", "distance_km_override", "revision",
               "updated_at")
GEOCODE_COLS = ("trip_id", "which", "address", "source", "created_at")
PLACE_COLS = ("id", "name", "kind", "address", "lat", "lon", "radius_m", "default_customer", "default_purpose",
              "default_contact", "active", "created_at")
ODO_COLS = ("id", "year", "kind", "value_km", "reading_date", "note", "revision", "created_at")
VEHICLE_COLS = ("registration", "description", "default_driver", "company", "revision")
MERGE_COLS = ("id", "trip_id", "merged_into", "created_at", "removed_at", "op_id", "client_id")
AUDIT_COLS = ("id", "ts", "entity", "entity_id", "field", "old_value", "new_value", "revision", "reason",
              "client_id", "op_id")


def _rows(conn, sql, args=(), cols=None) -> list[list]:
    cur = conn.execute(sql, args)
    names = [d[0] for d in cur.description]
    idx = [names.index(c) for c in cols] if cols else range(len(names))
    return [[r[i] for i in idx] for r in cur.fetchall()]


def _now() -> str:
    return iso(datetime.now(timezone.utc))


# ---------------------------------------------------------------------- bilenheten: uppladdning
def state_get(conn, k: str, default=None):
    r = conn.execute("SELECT v FROM uplink_state WHERE k = ?", (k,)).fetchone()
    return json.loads(r[0]) if r else default


def state_set(conn, k: str, v) -> None:
    conn.execute("INSERT OR REPLACE INTO uplink_state (k, v) VALUES (?, ?)", (k, json.dumps(v)))


def export_raw(conn: sqlite3.Connection) -> dict:
    """Nästa batch rådata att ladda upp, med markörerna den motsvarar (sparas först när servern bekräftat)."""
    pc = state_get(conn, "points", 0)
    ec = state_get(conn, "events", 0)
    sc = state_get(conn, "sessions", 0)
    tc = state_get(conn, "trips", 0)
    open_sent = set(state_get(conn, "open_trips", []))
    points = _rows(conn, "SELECT * FROM gps_points WHERE id > ? ORDER BY id LIMIT ?", (pc, POINT_BATCH), POINT_COLS)
    # Sessioner som punkterna hör till + senaste sessionerna (hjärtslag uppdateras löpande).
    need = {p[1] for p in points}
    sessions = _rows(conn, f"SELECT * FROM boot_sessions WHERE id >= ? OR id IN ({','.join('?' * len(need)) or 'NULL'}) "
                           "ORDER BY id", (max(0, sc), *need), SESSION_COLS)
    trips = _rows(conn, f"SELECT * FROM trips WHERE id > ? OR status = 'open' OR id IN ({','.join('?' * len(open_sent)) or 'NULL'}) "
                        "ORDER BY id LIMIT 500", (tc, *open_sent), TRIP_COLS)
    events = _rows(conn, "SELECT * FROM system_events WHERE id > ? ORDER BY id LIMIT ?", (ec, EVENT_BATCH), EVENT_COLS)
    cursors = {
        "points": points[-1][0] if points else pc,
        "events": events[-1][0] if events else ec,
        "sessions": max([s[0] for s in sessions], default=sc),
        "trips": max([t[0] for t in trips], default=tc),
        "open_trips": [t[0] for t in trips if t[1] == "open"],
    }
    return {"sessions": sessions, "points": points, "trips": trips, "events": events, "cursors": cursors,
            "more": len(points) == POINT_BATCH or len(events) == EVENT_BATCH or len(trips) == 500}


def commit_cursors(conn: sqlite3.Connection, cursors: dict) -> None:
    with transaction(conn):
        for k, v in cursors.items():
            state_set(conn, k, v)


def export_manual_full(conn: sqlite3.Connection) -> dict:
    """Bilenhetens alla manuella uppgifter och ändringslogg – för första uppladdningen till en tom server."""
    return {
        "details": _rows(conn, "SELECT * FROM trip_details", cols=DETAIL_COLS),
        "geocode": _rows(conn, "SELECT * FROM trip_geocode", cols=GEOCODE_COLS),
        "places": _rows(conn, "SELECT * FROM places", cols=PLACE_COLS),
        "odometer": _rows(conn, "SELECT * FROM odometer_readings", cols=ODO_COLS),
        "vehicle": _rows(conn, "SELECT * FROM vehicle WHERE id = 1", cols=VEHICLE_COLS),
        "merges": _rows(conn, "SELECT * FROM trip_merges", cols=MERGE_COLS),
        "audit": _rows(conn, "SELECT * FROM audit_log ORDER BY id", cols=AUDIT_COLS),
    }


# ---------------------------------------------------------------------- servern: mottagning
def _match_places(conn: sqlite3.Connection, row: dict):
    places = conn.execute("SELECT * FROM places WHERE active = 1").fetchall()
    sp = match_place(row["start_lat"], row["start_lon"], places)
    ep = match_place(row["end_lat"], row["end_lon"], places) if row.get("end_lat") is not None else None
    return sp, ep


def _details_on_server(conn: sqlite3.Connection, trip_id: int, sp, ep) -> None:
    """Standardförare och adress från sparad plats – som bilenheten gör när en resa avslutas."""
    driver = conn.execute("SELECT default_driver FROM vehicle WHERE id = 1").fetchone()[0]
    conn.execute("INSERT OR IGNORE INTO trip_details (trip_id, classification, driver) VALUES (?, 'unclassified', ?)",
                 (trip_id, driver))
    for which, place in (("start", sp), ("end", ep)):
        if place and place.get("address"):
            conn.execute("INSERT OR IGNORE INTO trip_geocode (trip_id, which, address, source) VALUES (?, ?, ?, 'place')",
                         (trip_id, which, f"{place['name']}, {place['address']}"))


def ingest_raw(conn: sqlite3.Connection, batch: dict) -> dict:
    """Sparar en batch rådata från bilenheten. Idempotent; avslutade resor ändras aldrig.

    Platsmatchningen görs mot serverns platser (huvudlagret) när en avslutad resa sparas."""
    counts = {"points": 0, "trips": 0, "closed": 0, "events": 0}
    cols = TRIP_COLS + ("start_place_id", "end_place_id")
    with transaction(conn):
        # Upsert, inte INSERT OR REPLACE: REPLACE raderar raden först och främmande nyckeln från
        # gps_points (utan index på session_id) skulle då gå igenom alla punkter för varje session.
        upd = ", ".join(f"{c} = excluded.{c}" for c in SESSION_COLS[1:])
        for s in batch.get("sessions", []):
            conn.execute(f"INSERT INTO boot_sessions ({','.join(SESSION_COLS)}) VALUES ({','.join('?' * len(SESSION_COLS))}) "
                         f"ON CONFLICT(id) DO UPDATE SET {upd}", s)
        for p in batch.get("points", []):
            counts["points"] += conn.execute(
                f"INSERT OR IGNORE INTO gps_points ({','.join(POINT_COLS)}) VALUES ({','.join('?' * len(POINT_COLS))})", p).rowcount
        for t in batch.get("trips", []):
            row = dict(zip(TRIP_COLS, t))
            cur = conn.execute("SELECT status FROM trips WHERE id = ?", (row["id"],)).fetchone()
            if cur is not None and cur["status"] == "closed":
                continue                     # redan avslutad på servern – skrivskyddad
            sp = ep = None
            if row["status"] == "closed":
                sp, ep = _match_places(conn, row)
            vals = list(t) + [sp["id"] if sp else None, ep["id"] if ep else None]
            if cur is None:
                conn.execute(f"INSERT INTO trips ({','.join(cols)}) VALUES ({','.join('?' * len(cols))})", vals)
            else:
                sets = ", ".join(f"{c} = ?" for c in cols[1:])
                conn.execute(f"UPDATE trips SET {sets} WHERE id = ?", vals[1:] + [vals[0]])
            counts["trips"] += 1
            if row["status"] == "closed":
                _details_on_server(conn, row["id"], sp, ep)
                counts["closed"] += 1
        for e in batch.get("events", []):
            counts["events"] += conn.execute(
                f"INSERT OR IGNORE INTO system_events ({','.join(EVENT_COLS)}) VALUES ({','.join('?' * len(EVENT_COLS))})", e).rowcount
    return counts


def server_is_fresh(conn: sqlite3.Connection) -> bool:
    """Tom server (inga manuella uppgifter ännu) – då får bilenhetens historik importeras."""
    n = conn.execute("""SELECT (SELECT COUNT(*) FROM audit_log) + (SELECT COUNT(*) FROM places)
                               + (SELECT COUNT(*) FROM odometer_readings)
                               + (SELECT COUNT(*) FROM trip_details WHERE revision > 0)""").fetchone()[0]
    return n == 0


def import_manual(conn: sqlite3.Connection, m: dict) -> dict:
    """Första uppladdningen: bilenhetens manuella uppgifter och ändringslogg med samma id:n."""
    if not server_is_fresh(conn):
        return {"imported": False, "reason": "servern har redan manuella uppgifter"}
    with transaction(conn):
        for r in m.get("places", []):
            conn.execute(f"INSERT OR REPLACE INTO places ({','.join(PLACE_COLS)}) VALUES ({','.join('?' * len(PLACE_COLS))})", r)
        for r in m.get("details", []):
            if conn.execute("SELECT 1 FROM trips WHERE id = ?", (r[0],)).fetchone():
                conn.execute(f"INSERT OR REPLACE INTO trip_details ({','.join(DETAIL_COLS)}) VALUES ({','.join('?' * len(DETAIL_COLS))})", r)
        for r in m.get("geocode", []):
            if conn.execute("SELECT 1 FROM trips WHERE id = ?", (r[0],)).fetchone():
                conn.execute(f"INSERT OR REPLACE INTO trip_geocode ({','.join(GEOCODE_COLS)}) VALUES ({','.join('?' * len(GEOCODE_COLS))})", r)
        conn.execute("DELETE FROM odometer_readings")
        for r in m.get("odometer", []):
            conn.execute(f"INSERT INTO odometer_readings ({','.join(ODO_COLS)}) VALUES ({','.join('?' * len(ODO_COLS))})", r)
        for r in m.get("vehicle", []):
            conn.execute(f"UPDATE vehicle SET {', '.join(f'{c} = ?' for c in VEHICLE_COLS)} WHERE id = 1", r)
        for r in m.get("merges", []):
            conn.execute(f"INSERT OR IGNORE INTO trip_merges ({','.join(MERGE_COLS)}) VALUES ({','.join('?' * len(MERGE_COLS))})", r)
        for r in m.get("audit", []):
            conn.execute(f"INSERT OR IGNORE INTO audit_log ({','.join(AUDIT_COLS)}) VALUES ({','.join('?' * len(AUDIT_COLS))})", r)
    return {"imported": True}


def export_manual(conn: sqlite3.Connection, since: str | None) -> dict:
    """Serverns manuella uppgifter till bilenheten (ändrade sedan `since`; små tabeller alltid hela)."""
    cursor = _now()
    s = since or ""
    return {
        "cursor": cursor,
        "details": _rows(conn, """SELECT d.* FROM trip_details d JOIN trips t ON t.id = d.trip_id
                                  WHERE COALESCE(d.updated_at, '') > ? OR COALESCE(t.closed_at, '') > ?
                                     OR ? = ''""", (s, s, s), DETAIL_COLS),
        "geocode": _rows(conn, "SELECT * FROM trip_geocode WHERE created_at > ? OR ? = ''", (s, s), GEOCODE_COLS),
        "places": _rows(conn, "SELECT * FROM places", cols=PLACE_COLS),
        "odometer": _rows(conn, "SELECT * FROM odometer_readings", cols=ODO_COLS),
        "vehicle": _rows(conn, "SELECT * FROM vehicle WHERE id = 1", cols=VEHICLE_COLS),
        # Sammanslagningar: hela aktiva mängden (liten) – bilenheten jämför tillstånd, inte id:n.
        "merges_active": _rows(conn, "SELECT trip_id, merged_into FROM trip_merges WHERE removed_at IS NULL"),
    }


# ---------------------------------------------------------------------- bilenheten: nedladdning
def apply_manual(conn: sqlite3.Connection, m: dict) -> dict:
    """Skriver serverns manuella uppgifter till bilenhetens kopia (servern vinner)."""
    n = {"details": 0, "geocode": 0}
    with transaction(conn):
        have = {r[0] for r in conn.execute("SELECT id FROM trips")}
        for r in m.get("details", []):
            if r[0] in have:
                conn.execute(f"INSERT OR REPLACE INTO trip_details ({','.join(DETAIL_COLS)}) VALUES ({','.join('?' * len(DETAIL_COLS))})", r)
                n["details"] += 1
        for r in m.get("geocode", []):
            if r[0] in have:
                conn.execute(f"INSERT OR REPLACE INTO trip_geocode ({','.join(GEOCODE_COLS)}) VALUES ({','.join('?' * len(GEOCODE_COLS))})", r)
                n["geocode"] += 1
        if "places" in m:
            conn.execute("DELETE FROM places")
            for r in m["places"]:
                conn.execute(f"INSERT INTO places ({','.join(PLACE_COLS)}) VALUES ({','.join('?' * len(PLACE_COLS))})", r)
        if "odometer" in m:
            conn.execute("DELETE FROM odometer_readings")
            for r in m["odometer"]:
                conn.execute(f"INSERT INTO odometer_readings ({','.join(ODO_COLS)}) VALUES ({','.join('?' * len(ODO_COLS))})", r)
        for r in m.get("vehicle", []):
            conn.execute(f"UPDATE vehicle SET {', '.join(f'{c} = ?' for c in VEHICLE_COLS)} WHERE id = 1", r)
        if "merges_active" in m:
            want = {int(a): int(b) for a, b in m["merges_active"] if a in have and b in have}
            cur = {r[0]: r[1] for r in conn.execute("SELECT trip_id, merged_into FROM trip_merges WHERE removed_at IS NULL")}
            now = _now()
            for tid, into in cur.items():
                if want.get(tid) != into:
                    conn.execute("UPDATE trip_merges SET removed_at = ? WHERE trip_id = ? AND removed_at IS NULL", (now, tid))
            for tid, into in want.items():
                if cur.get(tid) != into:
                    conn.execute("INSERT INTO trip_merges (trip_id, merged_into, op_id) VALUES (?, ?, 'server')", (tid, into))
    return n


# ---------------------------------------------------------------------- servern: import av säkerhetskopia
RAW_TABLES = ("boot_sessions", "gps_points", "trips", "system_events")
REQUIRED_TABLES = {"boot_sessions", "gps_points", "trips", "system_events", "trip_details", "places",
                   "odometer_readings", "vehicle", "audit_log"}


class BackupError(ValueError):
    """Kopian kan inte importeras (fel format, skadad eller nyare version)."""


def server_is_empty(conn: sqlite3.Connection) -> bool:
    return server_is_fresh(conn) and conn.execute("SELECT COUNT(*) FROM trips").fetchone()[0] == 0


def import_backup(conn: sqlite3.Connection, db_path: str) -> dict:
    """Importerar bilenhetens databas (``korjournal.db`` ur *Fullständig säkerhetskopia*) till en tom server.

    Allt behåller sina id:n, så när bilenheten sedan parkopplas laddas bara det upp som saknas.
    Inloggningar, Bluetooth-klienter och enhetsnycklar följer aldrig med. ``db_path`` ska vara en
    egen tillfällig kopia – den uppgraderas till aktuellt schema om den är från en äldre version."""
    try:
        src = sqlite3.connect(f"file:{db_path}", uri=True, timeout=30, isolation_level=None)
        src.row_factory = sqlite3.Row
        try:
            if src.execute("PRAGMA integrity_check").fetchone()[0] != "ok":
                raise BackupError("databasen i kopian är skadad")
            names = {r[0] for r in src.execute("SELECT name FROM sqlite_master WHERE type = 'table'")}
            if not REQUIRED_TABLES <= names:
                raise BackupError("filen innehåller ingen körjournal")
            mine = conn.execute("PRAGMA user_version").fetchone()[0]
            theirs = src.execute("PRAGMA user_version").fetchone()[0]
            if theirs > mine:
                raise BackupError("kopian kommer från en nyare version – uppdatera servern först")
            from .db import migrate
            migrate(src)
            manual = export_manual_full(src)
        finally:
            src.close()
    except sqlite3.DatabaseError as exc:
        raise BackupError(f"filen är ingen giltig databas ({exc})") from None

    if not server_is_empty(conn):
        raise FileExistsError("servern har redan en körjournal")
    conn.execute("ATTACH DATABASE ? AS src", (f"file:{db_path}?mode=ro",))
    try:
        with transaction(conn):
            for t in RAW_TABLES:
                main_cols = [r[1] for r in conn.execute(f"PRAGMA main.table_info({t})")]
                src_cols = {r[1] for r in conn.execute(f"PRAGMA src.table_info({t})")}
                cols = ",".join(c for c in main_cols if c in src_cols)
                conn.execute(f"INSERT OR IGNORE INTO main.{t} ({cols}) SELECT {cols} FROM src.{t}")
    finally:
        conn.execute("DETACH DATABASE src")
    res = import_manual(conn, manual)
    if not res.get("imported"):
        raise FileExistsError(res.get("reason", "servern har redan en körjournal"))
    one = lambda sql: conn.execute(sql).fetchone()[0]  # noqa: E731
    return {
        "trips": one("SELECT COUNT(*) FROM trips"),
        "points": one("SELECT COUNT(*) FROM gps_points"),
        "places": one("SELECT COUNT(*) FROM places"),
        "odometer": one("SELECT COUNT(*) FROM odometer_readings"),
        "audit": one("SELECT COUNT(*) FROM audit_log"),
        "first_trip": one("SELECT MIN(start_ts) FROM trips"),
        "last_trip": one("SELECT MAX(start_ts) FROM trips"),
    }
