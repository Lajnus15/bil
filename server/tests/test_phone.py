"""Telefonen som loggare: punkter från appen → servern detekterar resor."""

from datetime import timedelta

import pytest
from fastapi.testclient import TestClient

from korjournal import phone_ingest
from korjournal.api.app import create_app
from korjournal.db import connect, utcnow

from tracks import Track, log_track, login as _login, make_cfg


def _pts(track: Track, seq0: int = 0, acc: float = 5.0) -> list:
    return [[seq0 + i, int(f.ts.timestamp() * 1000), f.lat, f.lon, f.speed, None, None, acc]
            for i, f in enumerate(track.fixes)]


class Phone:
    def __init__(self, client: TestClient, device_id="tel-1"):
        self.c, self.device_id, self.n = client, device_id, 0

    def send(self, key, points, *, start=None, end=False, chunk=300):
        res = None
        for i in range(0, max(len(points), 1), chunk):
            part = points[i:i + chunk]
            last = i + chunk >= len(points)
            res = self.c.post("/api/phone/points", json={
                "device_id": self.device_id, "label": "Testtelefon",
                "sessions": [{"key": key, "start": start or (points[0][1] if points else None),
                              "points": part, "end": end and last}]})
            assert res.status_code == 200, res.text
        return res.json()

    def session(self, track: Track, end=True):
        self.n += 1
        pts = _pts(track)
        return self.send(f"s{self.n}", pts, end=end)


@pytest.fixture
def server(tmp_path):
    cfg = make_cfg(tmp_path / "server")
    return {"cfg": cfg, "client": _login(cfg), "tmp": tmp_path}


def _trips(client):
    return sorted(client.get("/api/trips").json(), key=lambda t: t["start_ts"])


def _close(cfg, minutes=20):
    conn = connect(cfg.db_path)
    try:
        return phone_ingest.close_stale_all(conn, cfg, now=utcnow() + timedelta(minutes=minutes))
    finally:
        conn.close()


def test_requires_login(tmp_path):
    cfg = make_cfg(tmp_path / "s")
    assert TestClient(create_app(cfg)).post("/api/phone/points", json={}).status_code == 401
    assert _login(cfg).post("/api/phone/points", json={"device_id": "x", "sessions": []}).status_code == 200


def test_one_trip(server, tmp_path):
    tr = Track().stand(60).drive(4000).stand(400)
    Phone(server["client"]).session(tr)
    trips = _trips(server["client"])
    assert len(trips) == 1
    t = trips[0]
    assert t["id"] >= phone_ingest.ID_BASE
    assert t["status"] == "closed"
    assert abs(t["distance_km"] - 4.0) < 0.1
    detail = server["client"].get(f"/api/trips/{t['id']}").json()
    assert len(detail["route"]) >= 2


def test_resend_is_idempotent(server):
    tr = Track().stand(60).drive(3000).stand(400)
    pts = _pts(tr)
    ph = Phone(server["client"])
    ph.send("a", pts[:2000])
    ph.send("a", pts[:2000])         # omsändning (svaret kom aldrig fram)
    ph.send("a", pts, end=True)
    conn = connect(server["cfg"].db_path)
    n = conn.execute("SELECT COUNT(*) FROM gps_points").fetchone()[0]
    assert n == conn.execute("SELECT COUNT(DISTINCT ts) FROM gps_points").fetchone()[0]
    assert len(_trips(server["client"])) == 1


def test_beacon_at_home_without_moving_gives_no_trip(server):
    tr = Track().stand(3600, jitter_m=4)
    Phone(server["client"]).session(tr)
    _close(server["cfg"])
    assert _trips(server["client"]) == []


