"""Trängselskatt i Stockholm och Göteborg, framräknad ur resornas GPS-punkter.

* Passager: rutten jämförs med betalstationernas lägen (``tolls_data.json``, från OpenStreetMap).
  En passage räknas när ett GPS-segment går nära stationen i ungefär vägens riktning (så att en gata
  som korsar under en motorväg med betalstation inte räknas).
* Belopp: Transportstyrelsens taxor efter klockslag (Stockholm: hög- och lågsäsong, egen taxa för
  Essingeleden). Ingen skatt på helger, helgdagar, vissa dagar före helgdag och i juli
  (Stockholm: utom de fem första vardagarna).
* Göteborg: flerpassageregeln (flera passager inom 60 minuter beskattas en gång, med det högsta
  beloppet) och Backaundantaget (stationerna vid Backa beskattas bara vid genomfart, dvs. om en
  kontrollpunkt passeras inom 30 minuter före eller efter).
* Dagsmax per stad (Stockholm 135/105 kr, Göteborg 60 kr) fördelas på passagerna i tidsordning,
  även över flera resor samma dag.

Beräkningen är en uppskattning; Transportstyrelsens beslut gäller. Taxorna ligger i datafilen och
kan bytas utan kodändring (``tolls_file`` i konfigurationen).
"""

from __future__ import annotations

import json
import logging
import math
import re
import sqlite3
from dataclasses import dataclass
from datetime import date, datetime, timedelta
from functools import lru_cache
from importlib import resources
from pathlib import Path
from zoneinfo import ZoneInfo

from .db import iso, parse_ts, transaction

log = logging.getLogger("korjournal.tolls")

PASS_RADIUS_M = 30.0        # GPS-segmentet måste gå så här nära stationen
GAP_RADIUS_M = 60.0         # ... eller så här nära över ett GPS-bortfall (t.ex. tunnel)
MAX_ANGLE_DEG = 50.0        # största vinkel mellan färdriktning och väg
SAME_PASSAGE_S = 120        # träffar i samma stad inom så här kort tid är en och samma passage

CITY_LABEL = {"stockholm": "Stockholm", "goteborg": "Göteborg"}


# ------------------------------------------------------------------ data
@lru_cache(maxsize=4)
def load_data(path: str = "") -> dict:
    if path and Path(path).is_file():
        return json.loads(Path(path).read_text(encoding="utf-8"))
    return json.loads(resources.files("korjournal").joinpath("tolls_data.json").read_text(encoding="utf-8"))


# ------------------------------------------------------------------ kalender
def easter(year: int) -> date:
    """Påskdagen (gregoriansk, anonym algoritm)."""
    a = year % 19
    b, c = divmod(year, 100)
    d, e = divmod(b, 4)
    f = (b + 8) // 25
    g = (b - f + 1) // 3
    h = (19 * a + b - d - g + 15) % 30
    i, k = divmod(c, 4)
    l = (32 + 2 * e + 2 * i - h - k) % 7
    m = (a + 11 * h + 22 * l) // 451
    month, day = divmod(h + l - 7 * m + 114, 31)
    return date(year, month, day + 1)


def _weekday_between(year: int, month: int, first: int, weekday: int) -> date:
    d = date(year, month, first)
    return d + timedelta(days=(weekday - d.weekday()) % 7)


def midsommarafton(year: int) -> date:
    return _weekday_between(year, 6, 19, 4)                    # fredag 19–25 juni


def alla_helgons_dag(year: int) -> date:
    return _weekday_between(year, 10, 31, 5)                   # lördag 31 okt–6 nov


@lru_cache(maxsize=64)
def free_days(city: str, year: int) -> frozenset[date]:
    """Skattefria vardagar utöver helger och juli, enligt Transportstyrelsens listor."""
    e = easter(year)
    ms, ah = midsommarafton(year), alla_helgons_dag(year)
    d = date
    common = {d(year, 1, 1), d(year, 1, 5), d(year, 1, 6), e - timedelta(2), e - timedelta(1), e, e + timedelta(1),
              d(year, 5, 1), e + timedelta(39), d(year, 6, 6), ms, ah, d(year, 12, 24), d(year, 12, 25),
              d(year, 12, 26), d(year, 12, 31)}
    if city == "goteborg":
        # Även dagen före varje helgdag.
        common |= {e - timedelta(3), d(year, 4, 30), e + timedelta(38), d(year, 6, 5), ah - timedelta(1)}
    return frozenset(common)


