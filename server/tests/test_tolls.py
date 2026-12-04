"""Trängselskatt: kalender, taxor, flerpassageregeln, dagsmax och passager längs resor."""

from datetime import date, datetime, timedelta
from zoneinfo import ZoneInfo

from korjournal import tolls
from korjournal.db import connect, iso
from korjournal.sim import T0

from tracks import Track, log_track, login, make_cfg

TZ = ZoneInfo("Europe/Stockholm")
DATA = tolls.load_data()


def _weekday_free(city: str, year: int, month: int | None = None) -> list[str]:
    d, out = date(year, 1, 1), []
    while d.year == year:
        if d.weekday() < 5 and d.month != 7 and tolls.is_free_day(city, d):
            out.append(d.isoformat())
        d += timedelta(days=1)
    return out


def test_free_days_2026_match_transportstyrelsen():
    # Transportstyrelsens listor för 2026 (utöver helger och juli).
    assert _weekday_free("stockholm", 2026) == [
        "2026-01-01", "2026-01-05", "2026-01-06", "2026-04-03", "2026-04-06", "2026-05-01", "2026-05-14",
        "2026-06-19", "2026-12-24", "2026-12-25", "2026-12-31"]
    assert _weekday_free("goteborg", 2026) == [
        "2026-01-01", "2026-01-05", "2026-01-06", "2026-04-02", "2026-04-03", "2026-04-06", "2026-04-30",
        "2026-05-01", "2026-05-13", "2026-05-14", "2026-06-05", "2026-06-19", "2026-10-30", "2026-12-24",
        "2026-12-25", "2026-12-31"]


def test_july():
    # Stockholm: de fem första vardagarna i juli beskattas (1–3 och 6–7 juli 2026).
    taxed = [d for d in range(1, 32) if not tolls.is_free_day("stockholm", date(2026, 7, d))]
    assert taxed == [1, 2, 3, 6, 7]
    assert all(tolls.is_free_day("goteborg", date(2026, 7, d)) for d in range(1, 32))


def test_rates():
    at = lambda d, hm: datetime.fromisoformat(f"{d}T{hm}").replace(tzinfo=TZ)  # noqa: E731
    # Stockholm högsäsong (mars) och lågsäsong (december).
    assert tolls.rate(DATA, "stockholm", "inner", at("2026-03-02", "07:15")) == 45
    assert tolls.rate(DATA, "stockholm", "inner", at("2026-12-07", "07:15")) == 35
    assert tolls.rate(DATA, "stockholm", "essinge", at("2026-03-02", "07:15")) == 40
    assert tolls.rate(DATA, "stockholm", "inner", at("2026-03-02", "12:00")) == 11
    assert tolls.rate(DATA, "stockholm", "inner", at("2026-03-02", "18:30")) == 0
    assert tolls.rate(DATA, "stockholm", "inner", at("2026-03-02", "05:59")) == 0
    assert tolls.rate(DATA, "stockholm", "inner", at("2026-03-07", "08:00")) == 0      # lördag
    # Säsongsgränser: midsommarafton och 15 augusti.
    assert tolls.stockholm_high_season(date(2026, 6, 18))
    assert not tolls.stockholm_high_season(date(2026, 6, 19))
    assert not tolls.stockholm_high_season(date(2026, 8, 14))
    assert tolls.stockholm_high_season(date(2026, 8, 15))
    assert not tolls.stockholm_high_season(date(2026, 12, 1))
    assert tolls.day_max(DATA, "stockholm", date(2026, 3, 2)) == 135
    assert tolls.day_max(DATA, "stockholm", date(2026, 12, 2)) == 105
    # Göteborg
    assert tolls.rate(DATA, "goteborg", "inner", at("2026-03-02", "07:30")) == 22
    assert tolls.rate(DATA, "goteborg", "inner", at("2026-03-02", "08:15")) == 16
    assert tolls.rate(DATA, "goteborg", "inner", at("2026-03-02", "18:29")) == 9
    assert tolls.day_max(DATA, "goteborg", date(2026, 3, 2)) == 60