def test_short_stop_one_trip_long_stop_two(server):
    tr = Track().stand(30).drive(3000).stand(180).drive(2000).stand(400)
    ph = Phone(server["client"])
    ph.session(tr)
    assert len(_trips(server["client"])) == 1

    tr2 = Track(t=tr.t + timedelta(hours=3), lat=tr.lat, lon=tr.lon).stand(30).drive(3000).stand(420).drive(2000).stand(400)
    ph.session(tr2)
    assert len(_trips(server["client"])) == 3


def test_stop_where_phone_leaves_car(server):
    """Telefonen lämnar bilen mitt i ett stopp (sessionen slutar) och kommer tillbaka efter 3 min."""
    tr = Track().stand(30).drive(3000).stand(60)
    ph = Phone(server["client"])
    ph.session(tr)
    tr2 = Track(t=tr.t + timedelta(minutes=3), lat=tr.lat, lon=tr.lon).stand(10).drive(2000).stand(400)
    ph.session(tr2)
    trips = _trips(server["client"])
    assert len(trips) == 1 and trips[0]["status"] == "closed"

    # Kommer inte tillbaka: resan stängs av servern när sessionen är slut och tiden gått.
    tr3 = Track(t=tr2.t + timedelta(hours=2), lat=tr2.lat, lon=tr2.lon).stand(10).drive(2000).stand(60)
    ph.session(tr3)
    assert _trips(server["client"])[-1]["status"] == "open"
    assert _close(server["cfg"], minutes=2) == 0      # telefonen hördes nyss av
    assert _close(server["cfg"]) == 1
    last = _trips(server["client"])[-1]
    assert last["status"] == "closed"


def test_server_restart_mid_trip(server):
    tr = Track().stand(30).drive(6000).stand(400)
    pts = _pts(tr)
    ph = Phone(server["client"])
    ph.send("a", pts[:250])
    phone_ingest.reset_cache()       # servern startas om
    ph.send("a", pts, end=True)
    trips = _trips(server["client"])
    assert len(trips) == 1 and abs(trips[0]["distance_km"] - 6.0) < 0.2


def test_offline_upload_later_in_one_go(server):
    tr = Track().stand(30).drive(3000).stand(400)
    tr2 = Track(t=tr.t + timedelta(hours=1), lat=tr.lat, lon=tr.lon).stand(30).drive(2000).stand(400)
    c = server["client"]
    res = c.post("/api/phone/points", json={"device_id": "tel-1", "sessions": [
        {"key": "x1", "start": _pts(tr)[0][1], "points": _pts(tr), "end": True},
        {"key": "x2", "start": _pts(tr2)[0][1], "points": _pts(tr2), "end": True},
    ]}).json()
    assert res["acks"] == {"x1": len(tr.fixes) - 1, "x2": len(tr2.fixes) - 1}
    assert len(_trips(c)) == 2
    st = c.get("/api/phone/status").json()["devices"][0]
    assert st["label"] is None and st["current_trip"] is None


def test_ids_start_above_old_car_unit_ids(server):
    Phone(server["client"]).session(Track().stand(30).drive(3000).stand(400))
    conn = connect(server["cfg"].db_path)
    for table in ("boot_sessions", "gps_points", "trips", "system_events"):
        lo = conn.execute(f"SELECT MIN(id) FROM {table} WHERE id >= ?", (phone_ingest.ID_BASE,)).fetchone()[0]
        assert lo is not None, table