def is_free_day(city: str, day: date) -> bool:
    if day.weekday() >= 5 or day in free_days(city, day.year):
        return True
    if day.month == 7:
        if city == "stockholm":
            # De fem första vardagarna i juli beskattas.
            weekdays = sum(1 for n in range(1, day.day + 1) if date(day.year, 7, n).weekday() < 5)
            return weekdays > 5
        return True
    return False


def stockholm_high_season(day: date) -> bool:
    if date(day.year, 3, 1) <= day < midsommarafton(day.year):
        return True
    return date(day.year, 8, 15) <= day <= date(day.year, 11, 30)


# ------------------------------------------------------------------ taxor
def rate(data: dict, city: str, kind: str, local: datetime) -> float:
    """Taxan vid ett klockslag (0 utanför skattetiderna och på skattefria dagar)."""
    if is_free_day(city, local.date()):
        return 0.0
    rules = data["cities"][city]
    table = rules["rates"].get(kind) or rules["rates"]["inner"]
    col = 1 if city != "stockholm" or stockholm_high_season(local.date()) else 2
    hm = local.strftime("%H:%M")
    amount = 0.0
    for row in table:
        if hm >= row[0]:
            amount = float(row[min(col, len(row) - 1)])
    return amount


def day_max(data: dict, city: str, day: date) -> float:
    m = data["cities"][city]["day_max"]
    if isinstance(m, dict):
        return float(m["high"] if city != "stockholm" or stockholm_high_season(day) else m["low"])
    return float(m)


# ------------------------------------------------------------------ passager
def _xy(lat0: float):
    k = math.cos(math.radians(lat0))
    def f(lat: float, lon: float) -> tuple[float, float]:
        return math.radians(lon) * k * 6_371_008.8, math.radians(lat) * 6_371_008.8
    return f


def _angle(a: float, b: float) -> float:
    return abs((a - b + 180) % 360 - 180)


@dataclass
class Hit:
    station: dict
    ts: datetime
    dist: float


def find_passages(points: list, stations: list[dict]) -> list[Hit]:
    """Passager av betalstationer längs en följd GPS-punkter (ts, lat, lon, after_gap)."""
    if len(points) < 2 or not stations:
        return []
    lats = [p["lat"] for p in points]
    lons = [p["lon"] for p in points]
    pad = 0.002
    cands = [s for s in stations if min(lats) - pad <= s["lat"] <= max(lats) + pad
             and min(lons) - pad <= s["lon"] <= max(lons) + pad]
    if not cands:
        return []
    xy = _xy(sum(lats) / len(lats))
    sxy = [(s, *xy(s["lat"], s["lon"])) for s in cands]
    hits: list[Hit] = []
    prev = points[0]
    px, py = xy(prev["lat"], prev["lon"])
    for p in points[1:]:
        qx, qy = xy(p["lat"], p["lon"])
        dx, dy = qx - px, qy - py
        seg = math.hypot(dx, dy)
        if seg >= 3:
            gap = bool(p["after_gap"])
            radius = GAP_RADIUS_M if gap else PASS_RADIUS_M
            heading = math.degrees(math.atan2(dx, dy)) % 360
            for s, sx, sy in sxy:
                if not (min(px, qx) - radius <= sx <= max(px, qx) + radius
                        and min(py, qy) - radius <= sy <= max(py, qy) + radius):
                    continue
                t = max(0.0, min(1.0, ((sx - px) * dx + (sy - py) * dy) / (seg * seg)))
                d = math.hypot(sx - (px + t * dx), sy - (py + t * dy))
                if d > radius:
                    continue
                b = s.get("bearing")
                if b is not None and not gap:
                    diff = _angle(heading, b)
                    if not s.get("oneway"):
                        diff = min(diff, 180 - diff)
                    if diff > MAX_ANGLE_DEG:
                        continue
                t0, t1 = parse_ts(prev["ts"]), parse_ts(p["ts"])
                hits.append(Hit(s, t0 + (t1 - t0) * t, d))
        prev, px, py = p, qx, qy
    # Samma passage kan ge träffar på flera noder (körfält, båda riktningarna): slå ihop.
    hits.sort(key=lambda h: h.ts)
    out: list[Hit] = []
    for h in hits:
        last = out[-1] if out else None
        if last and last.station["city"] == h.station["city"] and (h.ts - last.ts).total_seconds() <= SAME_PASSAGE_S \
                and (last.station["kind"] == "control") == (h.station["kind"] == "control"):
            # Närmaste station vinner, men en Backastation (oftast skattefri) ersätter aldrig en vanlig.
            backa_swap = (last.station["kind"] == "backa") != (h.station["kind"] == "backa")
            if (h.station["kind"] != "backa" if backa_swap else h.dist < last.dist) and h.station["kind"] != "control":
                # Behåll den närmaste stationen men den första tiden.
                out[-1] = Hit(h.station, last.ts, h.dist)
            continue
        out.append(h)
    return out