def _ps(day: str, *hms: str, kind: str = "inner") -> list[dict]:
    return [{"ts": iso(datetime.fromisoformat(f"{day}T{hm}").replace(tzinfo=TZ)), "kind": kind} for hm in hms]


def test_goteborg_multi_passage_and_day_max():
    day = "2026-03-02"
    # 06:40 (16) och 07:10 (22) inom 60 min → bara 22.
    res = tolls.charge_day(DATA, "goteborg", date(2026, 3, 2), _ps(day, "06:40", "07:10"), TZ)
    assert [r["charged"] for r in res] == [0, 22]
    assert res[0]["note"] == "flerpassageregeln"
    # Många passager: högst 60 kr per dag.
    res = tolls.charge_day(DATA, "goteborg", date(2026, 3, 2),
                           _ps(day, "07:00", "08:30", "15:30", "17:00", "18:00"), TZ)
    assert [r["amount"] for r in res] == [22, 9, 22, 16, 9]
    assert [r["charged"] for r in res] == [22, 9, 22, 7, 0]
    assert sum(r["charged"] for r in res) == 60


def test_goteborg_backa_only_through_traffic():
    day = "2026-03-02"
    res = tolls.charge_day(DATA, "goteborg", date(2026, 3, 2), _ps(day, "07:30", kind="backa"), TZ)
    assert res[0]["charged"] == 0 and res[0]["note"] == "Backaundantaget"
    ps = _ps(day, "07:10", kind="control") + _ps(day, "07:30", kind="backa")
    res = tolls.charge_day(DATA, "goteborg", date(2026, 3, 2), ps, TZ)
    assert [r["charged"] for r in res] == [0, 22]


def test_stockholm_each_passage_and_day_max():
    day = "2026-03-02"
    res = tolls.charge_day(DATA, "stockholm", date(2026, 3, 2), _ps(day, "07:10", "07:50", "16:10", "16:50"), TZ)
    assert [r["charged"] for r in res] == [45, 45, 45, 0]
    res = tolls.charge_day(DATA, "stockholm", date(2026, 3, 7), _ps("2026-03-07", "07:10"), TZ)
    assert res[0]["charged"] == 0 and res[0]["note"] == "skattefri dag"


def _data_with(stations: list[dict]) -> dict:
    return {**DATA, "version": 999, "stations": stations}


def test_passage_detected_along_trip(tmp_path):
    cfg = make_cfg(tmp_path)
    # T0 är 08:30 lokal tid en måndag i mars (högsäsong). Resan kör norrut 3 km.
    tr = Track(t=T0).stand(30).drive(3000, kmh=50, bearing="N").stand(400)
    log_track(cfg, tr)
    lat0, lon0 = 59.3293, 18.0686
    on_road = {"city": "stockholm", "name": "Teststation", "kind": "inner", "lat": lat0 + 0.009, "lon": lon0 + 0.0002,
               "bearing": 0, "oneway": False}
    crossing = {"city": "stockholm", "name": "Tvärgata", "kind": "inner", "lat": lat0 + 0.018, "lon": lon0,
                "bearing": 90, "oneway": False}
    far = {"city": "stockholm", "name": "Långt bort", "kind": "inner", "lat": lat0 + 0.009, "lon": lon0 + 0.002,
           "bearing": 0, "oneway": False}
    data = _data_with([on_road, crossing, far])
    conn = connect(cfg.db_path)
    try:
        assert tolls.process_pending(conn, cfg.timezone, data) == 1
        assert tolls.process_pending(conn, cfg.timezone, data) == 0          # redan genomsökt
        rows = conn.execute("SELECT station, amount, charged FROM toll_passages").fetchall()
    finally:
        conn.close()
    assert [tuple(r) for r in rows] == [("Teststation", 30.0, 30.0)]        # 08:30–08:59 → 30 kr

    client = login(cfg)
    trip = client.get("/api/trips").json()[0]
    assert trip["toll_sek"] == 30
    detail = client.get(f"/api/trips/{trip['id']}").json()
    assert [(p["station"], p["charged"]) for p in detail["tolls"]] == [("Teststation", 30.0)]
    s = client.get("/api/summary", params={"year": 2026}).json()
    assert s["total_toll"] == 30 and s["unclassified_toll"] == 30
    assert s["months"][2]["total_toll"] == 30
    # Synken skickar resan igen när skatten räknats (den ändras efter att resan stängts).
    assert client.get("/api/sync").json()["trips"][0]["toll_sek"] == 30


