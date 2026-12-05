"""Import av en säkerhetskopia (``korjournal.db``) till en tom server, med alla id:n bevarade.

Rådata (sessioner, GPS-punkter, resor, händelser och telefonernas tabeller) kopieras rakt av; manuella
uppgifter (klassning, platser, mätare, fordon, sammanslagningar) och ändringsloggen likaså.
"""

from __future__ import annotations

import sqlite3

from .db import transaction

DETAIL_COLS = ("trip_id", "classification", "purpose", "customer", "visit_address", "contact", "notes", "driver",
               "start_address", "end_address", "odometer_start", "odometer_end", "distance_km_override", "revision",
               "updated_at")
GEOCODE_COLS = ("trip_id", "which", "address", "source", "created_at")
PLACE_COLS = ("id", "name", "kind", "address", "lat", "lon", "radius_m", "default_customer", "default_purpose",
              "default_contact", "active", "created_at")
ODO_COLS = ("id", "year", "kind", "value_km", "reading_date", "note", "revision", "created_at")
# Nya kolumner läggs sist: äldre kopior har färre värden och läses med de första kolumnerna.
VEHICLE_COLS = ("registration", "description", "default_driver", "company", "revision", "purposes")
MERGE_COLS = ("id", "trip_id", "merged_into", "created_at", "removed_at", "op_id", "client_id")
AUDIT_COLS = ("id", "ts", "entity", "entity_id", "field", "old_value", "new_value", "revision", "reason",
              "client_id", "op_id")


def _rows(conn, sql, args=(), cols=None) -> list[list]:
    cur = conn.execute(sql, args)
    names = [d[0] for d in cur.description]
    idx = [names.index(c) for c in cols] if cols else range(len(names))
    return [[r[i] for i in idx] for r in cur.fetchall()]



def export_manual_full(conn: sqlite3.Connection) -> dict:
    """Alla manuella uppgifter och ändringsloggen."""
    return {
        "details": _rows(conn, "SELECT * FROM trip_details", cols=DETAIL_COLS),
        "geocode": _rows(conn, "SELECT * FROM trip_geocode", cols=GEOCODE_COLS),
        "places": _rows(conn, "SELECT * FROM places", cols=PLACE_COLS),
        "odometer": _rows(conn, "SELECT * FROM odometer_readings", cols=ODO_COLS),
        "vehicle": _rows(conn, "SELECT * FROM vehicle WHERE id = 1", cols=VEHICLE_COLS),
        "merges": _rows(conn, "SELECT * FROM trip_merges", cols=MERGE_COLS),
        "audit": _rows(conn, "SELECT * FROM audit_log ORDER BY id", cols=AUDIT_COLS),
    }


def server_is_fresh(conn: sqlite3.Connection) -> bool:
    """Inga manuella uppgifter ännu."""
    n = conn.execute("""SELECT (SELECT COUNT(*) FROM audit_log) + (SELECT COUNT(*) FROM places)
                               + (SELECT COUNT(*) FROM odometer_readings)
                               + (SELECT COUNT(*) FROM trip_details WHERE revision > 0)""").fetchone()[0]
    return n == 0


def import_manual(conn: sqlite3.Connection, m: dict) -> dict:
    """Manuella uppgifter och ändringslogg med samma id:n (bara till en server utan egna)."""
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
            cols = VEHICLE_COLS[:len(r)]
            conn.execute(f"UPDATE vehicle SET {', '.join(f'{c} = ?' for c in cols)} WHERE id = 1", r[:len(cols)])
        for r in m.get("merges", []):
            conn.execute(f"INSERT OR IGNORE INTO trip_merges ({','.join(MERGE_COLS)}) VALUES ({','.join('?' * len(MERGE_COLS))})", r)
        for r in m.get("audit", []):
            conn.execute(f"INSERT OR IGNORE INTO audit_log ({','.join(AUDIT_COLS)}) VALUES ({','.join('?' * len(AUDIT_COLS))})", r)
    return {"imported": True}


# Tabeller som kopieras med sina id:n (telefonens tabeller finns bara i nyare kopior).
RAW_TABLES = ("boot_sessions", "gps_points", "trips", "system_events", "phone_devices", "phone_sessions")
REQUIRED_TABLES = {"boot_sessions", "gps_points", "trips", "system_events", "trip_details", "places",
                   "odometer_readings", "vehicle", "audit_log"}


class BackupError(ValueError):
    """Kopian kan inte importeras (fel format, skadad eller nyare version)."""


def server_is_empty(conn: sqlite3.Connection) -> bool:
    return server_is_fresh(conn) and conn.execute("SELECT COUNT(*) FROM trips").fetchone()[0] == 0


def import_backup(conn: sqlite3.Connection, db_path: str) -> dict:
    """Importerar en körjournal (``korjournal.db`` ur *Fullständig säkerhetskopia*) till en tom server.

    Allt behåller sina id:n. Inloggningar följer aldrig med. ``db_path`` ska vara en egen tillfällig
    kopia – den uppgraderas till aktuellt schema om den är från en äldre version."""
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
                if not src_cols:
                    continue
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