# ------------------------------------------------------------------ betalstationer från OpenStreetMap
BBOX = {"stockholm": (59.20, 17.80, 59.45, 18.20), "goteborg": (57.60, 11.80, 57.80, 12.10)}
# Essingeleden (E4 mellan Stora Essingen och Kristineberg) har egen taxa, liksom på-/avfarterna där.
ESSINGE_BOX = (59.312, 17.975, 59.345, 18.015)
# Backaundantaget: betalstationerna 17–21 beskattas bara vid genomfart, dvs. om en kontrollpunkt (K1–K7)
# passeras inom 30 minuter före eller efter.
BACKA_REFS = {"17", "18", "19", "20", "21"}
# Transportstyrelsens namn på betalstationerna (OpenStreetMap har ibland gatunamnet).
OFFICIAL = {
    "stockholm": {"1": "Danvikstull", "2": "Skansbron", "3": "Skanstullsbron", "4": "Johanneshovsbron",
                  "5": "Liljeholmsbron", "6": "Stora Essingen", "7": "Lilla Essingen",
                  "8": "Trafikplats Fredhäll/Drottningholmsvägen", "9": "Trafikplats Kristineberg",
                  "10": "Ekelundsbron", "11": "Klarastrandsleden", "12": "Tomtebodavägen", "14": "Trafikplats Norrtull",
                  "21": "Trafikplats Ekhagen", "22": "Trafikplats Frescati", "23": "Trafikplats Universitetet",
                  "24": "Trafikplats Roslagstull", "25": "Värtan", "26": "Ropsten", "27": "Hagastaden"},
    "goteborg": {"1": "Fridkullagatan", "2": "Gibraltargatan", "3": "Doktor Allards Gata", "4": "Ehrenströmsgatan",
                 "5": "Dag Hammarskjöldsleden", "6": "Margretebergsgatan", "7": "Fjällgatan/Jungmansgatan",
                 "8": "Stigbergsliden", "9": "E45 Oscarsleden", "10": "Emigrantvägen", "11": "Älvsborgsbron",
                 "12": "Lindholmsallén", "13": "Karlavagnsgatan västra", "14": "Polstjärnegatan",
                 "15": "Karlavagnsgatan östra", "16": "Hjalmar Brantingsgatan", "17": "Södra Tagenevägen",
                 "18": "Skälltorpsvägen", "19": "Backadalen", "20": "Tingstadsmotet avfart E6", "21": "Tingstadsvägen",
                 "22": "Ringömotet", "23": "Salsmästaregatan", "24": "Marieholmsgatan", "25": "E45 Marieholmsleden",
                 "26": "Partihandelsgatan", "27": "E20 Alingsåsleden", "28": "Olskroksmotet avfart E20",
                 "29": "Olskroksmotet påfart E6", "30": "Redbergsvägen", "31": "Willinsbron", "32": "Örgrytevägen",
                 "33": "E6/E20 Kungsbackaleden", "34": "Sankt Sigfridsgatan", "36": "Mölndalsvägen",
                 "37": "Marieholmstunneln avfart E6 norr", "38": "Marieholmstunneln påfart E6 norr"},
}
# Stationer som finns i OpenStreetMap men inte i Transportstyrelsens lista över betalstationer.
SKIP = {("stockholm", "13")}
OVERPASS = ("https://overpass-api.de/api/interpreter", "https://overpass.private.coffee/api/interpreter",
            "https://overpass.kumi.systems/api/interpreter")


def overpass_query() -> str:
    parts = []
    for b in BBOX.values():
        bb = ",".join(str(v) for v in b)
        parts += [f'node["highway"="toll_gantry"]({bb});', f'node["barrier"="toll_booth"]({bb});']
    return f'[out:json][timeout:150];({"".join(parts)})->.g;.g out body;way(bn.g)["highway"];out body geom;'