def test_rebuild_routes_smoother_but_trip_stays_locked(tmp_path):
    import json
    import sqlite3

    from korjournal.routes_rebuild import rebuild_if_needed

    vcfg = make_cfg(tmp_path / "srv")
    vcfg.trip.route_simplify_m = 10.0
    import math
    from datetime import timedelta as td
    tr = Track().stand(30)
    lat0, lon0 = tr.lat, tr.lon
    for i in range(1, 181):                       # en halvcirkel (rondell/kurva) med 150 m radie
        a = math.pi * i / 180
        tr.lat = lat0 + 150 * math.sin(a) / 111320
        tr.lon = lon0 + 150 * (1 - math.cos(a)) / (111320 * math.cos(math.radians(lat0)))
        tr.t += td(seconds=1)
        tr._emit(2.6)
    tr.drive(1000).stand(400)
    log_track(vcfg, tr)
    conn = connect(vcfg.db_path)
    before = json.loads(conn.execute("SELECT route_polyline FROM trips").fetchone()[0])
    assert rebuild_if_needed(conn, 0.5) == 1
    assert rebuild_if_needed(conn, 0.5) is None           # bara en gång per tolerans
    after = json.loads(conn.execute("SELECT route_polyline FROM trips").fetchone()[0])
    assert len(after) > len(before)
    with pytest.raises(sqlite3.IntegrityError):
        conn.execute("UPDATE trips SET distance_m = 1")


def test_open_trip_from_old_car_unit_is_closed(server):
    """En resa som bilenheten aldrig hann avsluta stängs av servern vid senaste positionen."""
    from korjournal.db import open_db
    from korjournal.trips.detector import TripDetector
    from korjournal.trips.store import Store

    cfg = server["cfg"]
    conn = open_db(cfg.db_path)
    store = Store(conn, cfg)          # som bilenheten: id:n under ID_BASE
    store.start_session()
    det = TripDetector(cfg.trip)
    tr = Track().stand(30).drive(3000)  # bilenheten stängdes av mitt i resan
    for f in tr.fixes:
        for ev in det.process(f):
            store.handle(ev)
    store.flush()
    trip_id = store.trip_id
    assert trip_id is not None and trip_id < phone_ingest.ID_BASE
    assert conn.execute("SELECT status FROM trips WHERE id = ?", (trip_id,)).fetchone()[0] == "open"
    assert _close(cfg) == 1
    t = server["client"].get(f"/api/trips/{trip_id}").json()
    assert t["status"] == "closed" and t["end_ts"] and abs(t["distance_km"] - 3.0) < 0.1
    assert _close(cfg) == 0


def test_drive_end_from_phone_closes_trip_at_once(server):
    """Telefonen säger att körningen är slut (bilen stått still, telefonen burits in): resan stängs direkt,
    utan att vänta på att sessionen tar slut. Signalen följer med varje uppladdning och får inte röra en ny resa."""
    tr = Track().stand(30).drive(3000).stand(90)
    pts = _pts(tr)
    ph = Phone(server["client"])
    ph.send("a", pts)
    assert _trips(server["client"])[0]["status"] == "open"

    end_ms = pts[-1][1] + 200_000
    body = {"device_id": "tel-1", "sessions": [{"key": "a", "start": pts[0][1], "points": [], "drive_end": end_ms}]}
    assert server["client"].post("/api/phone/points", json=body).status_code == 200
    trips = _trips(server["client"])
    assert len(trips) == 1 and trips[0]["status"] == "closed"
    assert abs(trips[0]["distance_km"] - 3.0) < 0.1
    assert trips[0]["walk_m"] is None          # ingen promenad borttagen

    # Ny körning i samma session; den gamla slutsignalen skickas igen men rör inte den nya resan.
    tr2 = Track(t=tr.t + timedelta(minutes=10), lat=tr.lat, lon=tr.lon).stand(10).drive(2000).stand(30)
    pts2 = [[len(pts) + i] + p[1:] for i, p in enumerate(_pts(tr2))]
    body["sessions"][0]["points"] = pts2
    assert server["client"].post("/api/phone/points", json=body).status_code == 200
    trips = _trips(server["client"])
    assert len(trips) == 2 and trips[1]["status"] == "open"


