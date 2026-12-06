"""Körjournalens affärslogik: resor, kompletteringar, ändringslogg, mätarställning,
sammanställningar. Används av både API och rapporter.
"""

from __future__ import annotations

import json
import sqlite3
from dataclasses import dataclass
from datetime import date, datetime, time
from typing import Any, Iterable
from zoneinfo import ZoneInfo

from .db import iso, parse_ts, transaction

CLASSIFICATIONS = ("unclassified", "business", "private")
TEXT_FIELDS = ("purpose", "customer", "visit_address", "contact", "notes", "driver", "start_address", "end_address")
NUM_FIELDS = ("odometer_start", "odometer_end", "distance_km_override")
EDITABLE_FIELDS = ("classification",) + TEXT_FIELDS + NUM_FIELDS
VEHICLE_FIELDS = ("registration", "description", "default_driver", "company", "purposes")
PLACE_FIELDS = ("name", "kind", "address", "lat", "lon", "radius_m", "default_customer",
                "default_purpose", "default_contact", "active")


def _preview(route: list, max_points: int = 24) -> list:
    """Kraftigt förenklad rutt för miniatyrer i listan (avrundad, max ``max_points`` punkter)."""
    if len(route) > max_points:
        step = (len(route) - 1) / (max_points - 1)
        route = [route[round(i * step)] for i in range(max_points)]
    return [[round(p[0], 5), round(p[1], 5)] for p in route]


class ValidationError(ValueError):
    pass


class NotFound(LookupError):
    pass


@dataclass
class Conflict(Exception):
    fields: list[str]
    current: dict


def _norm(field: str, value: Any) -> Any:
    if value is None:
        return None
    if field == "classification":
        if value not in CLASSIFICATIONS:
            raise ValidationError(f"ogiltig klassificering: {value}")
        return value
    if field in NUM_FIELDS:
        if value == "":
            return None
        try:
            v = float(value)
        except (TypeError, ValueError):
            raise ValidationError(f"{field} måste vara ett tal") from None
        if v < 0 or v > 10_000_000:
            raise ValidationError(f"{field} utanför giltigt intervall")
        return v
    if not isinstance(value, str):
        value = str(value)
    value = value.strip()
    if len(value) > (8000 if field == "purposes" else 2000):
        raise ValidationError(f"{field} är för lång")
    return value or None


def _audit(conn, entity, entity_id, field, old, new, revision, reason, client_id, op_id):
    conn.execute(
        """INSERT INTO audit_log (entity, entity_id, field, old_value, new_value, revision, reason, client_id, op_id)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)""",
        (entity, entity_id, field, None if old is None else str(old), None if new is None else str(new),
         revision, reason, client_id, op_id),
    )