def _in(box, lat, lon) -> bool:
    return box[0] <= lat <= box[2] and box[1] <= lon <= box[3]


def _way_index(w: dict, n: dict) -> int | None:
    if "nodes" in w and n["id"] in w["nodes"]:
        return w["nodes"].index(n["id"])
    for i, g in enumerate(w.get("geometry") or []):
        if abs(g["lat"] - n["lat"]) < 2e-7 and abs(g["lon"] - n["lon"]) < 2e-7:
            return i
    return None


def stations_from_osm(osm: dict) -> list[dict]:
    """Betalstationer (en per nod i OpenStreetMap) med stad, nummer, typ och vägens riktning vid stationen."""
    nodes = [e for e in osm.get("elements", []) if e["type"] == "node"]
    ways = [e for e in osm.get("elements", []) if e["type"] == "way"]
    out = []
    for n in nodes:
        city = next((c for c, b in BBOX.items() if _in(b, n["lat"], n["lon"])), None)
        tags = n.get("tags", {})
        ref = (tags.get("ref") or "").strip()
        num = re.match(r"[Kk]?\d+", ref)
        num = num.group(0).upper() if num else ""
        if city is None or not num or (city, num) in SKIP:
            continue
        bearing, oneway, way_tags, best = None, False, {}, None
        for w in ways:
            i = _way_index(w, n)
            if i is None:
                continue
            g = w["geometry"]
            inner = 0 < i < len(g) - 1
            if best is not None and (best or not inner):
                continue
            a, b = g[max(0, i - 1)], g[min(len(g) - 1, i + 1)]
            dx = math.radians(b["lon"] - a["lon"]) * math.cos(math.radians(n["lat"]))
            dy = math.radians(b["lat"] - a["lat"])
            if dx == 0 and dy == 0:
                continue
            best, way_tags = inner, w.get("tags", {})
            bearing = round(math.degrees(math.atan2(dx, dy)) % 360, 1)
            ow = way_tags.get("oneway")
            if ow == "-1":
                bearing = round((bearing + 180) % 360, 1)
            oneway = ow in ("yes", "-1") or (ow != "no" and (way_tags.get("highway") in ("motorway", "motorway_link")
                                                            or way_tags.get("junction") == "roundabout"))
        name = OFFICIAL.get(city, {}).get(num) or (
            tags.get("branch") or tags.get("name") or way_tags.get("name") or f"Betalstation {num}").strip()
        if num.startswith("K"):
            name = f"Kontrollpunkt {num}"
        kind = "inner"
        if num.startswith("K"):
            kind = "control"
        elif city == "goteborg" and num in BACKA_REFS:
            kind = "backa"
        elif city == "stockholm" and _in(ESSINGE_BOX, n["lat"], n["lon"]) and (
                "E4" in way_tags.get("ref", "") or way_tags.get("highway") in ("motorway", "motorway_link")):
            kind = "essinge"
        out.append({"city": city, "ref": num, "name": name, "kind": kind, "lat": round(n["lat"], 7),
                    "lon": round(n["lon"], 7), "bearing": bearing, "oneway": oneway})
    out.sort(key=lambda s: (s["city"], int(s["ref"].lstrip("K")) + (1000 if s["ref"].startswith("K") else 0),
                            s["lat"], s["lon"]))
    return out


def fetch_osm_stations(timeout: float = 120) -> list[dict]:
    import urllib.parse
    import urllib.request
    body = urllib.parse.urlencode({"data": overpass_query()}).encode()
    last: Exception | None = None
    for url in OVERPASS:
        try:
            req = urllib.request.Request(url, data=body, headers={"User-Agent": "korjournal"})
            with urllib.request.urlopen(req, timeout=timeout) as r:  # noqa: S310 – fasta https-adresser
                st = stations_from_osm(json.loads(r.read().decode("utf-8")))
            if st:
                return st
        except Exception as e:  # noqa: BLE001 – prova nästa server
            last = e
    raise RuntimeError(f"Kunde inte hämta betalstationer: {last}")