def _line(lat1, lon1, lat2, lon2, t0: datetime, seconds: float, n: int = 40) -> list[dict]:
    """GPS-punkter längs en rak linje (som telefonen skulle logga dem)."""
    return [{"ts": iso(t0 + timedelta(seconds=seconds * i / n)), "lat": lat1 + (lat2 - lat1) * i / n,
             "lon": lon1 + (lon2 - lon1) * i / n, "after_gap": 0} for i in range(n + 1)]


def test_real_stations_essingeleden_and_crossing():
    st = DATA["stations"]
    t0 = datetime(2026, 3, 2, 7, 15, tzinfo=TZ)
    # Norrut på Essingeleden förbi Kristineberg (betalstation 9 på E4).
    hits = tolls.find_passages(_line(59.3310, 18.0096, 59.3365, 18.0099, t0, 60), st)
    assert [(h.station["name"], h.station["kind"]) for h in hits] == [("Trafikplats Kristineberg", "essinge")]
    # Österut tvärs över Essingeleden i samma höjd: ingen passage.
    assert tolls.find_passages(_line(59.33378, 18.0050, 59.33378, 18.0150, t0, 60), st) == []


def test_real_stations_backa_kinds():
    st = DATA["stations"]
    s19 = next(s for s in st if s["name"] == "Backadalen")
    k5 = next(s for s in st if s["name"] == "Kontrollpunkt K5")
    assert s19["kind"] == "backa" and k5["kind"] == "control"


def test_bundled_stations_are_sane():
    st = DATA["stations"]
    kinds: dict = {}
    for s in st:
        kinds.setdefault((s["city"], s["ref"]), set()).add(s["kind"])
    # Bara Fredhäll har både Essingeledens och innerstadens taxa.
    assert [k for k, v in kinds.items() if len(v) > 1] == [("stockholm", "8")]
    assert {r for c, r in kinds if c == "stockholm"} == {str(n) for n in (*range(1, 13), 14, *range(21, 28))}
    for s in st:
        assert s["city"] in ("stockholm", "goteborg")
        assert s["kind"] in ("inner", "essinge", "backa", "control")
        box = (59.2, 59.45, 17.8, 18.2) if s["city"] == "stockholm" else (57.6, 57.8, 11.8, 12.1)
        assert box[0] < s["lat"] < box[1] and box[2] < s["lon"] < box[3]
        assert s["bearing"] is not None


def test_stations_from_osm():
    osm = {"elements": [
        {"type": "node", "id": 1, "lat": 57.7, "lon": 11.95, "tags": {"highway": "toll_gantry", "ref": "22b"}},
        {"type": "node", "id": 2, "lat": 57.74, "lon": 11.95, "tags": {"highway": "toll_gantry", "ref": "K3"}},
        {"type": "node", "id": 3, "lat": 59.35, "lon": 18.03, "tags": {"barrier": "toll_booth", "ref": "13"}},  # finns inte längre
        {"type": "node", "id": 4, "lat": 59.30, "lon": 18.0, "tags": {"barrier": "toll_booth", "name": "Utan nummer"}},
        {"type": "way", "id": 9, "tags": {"highway": "primary", "oneway": "yes"},
         "geometry": [{"lat": 57.699, "lon": 11.95}, {"lat": 57.7, "lon": 11.95}, {"lat": 57.701, "lon": 11.95}]},
    ]}
    st = tolls.stations_from_osm(osm)
    assert [(s["city"], s["ref"], s["name"], s["kind"]) for s in st] == [
        ("goteborg", "22", "Ringömotet", "inner"), ("goteborg", "K3", "Kontrollpunkt K3", "control")]
    assert st[0]["bearing"] == 0 and st[0]["oneway"] is True
    assert st[1]["bearing"] is None