class Journal:
    def __init__(self, conn: sqlite3.Connection, tz: str = "Europe/Stockholm"):
        self.conn = conn
        self.tz = ZoneInfo(tz)

    # ------------------------------------------------------------------ tid
    def period_bounds(self, year: int, month: int | None = None) -> tuple[str, str]:
        if month:
            start = datetime.combine(date(year, month, 1), time(), self.tz)
            end = datetime.combine(date(year + (month == 12), month % 12 + 1, 1), time(), self.tz)
        else:
            start = datetime.combine(date(year, 1, 1), time(), self.tz)
            end = datetime.combine(date(year + 1, 1, 1), time(), self.tz)
        return iso(start), iso(end)

    def local(self, ts: str | None) -> datetime | None:
        return parse_ts(ts).astimezone(self.tz) if ts else None

    # ------------------------------------------------------------------ resor
    _TRIP_SQL = """
        SELECT t.*, d.classification, d.purpose, d.customer, d.visit_address, d.contact, d.notes, d.driver,
               d.start_address AS start_address_manual, d.end_address AS end_address_manual,
               d.odometer_start, d.odometer_end, d.distance_km_override, COALESCE(d.revision, 0) AS revision,
               d.updated_at,
               gs.address AS start_address_auto, gs.source AS start_address_source,
               ge.address AS end_address_auto, ge.source AS end_address_source,
               ps.name AS start_place_name, pe.name AS end_place_name,
               (SELECT SUM(tp.charged) FROM toll_passages tp WHERE tp.trip_id = t.id) AS toll_sek
        FROM trips t
        LEFT JOIN trip_details d ON d.trip_id = t.id
        LEFT JOIN trip_geocode gs ON gs.trip_id = t.id AND gs.which = 'start'
        LEFT JOIN trip_geocode ge ON ge.trip_id = t.id AND ge.which = 'end'
        LEFT JOIN places ps ON ps.id = t.start_place_id
        LEFT JOIN places pe ON pe.id = t.end_place_id
    """

    @staticmethod
    def _trip_dict(r: sqlite3.Row, include_route: bool = False) -> dict:
        d = dict(r)
        gps_km = (d["distance_m"] or 0) / 1000
        out = {
            "id": d["id"],
            "status": d["status"],
            "start_ts": d["start_ts"],
            "end_ts": d["end_ts"] or d["last_ts"],
            "start": {"lat": d["start_lat"], "lon": d["start_lon"]},
            "end": {"lat": d["end_lat"] if d["end_lat"] is not None else d["last_lat"],
                    "lon": d["end_lon"] if d["end_lon"] is not None else d["last_lon"]},
            "start_address": d["start_address_manual"] or d["start_address_auto"],
            "end_address": d["end_address_manual"] or d["end_address_auto"],
            "start_address_auto": d["start_address_auto"],
            "end_address_auto": d["end_address_auto"],
            "start_address_source": "manual" if d["start_address_manual"] else d["start_address_source"],
            "end_address_source": "manual" if d["end_address_manual"] else d["end_address_source"],
            "start_place": d["start_place_name"],
            "end_place": d["end_place_name"],
            "gps_distance_km": round(gps_km, 3),
            "gap_distance_km": round((d["gap_distance_m"] or 0) / 1000, 3),
            "distance_km": round(d["distance_km_override"] if d["distance_km_override"] is not None else gps_km, 3),
            "duration_s": d["duration_s"],
            "moving_s": d["moving_s"],
            "avg_speed_kmh": round(gps_km / (d["duration_s"] / 3600), 1) if d["duration_s"] else 0,
            "max_speed_kmh": round((d["max_speed"] or 0) * 3.6, 1),
            "classification": d["classification"] or "unclassified",
            "toll_sek": round(d["toll_sek"] or 0, 2),
            # Promenad från bilen som inte räknats med (resan slutar där bilen parkerades).
            "walk_m": d.get("walk_m"),
            "revision": d["revision"],
            "updated_at": d["updated_at"],
        }
        for f in ("purpose", "customer", "visit_address", "contact", "notes", "driver",
                  "odometer_start", "odometer_end", "distance_km_override"):
            out[f] = d[f]
        out["start_address_manual"] = d["start_address_manual"]
        out["end_address_manual"] = d["end_address_manual"]
        route = json.loads(d["route_polyline"]) if d["route_polyline"] else None
        out["route_preview"] = _preview(route) if route else None
        if include_route:
            out["route"] = route
        return out

    def list_trips(self, start: str | None = None, end: str | None = None, classification: str | None = None,
                   status: str | None = None, limit: int = 500, offset: int = 0,
                   updated_since: str | None = None) -> list[dict]:
        where, args = [], []
        if start:
            where.append("t.start_ts >= ?"); args.append(start)
        if end:
            where.append("t.start_ts < ?"); args.append(end)
        if classification:
            where.append("COALESCE(d.classification, 'unclassified') = ?"); args.append(classification)
        if status:
            where.append("t.status = ?"); args.append(status)
        # Resor som ingår i en sammanslagen resa visas bara som en del av den.
        where.append(f"NOT EXISTS ({self._MEMBER_SQL})")
        sql = self._TRIP_SQL + " WHERE " + " AND ".join(where)
        sql += " ORDER BY t.start_ts DESC LIMIT ? OFFSET ?"
        rows = self.conn.execute(sql, args + [limit, offset]).fetchall()
        return self._with_suggestions(self._merge_view([self._trip_dict(r) for r in rows]))

    def _with_suggestions(self, trips: list[dict]) -> list[dict]:
        """Förslag på klassificering för oklassade, avslutade resor (se ``suggest``)."""
        from .suggest import suggestions
        ids = [t["id"] for t in trips if t["status"] == "closed" and t["classification"] == "unclassified"]
        found = suggestions(self.conn, ids) if ids else {}
        for t in trips:
            t["suggestion"] = found.get(t["id"])
        return trips

    def get_trip(self, trip_id: int, include_route: bool = True) -> dict:
        r = self.conn.execute(self._TRIP_SQL + " WHERE t.id = ?", (trip_id,)).fetchone()
        if r is None:
            raise NotFound(f"resa {trip_id} finns inte")
        trip = self._trip_dict(r, include_route)
        if include_route and trip["route"] is None:
            # Öppen resa: rutt från rådata.
            pts = self.trip_points(trip_id)
            trip["route"] = [[p["lat"], p["lon"]] for p in pts[:: max(1, len(pts) // 500)]]
        trip = self._with_suggestions(self._merge_view([trip], include_route))[0]
        if include_route:
            trip["gaps"] = self._gaps(trip["start_ts"], trip["end_ts"])
        from .tolls import trip_passages
        trip["tolls"] = trip_passages(self.conn, [p["id"] for p in trip["parts"]] if trip.get("parts") else [trip_id])
        est = self.estimate_odometers(int(trip["start_ts"][:4]))
        trip["odometer_estimate"] = est.get(trip_id)
        return trip

    def trip_points(self, trip_id: int) -> list[dict]:
        t = self.conn.execute("SELECT start_ts, COALESCE(end_ts, last_ts) AS e FROM trips WHERE id = ?",
                              (trip_id,)).fetchone()
        if t is None:
            raise NotFound(f"resa {trip_id} finns inte")
        last = self.conn.execute(
            f"""SELECT MAX(COALESCE(t.end_ts, t.last_ts)) FROM trips t JOIN trip_merges m ON m.trip_id = t.id
                AND m.removed_at IS NULL WHERE m.merged_into = ?""", (trip_id,)).fetchone()[0]
        if last:
            t = {"start_ts": t["start_ts"], "e": max(t["e"] or "", last)}
        rows = self.conn.execute(
            """SELECT ts, lat, lon, speed, heading, alt, hdop, fix_mode, after_gap, synthetic
               FROM gps_points WHERE ts >= ? AND ts <= ? ORDER BY ts""",
            (t["start_ts"], t["e"] or t["start_ts"]),
        ).fetchall()
        return [dict(r) for r in rows]

    def trip_diagnostics(self, trip_id: int) -> dict:
        """Felsökning av hur en resa avslutades: serverns händelser runt resan, de sista punkterna
        (även efter slutet, t.ex. promenaden) och en sammanfattning."""
        import re
        from datetime import timedelta

        from .geo import haversine_m
        from .trips.detector import WALK_MAX_KMH
        t = self.conn.execute("SELECT * FROM trips WHERE id = ?", (trip_id,)).fetchone()
        if t is None:
            raise NotFound(f"resa {trip_id} finns inte")
        start = parse_ts(t["start_ts"])
        end = parse_ts(t["end_ts"] or t["last_ts"])
        end_lat, end_lon = (t["end_lat"], t["end_lon"]) if t["end_lat"] is not None else (t["last_lat"], t["last_lon"])
        # Händelsernas tid är när servern tog emot dem (telefonen kan ladda upp i efterhand), så fönstret
        # räknas från resans egen slutrad om den finns, annars från resans tider.
        mine = re.compile(rf"^resa {trip_id} \(")
        end_row = self.conn.execute("SELECT ts FROM system_events WHERE kind = 'trip_end' AND message LIKE ? "
                                    "ORDER BY id DESC LIMIT 1", (f"resa {trip_id} (%",)).fetchone()
        a, b = ((parse_ts(end_row["ts"]) - timedelta(minutes=60), parse_ts(end_row["ts"]) + timedelta(minutes=60))
                if end_row else (start - timedelta(minutes=2), end + timedelta(minutes=30)))
        events = [dict(r) for r in self.conn.execute(
            "SELECT ts, kind, message FROM system_events WHERE ts >= ? AND ts <= ? ORDER BY ts, id", (iso(a), iso(b)))]
        tail = []
        last_car = None
        for r in self.conn.execute(
                "SELECT ts, lat, lon, speed, hdop, after_gap FROM gps_points WHERE ts >= ? AND ts <= ? ORDER BY ts",
                (iso(end - timedelta(minutes=10)), iso(end + timedelta(minutes=20)))):
            kmh = round(r["speed"] * 3.6, 1) if r["speed"] is not None else None
            ts = parse_ts(r["ts"])
            if kmh is not None and kmh >= WALK_MAX_KMH and ts <= end:
                last_car = r["ts"]
            tail.append({"ts": r["ts"], "kmh": kmh, "hdop": r["hdop"], "after_gap": bool(r["after_gap"]),
                         "from_end_m": round(haversine_m(end_lat, end_lon, r["lat"], r["lon"])) if end_lat is not None else None,
                         "after_end": ts > end})
        end_ev = next((e for e in events if e["kind"] == "trip_end" and mine.match(e["message"] or "")), None)
        m = re.match(r"^resa \d+ \(([^,]+),", end_ev["message"]) if end_ev else None
        lefts = [e for e in events if e["kind"] == "car_left" and "lämnade bilen" in (e["message"] or "")]
        drive_ends = [e for e in events if e["kind"] == "drive_end"]
        left_after_close = bool(end_ev and "inget besked" in end_ev["message"] and any(e["ts"] > end_ev["ts"] for e in lefts))
        return {
            "trip": {"id": trip_id, "status": t["status"], "start_ts": t["start_ts"], "end_ts": t["end_ts"],
                     "distance_km": round((t["distance_m"] or 0) / 1000, 2), "walk_m": t["walk_m"]},
            "summary": {
                "reason": m.group(1) if m else None,
                "end_logged_at": end_ev["ts"] if end_ev else None,
                "left_car": lefts[-1]["message"] if lefts else None,
                "drive_end": drive_ends[-1]["message"] if drive_ends else None,
                "left_car_after_close": left_after_close,
                "last_car_speed_ts": last_car,
                "minutes_last_car_to_end": round((end - parse_ts(last_car)).total_seconds() / 60, 1) if last_car else None,
            },
            "events": events,
            "tail": tail,
        }

    def trip_history(self, trip_id: int) -> list[dict]:
        rows = self.conn.execute(
            "SELECT * FROM audit_log WHERE entity = 'trip' AND entity_id = ? ORDER BY id", (trip_id,)
        ).fetchall()
        return [dict(r) for r in rows]

    # ------------------------------------------------------------------ idempotens
    def _op_done(self, op_id: str | None) -> dict | None:
        if not op_id:
            return None
        r = self.conn.execute("SELECT response FROM client_ops WHERE op_id = ?", (op_id,)).fetchone()
        return json.loads(r[0]) if r else None

    def _op_store(self, op_id: str | None, response: dict) -> None:
        if op_id:
            self.conn.execute("INSERT OR REPLACE INTO client_ops (op_id, response) VALUES (?, ?)",
                              (op_id, json.dumps(response)))

    # ------------------------------------------------------------------ ändra resa
    def update_trip(self, trip_id: int, changes: dict, base_revision: int | None = None, *, op_id: str | None = None,
                    reason: str | None = None, client_id: str | None = None, force: bool = False) -> dict:
        done = self._op_done(op_id)
        if done is not None:
            return done
        unknown = set(changes) - set(EDITABLE_FIELDS)
        if unknown:
            raise ValidationError(f"okända fält: {', '.join(sorted(unknown))}")
        norm = {k: _norm(k, v) for k, v in changes.items()}
        if norm.get("classification") is None and "classification" in norm:
            raise ValidationError("klassificering får inte vara tom")

        with transaction(self.conn):
            t = self.conn.execute("SELECT id, status FROM trips WHERE id = ?", (trip_id,)).fetchone()
            if t is None:
                raise NotFound(f"resa {trip_id} finns inte")
            owner = self._merged_into(trip_id)
            if owner is not None:
                raise ValidationError(f"Resan ingår i en sammanslagen resa (resa {owner}) – ändra den i stället")
            self.conn.execute("INSERT OR IGNORE INTO trip_details (trip_id) VALUES (?)", (trip_id,))
            cur = dict(self.conn.execute("SELECT * FROM trip_details WHERE trip_id = ?", (trip_id,)).fetchone())
            if base_revision is not None and base_revision != cur["revision"] and not force:
                changed_since = {
                    r[0] for r in self.conn.execute(
                        "SELECT field FROM audit_log WHERE entity = 'trip' AND entity_id = ? AND revision > ?",
                        (trip_id, base_revision))
                }
                clash = sorted(f for f in norm if f in changed_since and cur[f] != norm[f])
                if clash:
                    raise Conflict(clash, self.get_trip(trip_id, include_route=False))
            diff = {k: v for k, v in norm.items() if cur[k] != v}
            if diff:
                rev = cur["revision"] + 1
                sets = ", ".join(f"{k} = ?" for k in diff)
                self.conn.execute(
                    f"UPDATE trip_details SET {sets}, revision = ?, updated_at = ? WHERE trip_id = ?",
                    list(diff.values()) + [rev, iso(datetime.now().astimezone()), trip_id],
                )
                for k, v in diff.items():
                    _audit(self.conn, "trip", trip_id, k, cur[k], v, rev, reason, client_id, op_id)
            result = {"status": "ok", "changed": sorted(diff), "trip": self.get_trip(trip_id, include_route=False)}
            self._op_store(op_id, result)
        return result

    # ------------------------------------------------------------------ slå ihop resor
    MERGE_MAX_STOP_S = 2 * 3600
    _MEMBER_SQL = "SELECT 1 FROM trip_merges m WHERE m.trip_id = t.id AND m.removed_at IS NULL"

    def _merged_into(self, trip_id: int) -> int | None:
        r = self.conn.execute("SELECT merged_into FROM trip_merges WHERE trip_id = ? AND removed_at IS NULL",
                              (trip_id,)).fetchone()
        return r[0] if r else None

    def _member_dicts(self, primary_ids: list[int], include_route: bool = False) -> dict[int, list[dict]]:
        if not primary_ids:
            return {}
        q = ",".join("?" * len(primary_ids))
        rows = self.conn.execute(
            self._TRIP_SQL + f""" JOIN trip_merges mm ON mm.trip_id = t.id AND mm.removed_at IS NULL
                AND mm.merged_into IN ({q}) ORDER BY t.start_ts""", primary_ids).fetchall()
        owners = dict(self.conn.execute(
            f"SELECT trip_id, merged_into FROM trip_merges WHERE removed_at IS NULL AND merged_into IN ({q})",
            primary_ids).fetchall())
        out: dict[int, list[dict]] = {}
        for r in rows:
            out.setdefault(owners[r["id"]], []).append(self._trip_dict(r, include_route))
        return out

    def _merge_view(self, trips: list[dict], include_route: bool = False) -> list[dict]:
        """Huvudresor visas med sina sammanslagna delar; delresor får ``merged_into``."""
        if not trips:
            return trips
        ids = [t["id"] for t in trips]
        q = ",".join("?" * len(ids))
        owner = dict(self.conn.execute(
            f"SELECT trip_id, merged_into FROM trip_merges WHERE removed_at IS NULL AND trip_id IN ({q})", ids).fetchall())
        members = self._member_dicts([i for i in ids if i not in owner], include_route)
        out = []
        for t in trips:
            t = dict(t)
            t["merged_into"] = owner.get(t["id"])
            if t["id"] in members:
                t = self._combine(t, members[t["id"]], include_route)
            else:
                t.setdefault("parts", None)
                t.setdefault("stops", None)
            out.append(t)
        return out

    @staticmethod
    def _combine(primary: dict, members: list[dict], include_route: bool) -> dict:
        parts = [primary] + sorted(members, key=lambda m: m["start_ts"])
        last = parts[-1]
        t = dict(primary)
        for f in ("end_ts", "end", "end_address", "end_address_auto", "end_address_source", "end_place",
                  "end_address_manual", "odometer_end", "walk_m"):
            t[f] = last[f]
        gps = sum(p["gps_distance_km"] for p in parts)
        t["gps_distance_km"] = round(gps, 3)
        t["gap_distance_km"] = round(sum(p["gap_distance_km"] for p in parts), 3)
        t["toll_sek"] = round(sum(p["toll_sek"] for p in parts), 2)
        if primary["distance_km_override"] is None:
            t["distance_km"] = round(gps, 3)
        # Körtid = delarnas tid utan stoppen (stoppen visas separat).
        dur = sum(p["duration_s"] or 0 for p in parts)
        t["duration_s"] = dur
        t["moving_s"] = sum(p["moving_s"] or 0 for p in parts)
        t["avg_speed_kmh"] = round(gps / (dur / 3600), 1) if dur else 0
        t["max_speed_kmh"] = max(p["max_speed_kmh"] for p in parts)
        t["status"] = "open" if any(p["status"] == "open" for p in parts) else "closed"
        t["updated_at"] = max((p["updated_at"] or "") for p in parts) or None
        t["parts"] = [{"id": p["id"], "start_ts": p["start_ts"], "end_ts": p["end_ts"],
                       "distance_km": p["gps_distance_km"]} for p in parts]
        t["stops"] = [{"start_ts": a["end_ts"], "end_ts": b["start_ts"], "lat": a["end"]["lat"], "lon": a["end"]["lon"],
                       "address": a["end_address"], "place": a["end_place"]} for a, b in zip(parts, parts[1:])]
        previews = [pt for p in parts for pt in (p["route_preview"] or [])]
        t["route_preview"] = _preview(previews) if previews else None
        if include_route:
            routes = [p.get("route") for p in parts]
            t["route"] = [pt for r in routes if r for pt in r] or None
        return t

    def _gaps(self, start: str, end: str) -> list[list[float]]:
        """Sträckor utan GPS (t.ex. tunnel): [lat1, lon1, lat2, lon2] från punkten före till punkten efter."""
        out = []
        for r in self.conn.execute(
                "SELECT ts, lat, lon FROM gps_points WHERE after_gap = 1 AND ts > ? AND ts <= ? ORDER BY ts",
                (start, end or start)).fetchall():
            prev = self.conn.execute("SELECT lat, lon FROM gps_points WHERE ts < ? ORDER BY ts DESC LIMIT 1",
                                     (r["ts"],)).fetchone()
            if prev:
                out.append([prev["lat"], prev["lon"], r["lat"], r["lon"]])
        return out

    def routes(self, start: str | None = None, end: str | None = None, max_points: int = 150) -> list[dict]:
        """Rutter för kartvyn: en per synlig resa (sammanslagna som en), förenklade till ``max_points``."""
        where, args = [f"NOT EXISTS ({self._MEMBER_SQL})"], []
        if start:
            where.append("t.start_ts >= ?"); args.append(start)
        if end:
            where.append("t.start_ts < ?"); args.append(end)
        rows = self.conn.execute(
            f"""SELECT t.id, t.start_ts, COALESCE(t.end_ts, t.last_ts) AS end_ts, t.route_polyline
                FROM trips t WHERE {' AND '.join(where)} ORDER BY t.start_ts""", args).fetchall()
        if not rows:
            return []
        ids = [r["id"] for r in rows]
        q = ",".join("?" * len(ids))
        parts: dict[int, list] = {}
        for m in self.conn.execute(
                f"""SELECT m.merged_into AS p, t.route_polyline, COALESCE(t.end_ts, t.last_ts) AS end_ts
                    FROM trip_merges m JOIN trips t ON t.id = m.trip_id
                    WHERE m.removed_at IS NULL AND m.merged_into IN ({q}) ORDER BY t.start_ts""", ids):
            parts.setdefault(m["p"], []).append(m)
        out = []
        for r in rows:
            pts = json.loads(r["route_polyline"]) if r["route_polyline"] else []
            end_ts = r["end_ts"]
            for m in parts.get(r["id"], []):
                pts += json.loads(m["route_polyline"]) if m["route_polyline"] else []
                end_ts = m["end_ts"]
            if not pts:
                # Pågående resa: rutt från rådata.
                pts = [[p["lat"], p["lon"]] for p in self.trip_points(r["id"])]
            if len(pts) > max_points:
                step = (len(pts) - 1) / (max_points - 1)
                pts = [pts[round(i * step)] for i in range(max_points)]
            out.append({"id": r["id"], "parts": 1 + len(parts.get(r["id"], [])),
                        "route": [[round(p[0], 5), round(p[1], 5)] for p in pts],
                        "gaps": self._gaps(r["start_ts"], end_ts)})
        return out

    def merge_with_next(self, trip_id: int, *, op_id: str | None = None, client_id: str | None = None) -> dict:
        """Slår ihop resan med den direkt efterföljande (t.ex. ett snabbt stopp). Rådata ändras inte."""
        done = self._op_done(op_id)
        if done is not None:
            return done
        with transaction(self.conn):
            if self._merged_into(trip_id) is not None:
                raise ValidationError("Resan ingår redan i en sammanslagen resa")
            base = self.get_trip(trip_id, include_route=False)
            if base["status"] != "closed":
                raise ValidationError("Resan pågår fortfarande")
            nxt = self.conn.execute(
                f"""SELECT t.id, t.start_ts, t.status FROM trips t
                    WHERE t.start_ts > ? AND t.id <> ? AND NOT EXISTS ({self._MEMBER_SQL})
                    ORDER BY t.start_ts LIMIT 1""", (base["start_ts"], trip_id)).fetchone()
            members = {p["id"] for p in base["parts"] or []}
            while nxt is not None and nxt["id"] in members:
                nxt = None
            if nxt is None:
                raise ValidationError("Det finns ingen senare resa att slå ihop med")
            if nxt["status"] != "closed":
                raise ValidationError("Nästa resa pågår fortfarande – vänta tills den är avslutad")
            if nxt["start_ts"] < base["end_ts"]:
                raise ValidationError("Resorna överlappar i tid")
            stop_s = (parse_ts(nxt["start_ts"]) - parse_ts(base["end_ts"])).total_seconds()
            if stop_s > self.MERGE_MAX_STOP_S:
                raise ValidationError("Stoppet mellan resorna är längre än 2 timmar – det är två resor")
            # Resor som var sammanslagna in i nästa resa följer med till den nya huvudresan.
            moved = [r[0] for r in self.conn.execute(
                "SELECT trip_id FROM trip_merges WHERE merged_into = ? AND removed_at IS NULL", (nxt["id"],))]
            now = iso(datetime.now().astimezone())
            for mid in moved:
                self.conn.execute("UPDATE trip_merges SET removed_at = ? WHERE trip_id = ? AND removed_at IS NULL",
                                  (now, mid))
            for mid in [nxt["id"]] + moved:
                self.conn.execute(
                    "INSERT INTO trip_merges (trip_id, merged_into, op_id, client_id) VALUES (?, ?, ?, ?)",
                    (mid, trip_id, op_id, client_id))
                _audit(self.conn, "trip", mid, "merged_into", None, trip_id, 0, "sammanslagen (snabbt stopp)",
                       client_id, op_id)
            _audit(self.conn, "trip", trip_id, "merged_with", None, nxt["id"], 0,
                   f"sammanslagen med nästa resa (stopp {round(stop_s / 60)} min)", client_id, op_id)
            result = {"status": "ok", "trip": self.get_trip(trip_id, include_route=False)}
            self._op_store(op_id, result)
        return result

    def unmerge(self, trip_id: int, *, op_id: str | None = None, client_id: str | None = None) -> dict:
        """Delar upp en sammanslagen resa i sina ursprungliga resor igen."""
        done = self._op_done(op_id)
        if done is not None:
            return done
        with transaction(self.conn):
            owner = self._merged_into(trip_id)
            primary = owner if owner is not None else trip_id
            members = [r[0] for r in self.conn.execute(
                "SELECT trip_id FROM trip_merges WHERE merged_into = ? AND removed_at IS NULL ORDER BY trip_id",
                (primary,))]
            if not members:
                raise ValidationError("Resan är inte sammanslagen")
            now = iso(datetime.now().astimezone())
            self.conn.execute("UPDATE trip_merges SET removed_at = ? WHERE merged_into = ? AND removed_at IS NULL",
                              (now, primary))
            for mid in members:
                _audit(self.conn, "trip", mid, "merged_into", primary, None, 0, "uppdelad igen", client_id, op_id)
            _audit(self.conn, "trip", primary, "merged_with", ",".join(map(str, members)), None, 0, "uppdelad igen",
                   client_id, op_id)
            result = {"status": "ok", "trip": self.get_trip(primary, include_route=False),
                      "restored": [self.get_trip(m, include_route=False) for m in members]}
            self._op_store(op_id, result)
        return result

    def set_geocode(self, trip_id: int, which: str, address: str, source: str = "nominatim") -> None:
        if which not in ("start", "end"):
            raise ValidationError("which måste vara start eller end")
        address = (address or "").strip()[:500]
        if not address:
            raise ValidationError("adress saknas")
        if self.conn.execute("SELECT 1 FROM trips WHERE id = ?", (trip_id,)).fetchone() is None:
            raise NotFound(f"resa {trip_id} finns inte")
        existing = self.conn.execute(
            "SELECT source FROM trip_geocode WHERE trip_id = ? AND which = ?", (trip_id, which)).fetchone()
        if existing and existing[0] == "place":
            return  # sparad plats har företräde
        self.conn.execute(
            "INSERT OR REPLACE INTO trip_geocode (trip_id, which, address, source) VALUES (?, ?, ?, ?)",
            (trip_id, which, address, source),
        )

    # ------------------------------------------------------------------ mätarställning
    def list_odometer(self, year: int | None = None) -> list[dict]:
        if year:
            rows = self.conn.execute("SELECT * FROM odometer_readings WHERE year = ? ORDER BY reading_date, id", (year,))
        else:
            rows = self.conn.execute("SELECT * FROM odometer_readings ORDER BY year DESC, reading_date, id")
        return [dict(r) for r in rows]

    def set_odometer(self, year: int, kind: str, value_km: float, reading_date: str | None = None,
                     note: str | None = None, *, op_id: str | None = None, reason: str | None = None,
                     client_id: str | None = None, reading_id: int | None = None) -> dict:
        done = self._op_done(op_id)
        if done is not None:
            return done
        if kind not in ("year_start", "year_end", "other"):
            raise ValidationError("ogiltig typ av mätarställning")
        value = _norm("odometer_start", value_km)
        if value is None:
            raise ValidationError("mätarställning saknas")
        if not (2000 <= int(year) <= 2100):
            raise ValidationError("ogiltigt år")
        if reading_date:
            try:
                date.fromisoformat(reading_date)
            except ValueError:
                raise ValidationError("ogiltigt datum") from None
        with transaction(self.conn):
            if reading_id is not None:
                existing = self.conn.execute("SELECT * FROM odometer_readings WHERE id = ?", (reading_id,)).fetchone()
                if existing is None:
                    raise NotFound("mätarställning finns inte")
            elif kind != "other":
                existing = self.conn.execute(
                    "SELECT * FROM odometer_readings WHERE year = ? AND kind = ?", (year, kind)).fetchone()
            else:
                existing = None
            if existing is None:
                cur = self.conn.execute(
                    "INSERT INTO odometer_readings (year, kind, value_km, reading_date, note) VALUES (?, ?, ?, ?, ?)",
                    (year, kind, value, reading_date, note),
                )
                rid = cur.lastrowid
                _audit(self.conn, "odometer", rid, "value_km", None, value, 0, reason or f"ny ({kind})",
                       client_id, op_id)
            else:
                rid = existing["id"]
                rev = existing["revision"] + 1
                new = {"value_km": value, "reading_date": reading_date, "note": note}
                for f, v in new.items():
                    if existing[f] != v:
                        _audit(self.conn, "odometer", rid, f, existing[f], v, rev, reason, client_id, op_id)
                self.conn.execute(
                    "UPDATE odometer_readings SET value_km = ?, reading_date = ?, note = ?, revision = ? WHERE id = ?",
                    (value, reading_date, note, rev, rid),
                )
            row = dict(self.conn.execute("SELECT * FROM odometer_readings WHERE id = ?", (rid,)).fetchone())
            result = {"status": "ok", "reading": row}
            self._op_store(op_id, result)
        return result

    def delete_odometer(self, reading_id: int, *, op_id: str | None = None, reason: str | None = None,
                        client_id: str | None = None) -> dict:
        """Tar bort en felaktig avläsning. Värdena finns kvar i ändringsloggen."""
        done = self._op_done(op_id)
        if done is not None:
            return done
        with transaction(self.conn):
            existing = self.conn.execute("SELECT * FROM odometer_readings WHERE id = ?", (reading_id,)).fetchone()
            if existing is None:
                # Redan borttagen (t.ex. från en annan telefon) – samma slutresultat.
                result = {"status": "ok", "deleted": reading_id}
            else:
                rev = existing["revision"] + 1
                why = reason or f"borttagen ({existing['kind']} {existing['year']})"
                for f in ("value_km", "reading_date", "note"):
                    if existing[f] is not None:
                        _audit(self.conn, "odometer", reading_id, f, existing[f], None, rev, why, client_id, op_id)
                self.conn.execute("DELETE FROM odometer_readings WHERE id = ?", (reading_id,))
                result = {"status": "ok", "deleted": reading_id}
            self._op_store(op_id, result)
        return result

    def estimate_odometers(self, year: int) -> dict[int, dict]:
        """Beräknad mätarställning per resa utifrån senaste kända värde + körsträcka.

        Manuellt angivna värden används alltid i första hand och "nollställer" beräkningen.
        """
        start, end = self.period_bounds(year)
        ys = self.conn.execute(
            "SELECT value_km FROM odometer_readings WHERE year = ? AND kind = 'year_start'", (year,)).fetchone()
        prev_end = ys[0] if ys else None
        rows = self.conn.execute(
            f"""SELECT t.id, t.distance_m, d.odometer_start, d.odometer_end, d.distance_km_override
               FROM trips t LEFT JOIN trip_details d ON d.trip_id = t.id
               WHERE t.start_ts >= ? AND t.start_ts < ? AND NOT EXISTS ({self._MEMBER_SQL})
               ORDER BY t.start_ts""", (start, end)).fetchall()
        # Sammanslagna resor: delarnas sträcka läggs till huvudresan, slutvärdet tas från sista delen.
        extra: dict[int, dict] = {}
        for m in self.conn.execute(
                """SELECT m.merged_into AS p, t.distance_m, d.odometer_end FROM trip_merges m
                   JOIN trips t ON t.id = m.trip_id LEFT JOIN trip_details d ON d.trip_id = t.id
                   WHERE m.removed_at IS NULL ORDER BY t.start_ts"""):
            e = extra.setdefault(m["p"], {"m": 0.0, "end": None})
            e["m"] += m["distance_m"] or 0
            e["end"] = m["odometer_end"]
        out: dict[int, dict] = {}
        for r in rows:
            if r["id"] in extra:
                r = {**dict(r), "distance_m": (r["distance_m"] or 0) + extra[r["id"]]["m"],
                     "odometer_end": extra[r["id"]]["end"]}
            km = r["distance_km_override"] if r["distance_km_override"] is not None else (r["distance_m"] or 0) / 1000
            s = r["odometer_start"] if r["odometer_start"] is not None else prev_end
            if r["odometer_end"] is not None:
                e = r["odometer_end"]
            elif s is not None:
                e = s + km
            else:
                e = None
            out[r["id"]] = {
                "start": round(s, 1) if s is not None else None,
                "end": round(e, 1) if e is not None else None,
                "start_estimated": r["odometer_start"] is None,
                "end_estimated": r["odometer_end"] is None,
            }
            prev_end = e
        return out

    # ------------------------------------------------------------------ fordon
    def get_vehicle(self) -> dict:
        return dict(self.conn.execute("SELECT * FROM vehicle WHERE id = 1").fetchone())

    def update_vehicle(self, changes: dict, *, op_id=None, reason=None, client_id=None) -> dict:
        done = self._op_done(op_id)
        if done is not None:
            return done
        unknown = set(changes) - set(VEHICLE_FIELDS)
        if unknown:
            raise ValidationError(f"okända fält: {', '.join(sorted(unknown))}")
        with transaction(self.conn):
            cur = self.get_vehicle()
            diff = {k: _norm(k, v) for k, v in changes.items() if cur[k] != _norm(k, v)}
            if diff:
                rev = cur["revision"] + 1
                for k, v in diff.items():
                    _audit(self.conn, "vehicle", 1, k, cur[k], v, rev, reason, client_id, op_id)
                sets = ", ".join(f"{k} = ?" for k in diff)
                self.conn.execute(f"UPDATE vehicle SET {sets}, revision = ? WHERE id = 1", list(diff.values()) + [rev])
            result = {"status": "ok", "vehicle": self.get_vehicle()}
            self._op_store(op_id, result)
        return result

    # ------------------------------------------------------------------ platser
    def list_places(self, include_inactive: bool = False) -> list[dict]:
        sql = "SELECT * FROM places" + ("" if include_inactive else " WHERE active = 1") + " ORDER BY name"
        return [dict(r) for r in self.conn.execute(sql)]

    def _refresh_place_geocodes(self, area: list[tuple[float, float, float]], apply_new: int | None) -> int:
        """Räknar om platsadresser (trip_geocode med källan 'place') för resor i berörda områden.

        ``area``: (lat, lon, radie) för platsens gamla och nya läge. Resor inom området matchas mot alla aktiva
        platser. ``apply_new``: plats-id vars tidigare resor ska få platsens adress (annars rörs bara resor som
        redan hade en platsadress). Användarens egna adresser ligger i trip_details och påverkas aldrig.
        Returnerar antal ändrade adresser.
        """
        from .geo import haversine_m, match_place

        if not area:
            return 0
        places = self.conn.execute("SELECT * FROM places WHERE active = 1").fetchall()
        existing = {(r["trip_id"], r["which"]): r for r in self.conn.execute("SELECT * FROM trip_geocode")}
        changed = 0
        rows = self.conn.execute(
            "SELECT id, start_lat, start_lon, end_lat, end_lon FROM trips WHERE status = 'closed'").fetchall()
        for t in rows:
            for which in ("start", "end"):
                lat, lon = t[f"{which}_lat"], t[f"{which}_lon"]
                if lat is None or not any(haversine_m(lat, lon, a, b) <= r for a, b, r in area):
                    continue
                cur = existing.get((t["id"], which))
                match = match_place(lat, lon, places)
                if match:
                    addr = f"{match['name']}, {match['address']}" if match.get("address") else match["name"]
                    if cur is not None and cur["source"] == "place":
                        if cur["address"] != addr:
                            self.conn.execute("UPDATE trip_geocode SET address = ?, created_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') "
                                              "WHERE trip_id = ? AND which = ?", (addr, t["id"], which))
                            changed += 1
                    elif apply_new is not None and match["id"] == apply_new:
                        self.conn.execute("INSERT OR REPLACE INTO trip_geocode (trip_id, which, address, source) "
                                          "VALUES (?, ?, ?, 'place')", (t["id"], which, addr))
                        changed += 1
                elif cur is not None and cur["source"] == "place":
                    # Ingen plats täcker längre punkten. Raden markeras som borttagen (i stället för DELETE) så att
                    # deltasynken ser ändringen; appen slår då upp adressen på nytt.
                    self.conn.execute("UPDATE trip_geocode SET address = '', source = 'removed', "
                                      "created_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE trip_id = ? AND which = ?",
                                      (t["id"], which))
                    changed += 1
        return changed

    def count_place_trips(self, lat: float, lon: float, radius_m: float) -> int:
        """Antal avslutade resor som börjar eller slutar inom radien (för "tidigare resor")."""
        from .geo import haversine_m
        n = 0
        for t in self.conn.execute("SELECT start_lat, start_lon, end_lat, end_lon FROM trips WHERE status = 'closed'"):
            if (t[0] is not None and haversine_m(t[0], t[1], lat, lon) <= radius_m) or \
               (t[2] is not None and haversine_m(t[2], t[3], lat, lon) <= radius_m):
                n += 1
        return n

    def save_place(self, data: dict, place_id: int | None = None, *, op_id=None, client_id=None,
                   apply_to_past: bool = False) -> dict:
        done = self._op_done(op_id)
        if done is not None:
            return done
        unknown = set(data) - set(PLACE_FIELDS)
        if unknown:
            raise ValidationError(f"okända fält: {', '.join(sorted(unknown))}")
        clean: dict[str, Any] = {}
        for k, v in data.items():
            if k in ("lat", "lon", "radius_m"):
                try:
                    clean[k] = float(v)
                except (TypeError, ValueError):
                    raise ValidationError(f"{k} måste vara ett tal") from None
            elif k == "active":
                clean[k] = 1 if v else 0
            else:
                clean[k] = _norm(k, v)
        if "lat" in clean and not -90 <= clean["lat"] <= 90 or "lon" in clean and not -180 <= clean["lon"] <= 180:
            raise ValidationError("ogiltig position")
        with transaction(self.conn):
            area: list[tuple[float, float, float]] = []
            if place_id is None:
                for req in ("name", "lat", "lon"):
                    if clean.get(req) in (None, ""):
                        raise ValidationError(f"{req} krävs")
                cols = ", ".join(clean)
                cur = self.conn.execute(f"INSERT INTO places ({cols}) VALUES ({', '.join('?' * len(clean))})",
                                        list(clean.values()))
                place_id = cur.lastrowid
                _audit(self.conn, "place", place_id, "created", None, clean.get("name"), None, None, client_id, op_id)
            else:
                cur_row = self.conn.execute("SELECT * FROM places WHERE id = ?", (place_id,)).fetchone()
                if cur_row is None:
                    raise NotFound("platsen finns inte")
                diff = {k: v for k, v in clean.items() if cur_row[k] != v}
                for k, v in diff.items():
                    _audit(self.conn, "place", place_id, k, cur_row[k], v, None, None, client_id, op_id)
                if diff:
                    sets = ", ".join(f"{k} = ?" for k in diff)
                    self.conn.execute(f"UPDATE places SET {sets} WHERE id = ?", list(diff.values()) + [place_id])
                # Platsadresser i det gamla området kan behöva räknas om (flytt, ny radie, namn, borttagning).
                if set(diff) & {"lat", "lon", "radius_m", "name", "address", "active"}:
                    area.append((cur_row["lat"], cur_row["lon"], cur_row["radius_m"]))
            row = dict(self.conn.execute("SELECT * FROM places WHERE id = ?", (place_id,)).fetchone())
            if row["active"] and (apply_to_past or area):
                area.append((row["lat"], row["lon"], row["radius_m"]))
            applied = self._refresh_place_geocodes(area, place_id if apply_to_past and row["active"] else None)
            if applied:
                _audit(self.conn, "place", place_id, "applied", None, str(applied), None,
                       "adresser för tidigare resor", client_id, op_id)
            result = {"status": "ok", "place": row, "applied": applied}
            self._op_store(op_id, result)
        return result

    # ------------------------------------------------------------------ sammanställning
    def _sum(self, trips: Iterable[dict]) -> dict:
        s = {"total_km": 0.0, "business_km": 0.0, "private_km": 0.0, "unclassified_km": 0.0,
             "trips": 0, "business_trips": 0, "private_trips": 0, "unclassified_trips": 0,
             "total_toll": 0.0, "business_toll": 0.0, "private_toll": 0.0, "unclassified_toll": 0.0}
        for t in trips:
            c = t["classification"]
            s["total_km"] += t["distance_km"]
            s[f"{c}_km"] += t["distance_km"]
            s["trips"] += 1
            s[f"{c}_trips"] += 1
            s["total_toll"] += t.get("toll_sek") or 0
            s[f"{c}_toll"] += t.get("toll_sek") or 0
        for k in list(s):
            if k.endswith("_km"):
                s[k] = round(s[k], 1)
            elif k.endswith("_toll"):
                s[k] = round(s[k], 2)
        return s

    def summary(self, year: int, month: int | None = None) -> dict:
        start, end = self.period_bounds(year, month)
        trips = self.list_trips(start, end, limit=100_000)
        result = {"year": year, "month": month, **self._sum(trips)}
        if month is None:
            months = []
            for m in range(1, 13):
                ms, me = self.period_bounds(year, m)
                months.append({"month": m, **self._sum(t for t in trips if ms <= t["start_ts"] < me)})
            result["months"] = months
            odo = {r["kind"]: r for r in self.list_odometer(year) if r["kind"] != "other"}
            ys, ye = odo.get("year_start"), odo.get("year_end")
            result["odometer"] = {
                "year_start": ys["value_km"] if ys else None,
                "year_end": ye["value_km"] if ye else None,
                "odometer_km": round(ye["value_km"] - ys["value_km"], 1) if ys and ye else None,
                "gps_km": result["total_km"],
                "difference_km": round(ye["value_km"] - ys["value_km"] - result["total_km"], 1) if ys and ye else None,
            }
        result["unclassified_total"] = self.conn.execute(
            """SELECT COUNT(*) FROM trips t LEFT JOIN trip_details d ON d.trip_id = t.id
               WHERE t.status = 'closed' AND COALESCE(d.classification, 'unclassified') = 'unclassified'"""
        ).fetchone()[0]
        return result

    # ------------------------------------------------------------------ påminnelser
    def reminders(self, today: date | None = None) -> dict:
        """Det som saknas för en komplett körjournal: oklassade resor i avslutade månader och
        mätarställningar vid årsskiftet. Telefonen visar påminnelser utifrån detta."""
        today = today or datetime.now(self.tz).date()
        month_start = datetime.combine(today.replace(day=1), time(0), self.tz)
        rows = self.conn.execute(
            f"""SELECT t.start_ts FROM trips t LEFT JOIN trip_details d ON d.trip_id = t.id
                WHERE t.status = 'closed' AND COALESCE(d.classification, 'unclassified') = 'unclassified'
                  AND t.start_ts < ? AND NOT EXISTS (SELECT 1 FROM trip_merges m WHERE m.trip_id = t.id
                  AND m.removed_at IS NULL)""", (iso(month_start),)).fetchall()
        months: dict[tuple[int, int], int] = {}
        for (ts,) in rows:
            d = self.local(ts)
            months[(d.year, d.month)] = months.get((d.year, d.month), 0) + 1
        unclassified = [{"year": y, "month": m, "count": n} for (y, m), n in sorted(months.items())]

        have = {(r["year"], r["kind"]) for r in self.conn.execute(
            "SELECT year, kind FROM odometer_readings WHERE kind IN ('year_start', 'year_end')")}

        def has_trips(year: int) -> bool:
            a, b = self.period_bounds(year)
            return self.conn.execute("SELECT 1 FROM trips WHERE start_ts >= ? AND start_ts < ? LIMIT 1",
                                     (a, b)).fetchone() is not None

        missing = []
        if has_trips(today.year - 1) and (today.year - 1, "year_end") not in have:
            missing.append({"year": today.year - 1, "kind": "year_end"})
        if has_trips(today.year) and (today.year, "year_start") not in have:
            missing.append({"year": today.year, "kind": "year_start"})
        return {
            "today": today.isoformat(),
            "unclassified": unclassified,
            "unclassified_total": sum(u["count"] for u in unclassified),
            "odometer_missing": missing,
            # Sista dagarna i december: läs av mätaren vid årsskiftet.
            "year_change": today.month == 12 and today.day >= 28,
        }

    # ------------------------------------------------------------------ synk till appen
    _CHANGED_AT = """MAX(COALESCE(t.closed_at, ''), COALESCE(t.last_ts, ''), COALESCE(t.created_at, ''),
                         COALESCE(d.updated_at, ''), COALESCE(gs.created_at, ''), COALESCE(ge.created_at, ''),
                         COALESCE((SELECT MAX(MAX(m.created_at, COALESCE(m.removed_at, ''))) FROM trip_merges m
                                   WHERE m.trip_id = t.id OR m.merged_into = t.id), ''),
                         COALESCE((SELECT checked_at FROM toll_trips tt WHERE tt.trip_id = t.id), ''),
                         COALESCE((SELECT MAX(tp.updated_at) FROM toll_passages tp WHERE tp.trip_id = t.id), ''))"""

    def sync_changes(self, since: str | None = None, audit_after: int = 0, overlap_s: float = 120) -> dict:
        """Allt appen behöver för en komplett lokal kopia, inkrementellt.

        ``since`` är markören från förra synken. Två minuters överlapp används eftersom
        GPS-tid (last_ts) och serverns klocka kan skilja något; dubbletter är ofarliga.
        """
        from datetime import timedelta, timezone
        from .suggest import suggestions

        now = datetime.now(timezone.utc)
        cursor = iso(now)
        sql = self._TRIP_SQL
        args: list = []
        if since:
            try:
                since_dt = parse_ts(since) - timedelta(seconds=overlap_s)
            except ValueError:
                since_dt = None
            if since_dt is not None:
                sql += f" WHERE {self._CHANGED_AT} > ?"
                args.append(iso(since_dt))
        rows = self.conn.execute(sql + " ORDER BY t.start_ts", args).fetchall()
        audit = [dict(r) for r in self.conn.execute(
            "SELECT * FROM audit_log WHERE id > ? ORDER BY id", (int(audit_after or 0),))]
        return {
            "cursor": cursor,
            "full": not since,
            "trips": self._merge_view([self._trip_dict(r) for r in rows]),
            "audit": audit,
            "audit_cursor": audit[-1]["id"] if audit else int(audit_after or 0),
            # Alla resor som finns på servern: appen tar bort lokala kopior av resor som inte finns här.
            "trip_ids": [r[0] for r in self.conn.execute("SELECT id FROM trips")],
            # Förslag för alla oklassade resor, alltid kompletta (de ändras när andra resor klassas).
            "suggestions": {str(k): v for k, v in suggestions(self.conn).items()},
            "odometer": self.list_odometer(),
            "vehicle": self.get_vehicle(),
            "places": self.list_places(),
        }

    def audit_entries(self, start: str | None = None, end: str | None = None) -> list[dict]:
        sql = "SELECT * FROM audit_log"
        args: list = []
        if start and end:
            sql += " WHERE ts >= ? AND ts < ?"
            args = [start, end]
        return [dict(r) for r in self.conn.execute(sql + " ORDER BY id", args)]