def _version(data: dict, stations: list[dict]) -> int:
    import zlib
    key = json.dumps([data.get("version", 1), data["cities"],
                      [(s["city"], s["name"], s["kind"], s["lat"], s["lon"], s.get("bearing"), s.get("oneway")) for s in stations]],
                     sort_keys=True, ensure_ascii=False)
    return zlib.crc32(key.encode())


# ------------------------------------------------------------------ beräkning per dag
def charge_day(data: dict, city: str, day: date, passages: list[dict], tz: ZoneInfo) -> list[dict]:
    """Belopp och uttag för en stads passager under en dag (i tidsordning).
    Varje passage: {"ts", "kind"}. Returnerar {"amount", "charged", "note"} i samma ordning."""
    rules = data["cities"][city]
    out = [{"amount": 0.0, "charged": 0.0, "note": None} for _ in passages]
    times = [parse_ts(p["ts"]) for p in passages]
    free = is_free_day(city, day)
    backa_win = rules.get("backa_window_min")
    controls = [t for t, p in zip(times, passages) if p["kind"] == "control"]
    for i, p in enumerate(passages):
        if p["kind"] == "control":
            out[i]["note"] = "kontrollpunkt"
            continue
        if free:
            out[i]["note"] = "skattefri dag"
            continue
        if p["kind"] == "backa" and backa_win is not None:
            if not any(abs((c - times[i]).total_seconds()) <= backa_win * 60 for c in controls):
                out[i]["note"] = "Backaundantaget"
                continue
        out[i]["amount"] = rate(data, city, p["kind"], times[i].astimezone(tz))
        if out[i]["amount"] == 0:
            out[i]["note"] = "utanför skattetid"
    # Flerpassageregeln: inom fönstret tas bara det högsta beloppet ut.
    win = rules.get("multi_passage_min") or 0
    charged = [o["amount"] for o in out]
    if win:
        idx = [i for i, o in enumerate(out) if o["amount"] > 0]
        k = 0
        while k < len(idx):
            start = times[idx[k]]
            group = [i for i in idx[k:] if (times[i] - start).total_seconds() < win * 60]
            best = max(group, key=lambda i: out[i]["amount"])
            for i in group:
                if i != best:
                    charged[i] = 0.0
                    out[i]["note"] = "flerpassageregeln"
            k += len(group)
    cap = day_max(data, city, day)
    total = 0.0
    for i, o in enumerate(out):
        c = max(0.0, min(charged[i], cap - total))
        if c < charged[i]:
            o["note"] = "dagsmax"
        o["charged"] = c
        total += c
    return out


# ------------------------------------------------------------------ databas
def _trip_points(conn: sqlite3.Connection, trip: sqlite3.Row) -> list:
    return conn.execute(
        """SELECT ts, lat, lon, after_gap FROM gps_points WHERE ts >= ? AND ts <= ? AND synthetic = 0
           ORDER BY ts""", (trip["start_ts"], trip["e"] or trip["start_ts"])).fetchall()


def process_pending(conn: sqlite3.Connection, tz: str = "Europe/Stockholm", data: dict | None = None,
                    limit: int = 200) -> int:
    """Söker igenom avslutade resor som inte sökts igenom (eller med äldre stationsdata) och räknar
    om skatten för de dagar som berörs. Returnerar antal genomsökta resor."""
    data = data or load_data()
    zone = ZoneInfo(tz)
    stations = data.get("stations") or []
    if not stations:
        return 0
    version = _version(data, stations)
    rows = conn.execute(
        """SELECT t.id, t.start_ts, COALESCE(t.end_ts, t.last_ts) AS e FROM trips t
           LEFT JOIN toll_trips tt ON tt.trip_id = t.id
           WHERE t.status = 'closed' AND (tt.trip_id IS NULL OR tt.version <> ?)
           ORDER BY t.start_ts LIMIT ?""", (version, limit)).fetchall()
    if not rows:
        return 0
    days: set[tuple[str, str]] = set()
    for trip in rows:
        hits = find_passages(_trip_points(conn, trip), stations)
        with transaction(conn):
            for city, day in conn.execute("SELECT DISTINCT city, day FROM toll_passages WHERE trip_id = ?",
                                          (trip["id"],)).fetchall():
                days.add((city, day))
            conn.execute("DELETE FROM toll_passages WHERE trip_id = ?", (trip["id"],))
            for h in hits:
                day = h.ts.astimezone(zone).date().isoformat()
                days.add((h.station["city"], day))
                conn.execute(
                    """INSERT INTO toll_passages (trip_id, city, station, kind, ts, day, lat, lon)
                       VALUES (?, ?, ?, ?, ?, ?, ?, ?)""",
                    (trip["id"], h.station["city"], h.station["name"], h.station["kind"], iso(h.ts), day,
                     h.station["lat"], h.station["lon"]))
            conn.execute("INSERT OR REPLACE INTO toll_trips (trip_id, version, checked_at) VALUES (?, ?, ?)",
                         (trip["id"], version, iso(datetime.now(zone))))
    for city, day in sorted(days):
        recompute_day(conn, city, day, tz, data)
    return len(rows)


