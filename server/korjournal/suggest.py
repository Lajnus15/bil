"""Förslag på klassificering för oklassade resor, utifrån hur liknande resor har klassats tidigare.

En tidigare resa är *liknande* när den gick mellan samma ställen (samma sparade plats, eller start
och slut inom 250 m), åt samma håll eller tillbaka. Nyare resor väger tyngre (halveringstid 90 dagar)
och resor på samma sorts dag (vardag/helg) väger dubbelt. Ett förslag ges bara när minst två
liknande resor finns och minst 75 % av vikten pekar åt samma håll.

Saknas historik men resan slutar på en kundplats med förvald kund blir förslaget en tjänsteresa
dit. Förslaget ändrar aldrig något själv – användaren godkänner det med ett tryck.
"""

from __future__ import annotations

import sqlite3
from datetime import datetime

from .db import parse_ts
from .geo import haversine_m

MATCH_RADIUS_M = 250.0
HALF_LIFE_DAYS = 90.0
REVERSE_WEIGHT = 0.7
OTHER_DAYTYPE_WEIGHT = 0.5
MIN_TRIPS = 2
MIN_SHARE = 0.75
HISTORY_DAYS = 730

_HISTORY_SQL = """
    SELECT t.id, t.start_ts, t.start_lat, t.start_lon, t.end_lat, t.end_lon, t.start_place_id, t.end_place_id,
           d.classification, d.purpose, d.customer, d.visit_address
    FROM trips t JOIN trip_details d ON d.trip_id = t.id
    WHERE t.status = 'closed' AND d.classification IN ('business', 'private') AND t.start_ts >= ?
      AND NOT EXISTS (SELECT 1 FROM trip_merges m WHERE m.trip_id = t.id AND m.removed_at IS NULL)
"""

_TARGET_SQL = """
    SELECT t.id, t.start_ts, t.start_lat, t.start_lon, t.end_lat, t.end_lon, t.start_place_id, t.end_place_id,
           pe.kind AS end_kind, pe.name AS end_name, pe.address AS end_address,
           pe.default_customer, pe.default_purpose
    FROM trips t LEFT JOIN trip_details d ON d.trip_id = t.id
    LEFT JOIN places pe ON pe.id = t.end_place_id AND pe.active = 1
    WHERE t.status = 'closed' AND COALESCE(d.classification, 'unclassified') = 'unclassified'
      AND NOT EXISTS (SELECT 1 FROM trip_merges m WHERE m.trip_id = t.id AND m.removed_at IS NULL)
"""


def _same(place_a, lat_a, lon_a, place_b, lat_b, lon_b) -> bool:
    if place_a is not None and place_a == place_b:
        return True
    if None in (lat_a, lon_a, lat_b, lon_b):
        return False
    return haversine_m(lat_a, lon_a, lat_b, lon_b) <= MATCH_RADIUS_M


def _weekend(ts: str) -> bool:
    return parse_ts(ts).weekday() >= 5


class Suggester:
    def __init__(self, conn: sqlite3.Connection, now: datetime | None = None):
        from datetime import timedelta, timezone
        self.conn = conn
        self.now = now or datetime.now(timezone.utc)
        since = (self.now - timedelta(days=HISTORY_DAYS)).strftime("%Y-%m-%dT%H:%M:%S")
        self.history = [dict(r) for r in conn.execute(_HISTORY_SQL, (since,))]

    def for_trip(self, t: dict) -> dict | None:
        if t.get("end_lat") is None:
            return None
        weekend = _weekend(t["start_ts"])
        votes: dict[str, float] = {}
        details: dict[tuple, float] = {}
        matched: list[tuple[dict, float]] = []
        for h in self.history:
            if h["id"] == t["id"]:
                continue
            fwd = (_same(t["start_place_id"], t["start_lat"], t["start_lon"], h["start_place_id"], h["start_lat"], h["start_lon"])
                   and _same(t["end_place_id"], t["end_lat"], t["end_lon"], h["end_place_id"], h["end_lat"], h["end_lon"]))
            rev = not fwd and (
                _same(t["start_place_id"], t["start_lat"], t["start_lon"], h["end_place_id"], h["end_lat"], h["end_lon"])
                and _same(t["end_place_id"], t["end_lat"], t["end_lon"], h["start_place_id"], h["start_lat"], h["start_lon"]))
            if not (fwd or rev):
                continue
            age = max(0.0, (self.now - parse_ts(h["start_ts"])).total_seconds() / 86400)
            w = 0.5 ** (age / HALF_LIFE_DAYS) * (1.0 if fwd else REVERSE_WEIGHT)
            if _weekend(h["start_ts"]) != weekend:
                w *= OTHER_DAYTYPE_WEIGHT
            votes[h["classification"]] = votes.get(h["classification"], 0.0) + w
            matched.append((h, w))
            if h["classification"] == "business" and fwd:
                key = (h["purpose"] or None, h["customer"] or None, h["visit_address"] or None)
                details[key] = details.get(key, 0.0) + w

        if len(matched) >= MIN_TRIPS:
            total = sum(votes.values())
            best = max(votes, key=votes.get)
            share = votes[best] / total if total > 0 else 0
            if share >= MIN_SHARE:
                same = sum(1 for h, _ in matched if h["classification"] == best)
                out = {"classification": best, "purpose": None, "customer": None, "visit_address": None,
                       "confidence": round(share, 2),
                       "basis": f"{same} av {len(matched)} liknande resor var "
                                + ("tjänsteresor" if best == "business" else "privata")}
                if best == "business" and details:
                    key = max(details, key=details.get)
                    if details[key] / sum(details.values()) >= 0.5:
                        out["purpose"], out["customer"], out["visit_address"] = key
                if best == "business" and not out["customer"] and t.get("default_customer"):
                    out["customer"] = t["default_customer"]
                    out["purpose"] = out["purpose"] or t.get("default_purpose")
                return out

        if t.get("end_kind") == "customer" and t.get("default_customer"):
            return {"classification": "business", "purpose": t.get("default_purpose") or None,
                    "customer": t["default_customer"], "visit_address": t.get("end_address") or None,
                    "confidence": None, "basis": f"Slutade vid kundplatsen {t['end_name']}"}
        return None

    def all(self, trip_ids: list[int] | None = None) -> dict[int, dict]:
        """Förslag för oklassade, avslutade resor (alla, eller de angivna)."""
        sql, args = _TARGET_SQL, []
        if trip_ids is not None:
            if not trip_ids:
                return {}
            sql += f" AND t.id IN ({','.join('?' * len(trip_ids))})"
            args = list(trip_ids)
        out = {}
        for r in self.conn.execute(sql, args):
            s = self.for_trip(dict(r))
            if s is not None:
                out[r["id"]] = s
        return out


def suggestions(conn: sqlite3.Connection, trip_ids: list[int] | None = None) -> dict[int, dict]:
    return Suggester(conn).all(trip_ids)