def test_new_session_ends_forgotten_one(server):
    """En session som aldrig avslutades (appen startades om) får inte hålla resan öppen i ett dygn."""
    tr = Track(t=utcnow() - timedelta(minutes=10)).stand(30).drive(3000).stand(60)
    ph = Phone(server["client"])
    ph.send("glömd", _pts(tr))
    assert _trips(server["client"])[0]["status"] == "open"
    assert _close(server["cfg"]) == 0                 # sessionen är öppen
    ph.send("ny", [], start=int((tr.t + timedelta(minutes=1)).timestamp() * 1000), end=True)
    assert _close(server["cfg"]) == 1
    assert _trips(server["client"])[0]["status"] == "closed"


def test_open_session_long_after_last_point_closes_trip(server):
    """Sessionen står öppen (appen avslutades mitt i), men telefonen hör av sig timmar efter resans sista
    punkt utan något nytt: resan stängs ändå, utan att vänta ett dygn."""
    tr = Track(t=utcnow() - timedelta(hours=4)).stand(30).drive(3000).stand(60)
    ph = Phone(server["client"])
    ph.send("a", _pts(tr))
    assert _close(server["cfg"]) == 1
    assert _trips(server["client"])[0]["status"] == "closed"


def test_open_session_recent_trip_stays_open(server):
    tr = Track(t=utcnow() - timedelta(minutes=10)).stand(30).drive(3000).stand(60)
    Phone(server["client"]).send("a", _pts(tr))
    assert _close(server["cfg"]) == 0
    assert _trips(server["client"])[0]["status"] == "open"


def test_gzip_upload_and_bomb(server):
    import gzip, json as _json
    tr = Track().stand(30).drive(2000).stand(400)
    body = {"device_id": "tel-1", "sessions": [{"key": "g", "start": None, "points": _pts(tr), "end": True}]}
    r = server["client"].post("/api/phone/points", content=gzip.compress(_json.dumps(body).encode()),
                              headers={"Content-Encoding": "gzip", "Content-Type": "application/json"})
    assert r.status_code == 200, r.text
    bomb = gzip.compress(b" " * (100 * 1024 * 1024))
    r = server["client"].post("/api/phone/points", content=bomb, headers={"Content-Encoding": "gzip"})
    assert r.status_code == 413


def test_drive_end_after_walk_home_ends_at_car(server):
    """Telefonen följer med föraren hem (150 m) och säger när den slutade höra beaconen: resan och rutten
    slutar vid bilen."""
    tr = Track().stand(30).drive(3000).stand(20)
    car = (tr.lat, tr.lon)
    tr.drive(150, kmh=5, bearing="E").stand(60)
    pts = _pts(tr)
    ph = Phone(server["client"])
    ph.send("a", pts)
    left = pts[-1][1] - 90_000          # telefonen slutade höra beaconen under promenaden
    body = {"device_id": "tel-1", "sessions": [{"key": "a", "start": pts[0][1], "points": [],
                                                 "left_car": left, "drive_end": pts[-1][1] + 1000}]}
    assert server["client"].post("/api/phone/points", json=body).status_code == 200
    trips = _trips(server["client"])
    assert len(trips) == 1 and trips[0]["status"] == "closed"
    assert abs(trips[0]["distance_km"] - 3.0) < 0.05
    detail = server["client"].get(f"/api/trips/{trips[0]['id']}").json()
    assert abs(detail["end"]["lat"] - car[0]) < 1e-4 and abs(detail["end"]["lon"] - car[1]) < 1e-4
    assert 130 < detail["walk_m"] < 170 and trips[0]["walk_m"] == detail["walk_m"]
    # Rutten slutar också vid bilen.
    pts_out = server["client"].get(f"/api/trips/{trips[0]['id']}/points").json()
    pts_out = pts_out["points"] if isinstance(pts_out, dict) else pts_out
    last = pts_out[-1]
    lat, lon = (last["lat"], last["lon"]) if isinstance(last, dict) else (last[0], last[1])
    assert abs(lat - car[0]) < 1e-4 and abs(lon - car[1]) < 1e-4