def recompute_day(conn: sqlite3.Connection, city: str, day: str, tz: str, data: dict) -> None:
    rows = conn.execute("SELECT * FROM toll_passages WHERE city = ? AND day = ? ORDER BY ts, id",
                        (city, day)).fetchall()
    if not rows or city not in data["cities"]:
        return
    res = charge_day(data, city, date.fromisoformat(day),
                     [{"ts": r["ts"], "kind": r["kind"]} for r in rows], ZoneInfo(tz))
    now = iso(datetime.now(ZoneInfo(tz)))
    with transaction(conn):
        for r, o in zip(rows, res):
            if (r["amount"], r["charged"], r["note"]) != (o["amount"], o["charged"], o["note"]):
                conn.execute("UPDATE toll_passages SET amount = ?, charged = ?, note = ?, updated_at = ? WHERE id = ?",
                             (o["amount"], o["charged"], o["note"], now, r["id"]))


def trip_passages(conn: sqlite3.Connection, trip_ids: list[int]) -> list[dict]:
    """Passager för visning (kontrollpunkter utelämnas)."""
    if not trip_ids:
        return []
    q = ",".join("?" * len(trip_ids))
    out = []
    for r in conn.execute(f"SELECT * FROM toll_passages WHERE trip_id IN ({q}) ORDER BY ts", trip_ids):
        if r["kind"] == "control":
            continue
        out.append({"ts": r["ts"], "city": r["city"], "city_label": CITY_LABEL.get(r["city"], r["city"]),
                    "station": r["station"], "lat": r["lat"], "lon": r["lon"], "amount": r["amount"],
                    "charged": r["charged"], "note": r["note"]})
    return out


def write_data_file(path: Path, data: dict, stations: list[dict]) -> None:
    """Skriver datafilen läsbart: en rad per taxa och per station."""
    lines = ["{", f' "version": {data.get("version", 1)},', f' "source": {json.dumps(data.get("source", ""), ensure_ascii=False)},',
             ' "cities": {']
    cities = list(data["cities"].items())
    for ci, (city, rules) in enumerate(cities):
        lines.append(f'  "{city}": {{')
        lines += [f'   "{k}": {json.dumps(v, ensure_ascii=False)},' for k, v in rules.items() if k != "rates"]
        lines.append('   "rates": {')
        rates = list(rules["rates"].items())
        for ri, (kind, rows) in enumerate(rates):
            lines += [f'    "{kind}": [', ",\n".join("     " + json.dumps(r) for r in rows), "    ]" + ("," if ri < len(rates) - 1 else "")]
        lines += ["   }", "  }" + ("," if ci < len(cities) - 1 else "")]
    lines += [" },", ' "stations": [', ",\n".join("  " + json.dumps(s, ensure_ascii=False) for s in stations), " ]", "}"]
    text = "\n".join(lines) + "\n"
    assert json.loads(text)["stations"] == stations
    path.write_text(text, encoding="utf-8")


def main(argv: list[str] | None = None) -> int:
    """Uppdaterar betalstationerna i datafilen från OpenStreetMap (för utvecklare):
    ``python -m korjournal.tolls [osm.json]`` – utan fil hämtas data från Overpass."""
    import sys
    args = sys.argv[1:] if argv is None else argv
    osm = json.loads(Path(args[0]).read_text(encoding="utf-8")) if args else None
    stations = stations_from_osm(osm) if osm else fetch_osm_stations()
    path = Path(__file__).with_name("tolls_data.json")
    data = json.loads(path.read_text(encoding="utf-8"))
    if [s for s in stations] != data.get("stations"):
        data["version"] = int(data.get("version", 1)) + 1
    write_data_file(path, data, stations)
    print(f"{len(stations)} betalstationer, version {data['version']} → {path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