def test_parking_garage_walk_home_ends_at_garage(server):
    """P-hus en bit från lägenheten: GPS:en tappas vid inkörningen och föraren går sedan hem (300 m)
    utan att något stopp registrerats. Resan slutar vid p-huset."""
    tr = Track().stand(30).drive(3000).drive(60, kmh=15)
    car = (tr.lat, tr.lon)
    tr.gap(60, meters=40, bearing="E").drive(300, kmh=5, bearing="E").stand(60)
    pts = _pts(tr)
    ph = Phone(server["client"])
    ph.send("a", pts)
    left = pts[-1][1] - 120_000
    body = {"device_id": "tel-1", "sessions": [{"key": "a", "start": pts[0][1], "points": [],
                                                 "left_car": left, "drive_end": pts[-1][1] + 1000}]}
    assert server["client"].post("/api/phone/points", json=body).status_code == 200
    trips = _trips(server["client"])
    assert len(trips) == 1 and trips[0]["status"] == "closed"
    assert abs(trips[0]["distance_km"] - 3.06) < 0.05
    detail = server["client"].get(f"/api/trips/{trips[0]['id']}").json()
    assert abs(detail["end"]["lat"] - car[0]) < 1e-4 and abs(detail["end"]["lon"] - car[1]) < 1e-4
    assert 300 < detail["walk_m"] < 420


def _walk_trip():
    tr = Track().stand(30).drive(3000).stand(20)
    car = (tr.lat, tr.lon)
    tr.drive(250, kmh=5, bearing="E").stand(60)
    return tr, car


def test_diagnostics_shows_left_car_and_trimmed_walk(server):
    tr, _ = _walk_trip()
    pts = _pts(tr)
    c = server["client"]
    Phone(c).send("a", pts)
    body = {"device_id": "tel-1", "sessions": [{"key": "a", "start": pts[0][1], "points": [],
                                                 "left_car": pts[-1][1] - 90_000, "drive_end": pts[-1][1] + 1000}]}
    assert c.post("/api/phone/points", json=body).status_code == 200
    tid = _trips(c)[0]["id"]
    d = c.get(f"/api/trips/{tid}/diagnostics").json()
    assert d["summary"]["reason"] == "phone_stop+walk"
    assert "lämnade bilen" in d["summary"]["left_car"] and "avslutar resan" in d["summary"]["drive_end"]
    assert not d["summary"]["left_car_after_close"]
    assert any(e["kind"] == "trip_end" and "lämnade bilen" in e["message"] for e in d["events"])
    assert d["tail"] and any(p["after_end"] for p in d["tail"]) and d["summary"]["last_car_speed_ts"]


def test_diagnostics_shows_word_from_phone_came_after_close(server):
    """Resan stängdes innan telefonen märkt att föraren gått: syns i felsökningen."""
    tr, _ = _walk_trip()
    pts = _pts(tr)
    c = server["client"]
    Phone(c).send("a", pts)
    end = {"device_id": "tel-1", "sessions": [{"key": "a", "start": pts[0][1], "points": [], "drive_end": pts[-1][1] + 1000}]}
    assert c.post("/api/phone/points", json=end).status_code == 200
    late = {"device_id": "tel-1", "sessions": [{"key": "a", "start": pts[0][1], "points": [],
                                                 "left_car": pts[-1][1] - 30_000, "drive_end": pts[-1][1] + 1000}]}
    assert c.post("/api/phone/points", json=late).status_code == 200
    assert c.post("/api/phone/points", json=late).status_code == 200    # samma besked igen loggas inte
    tid = _trips(c)[0]["id"]
    d = c.get(f"/api/trips/{tid}/diagnostics").json()
    assert d["summary"]["reason"] == "phone_stop"
    assert d["summary"]["left_car_after_close"]
    assert sum(1 for e in d["events"] if e["kind"] == "car_left") == 1
    assert sum(1 for e in d["events"] if e["kind"] == "drive_end") == 1   # samma besked loggas en gång
