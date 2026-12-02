"""Servern som huvudlager: bilenhet och server i samma test (två databaser), uplink mot serverns API."""

import gzip
import json
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from korjournal import replication as rep
from korjournal import uplink
from korjournal.api.app import create_app
from korjournal.auth import hash_password
from korjournal.config import Config
from korjournal.db import connect, migrate
from korjournal.logger.gps_reader import FileSource
from korjournal.logger.service import LoggerService

from tracks import Track


def _cfg(d: Path, role: str) -> Config:
    d.mkdir(parents=True, exist_ok=True)
    c = Config()
    c.role = role
    c.db_path = str(d / "k.db")
    c.backup_dir = str(d / "backups")
    c.status_path = str(d / "run" / "status.json")
    c.static_dir = str(d / "nostatic")
    c.tls_cert = str(d / "tls/server.crt")
    c.commit_interval_s = 0
    c.password_hash = hash_password("hemligt")
    return c


def _login(app_cfg) -> TestClient:
    c = TestClient(create_app(app_cfg))
    c.headers["Authorization"] = "Bearer " + c.post("/api/auth/login", json={"password": "hemligt"}).json()["token"]
    return c


class FakeHttp(uplink.Http):
    """uplink.Http mot serverns TestClient i stället för nätverket."""

    def __init__(self, client: TestClient, key: str):
        self.client, self.key, self.offline = client, key, False

    def request(self, method, path, body=None, *, compress=False):
        if self.offline:
            raise uplink.Offline("ingen täckning")
        headers = {"X-Device-Key": self.key}
        content = None
        if body is not None:
            content = json.dumps(body).encode()
            headers["Content-Type"] = "application/json"
            if compress:
                content, headers["Content-Encoding"] = gzip.compress(content), "gzip"
        r = self.client.request(method, path, content=content, headers=headers)
        return r.status_code, r.json() if r.content else None


def _drive(cfg, d: Path, track: Track, name="t.jsonl"):
    track.to_jsonl(d / name)
    LoggerService(cfg, FileSource(str(d / name))).run()


@pytest.fixture
def world(tmp_path):
    vcfg = _cfg(tmp_path / "bil", "vehicle")
    scfg = _cfg(tmp_path / "server", "server")
    server = TestClient(create_app(scfg))
    # Bilenheten kör några resor och användaren klassificerar en (före parkopplingen).
    tr = Track().stand(60)
    for _ in range(3):
        tr.drive(4000).stand(400)
    _drive(vcfg, tmp_path / "bil", tr)
    car = _login(vcfg)
    trips = sorted(car.get("/api/trips").json(), key=lambda t: t["start_ts"])
    car.patch(f"/api/trips/{trips[0]['id']}", json={"changes": {"classification": "business", "purpose": "Kundbesök"}})
    car.post("/api/places", json={"data": {"name": "Kontoret", "kind": "office", "lat": 59.4, "lon": 17.95, "radius_m": 200}})
    car.post("/api/odometer", json={"year": 2026, "kind": "year_start", "value_km": 48210})
    # Parkoppling (som korjournal-admin server-pair)
    res = server.post("/api/uplink/pair", json={"password": "hemligt"}).json()
    assert res["fresh"] is True
    vconn = connect(vcfg.db_path)
    migrate(vconn)
    rep.state_set(vconn, "manual_upload_pending", True)
    vcfg.server_url, vcfg.server_key = "https://server.test", res["key"]
    return {"vcfg": vcfg, "scfg": scfg, "server": server, "vconn": vconn, "http": FakeHttp(server, res["key"]),
            "trips": trips, "tmp": tmp_path}


def test_pair_requires_password_and_server_role(world):
    s = world["server"]
    assert s.post("/api/uplink/pair", json={"password": "fel"}).status_code == 401
    assert s.post("/api/uplink/batch", content=b"{}", headers={"X-Device-Key": "fel"}).status_code == 401
    car = TestClient(create_app(world["vcfg"]))
    assert car.post("/api/uplink/pair", json={"password": "hemligt"}).status_code == 404


def test_first_sync_moves_whole_history(world):
    w = world
    r = uplink.run_once(w["vcfg"], w["vconn"], w["http"])
    assert r["uploaded"]["trips"] == 3 and r["uploaded"]["points"] > 500
    srv = _login(w["scfg"])
    st = {t["id"]: t for t in srv.get("/api/trips").json()}
    assert set(st) == {t["id"] for t in w["trips"]}                      # samma id:n
    first = st[w["trips"][0]["id"]]
    assert first["classification"] == "business" and first["purpose"] == "Kundbesök"
    assert [p["name"] for p in srv.get("/api/places").json()] == ["Kontoret"]
    assert srv.get("/api/odometer").json()[0]["value_km"] == 48210
    car_audit = w["vconn"].execute("SELECT COUNT(*) FROM audit_log").fetchone()[0]
    assert len(srv.get("/api/sync").json()["audit"]) == car_audit        # ändringsloggen följde med
    assert rep.state_get(w["vconn"], "manual_upload_pending") is False
    # Punkterna kom fram exakt en gång – även när allt skickas om från början.
    n_srv = connect(w["scfg"].db_path).execute("SELECT COUNT(*) FROM gps_points").fetchone()[0]
    for k in ("points", "events", "sessions", "trips"):
        rep.state_set(w["vconn"], k, 0)
    uplink.run_once(w["vcfg"], w["vconn"], w["http"])
    assert connect(w["scfg"].db_path).execute("SELECT COUNT(*) FROM gps_points").fetchone()[0] == n_srv
    n_car = w["vconn"].execute("SELECT COUNT(*) FROM gps_points").fetchone()[0]
    assert n_srv == n_car


def test_offline_buffers_and_open_trip_closes(world):
    w = world
    uplink.run_once(w["vcfg"], w["vconn"], w["http"])
    w["http"].offline = True
    # Ny körning utan täckning: allt stannar på bilenheten.
    tr = Track(lat=59.40, lon=17.95).stand(30).drive(3000)
    _drive(w["vcfg"], w["tmp"] / "bil", tr, "open.jsonl")
    with pytest.raises(uplink.Offline):
        uplink.run_once(w["vcfg"], w["vconn"], w["http"])
    w["http"].offline = False
    uplink.run_once(w["vcfg"], w["vconn"], w["http"])
    srv = _login(w["scfg"])
    opened = [t for t in srv.get("/api/trips").json() if t["status"] == "open"]
    assert len(opened) == 1
    # Resan avslutas (bilenheten fortsätter), servern uppdaterar och platsmatchar mot sina platser.
    tr2 = Track(tr.lat, tr.lon, tr.t).drive(10).stand(400)
    _drive(w["vcfg"], w["tmp"] / "bil", tr2, "close.jsonl")
    uplink.run_once(w["vcfg"], w["vconn"], w["http"])
    t = srv.get(f"/api/trips/{opened[0]['id']}").json()
    assert t["status"] == "closed" and t["start_place"] == "Kontoret"


def test_server_edits_reach_car_and_car_edits_forward(world):
    w = world
    uplink.run_once(w["vcfg"], w["vconn"], w["http"])
    srv = _login(w["scfg"])
    t1, t2 = w["trips"][1]["id"], w["trips"][2]["id"]
    # Ändring i appen mot servern (t.ex. på kontoret) → bilenhetens kopia
    srv.patch(f"/api/trips/{t1}", json={"changes": {"classification": "private"}, "op_id": "srv-1"})
    srv.put("/api/vehicle", json={"changes": {"registration": "ABC 123"}})
    uplink.run_once(w["vcfg"], w["vconn"], w["http"])
    car = _login(w["vcfg"])                       # appen mot bilenheten (server_url satt → vidarebefordran)
    assert car.get(f"/api/trips/{t1}").json()["classification"] == "private"
    assert car.get("/api/vehicle").json()["registration"] == "ABC 123"
    # Ändring direkt mot bilenheten (ingen mobildata) → skickas vidare, tillämpas en gång
    body = {"changes": {"classification": "business", "purpose": "Leverans"}, "op_id": "bil-1"}
    assert car.patch(f"/api/trips/{t2}", json=body).status_code == 200
    car.patch(f"/api/trips/{t2}", json=body)       # appen skickar om (idempotent på bilenheten)
    car.post(f"/api/trips/{w['trips'][0]['id']}/merge-next", json={"op_id": "bil-2"})
    q = w["vconn"].execute("SELECT COUNT(*) FROM forward_queue WHERE forwarded_at IS NULL").fetchone()[0]
    assert q >= 2
    r = uplink.run_once(w["vcfg"], w["vconn"], w["http"])
    assert r["forwarded"] == q
    s2 = srv.get(f"/api/trips/{t2}").json()
    assert s2["purpose"] == "Leverans" and s2["classification"] == "business"
    assert len([a for a in srv.get("/api/sync").json()["audit"] if a["op_id"] == "bil-1"]) == 2   # två fält, en gång
    assert srv.get(f"/api/trips/{w['trips'][0]['id']}").json()["parts"] is not None
    # Bilenhetens kopia stämmer med servern efter hämtningen
    assert car.get(f"/api/trips/{w['trips'][0]['id']}").json()["parts"] is not None


def test_conflict_on_server_wins(world):
    w = world
    uplink.run_once(w["vcfg"], w["vconn"], w["http"])
    srv, car = _login(w["scfg"]), _login(w["vcfg"])
    tid = w["trips"][1]["id"]
    rev = car.get(f"/api/trips/{tid}").json()["revision"]
    srv.patch(f"/api/trips/{tid}", json={"changes": {"purpose": "Från kontoret"}, "base_revision": rev})
    car.patch(f"/api/trips/{tid}", json={"changes": {"purpose": "Från bilen"}, "base_revision": rev, "op_id": "c-1"})
    uplink.run_once(w["vcfg"], w["vconn"], w["http"])
    assert srv.get(f"/api/trips/{tid}").json()["purpose"] == "Från kontoret"
    res = w["vconn"].execute("SELECT result FROM forward_queue WHERE op_id = 'c-1'").fetchone()[0]
    assert res.startswith("409")
    assert car.get(f"/api/trips/{tid}").json()["purpose"] == "Från kontoret"


def test_live_status_on_server(world):
    w = world
    run = Path(w["vcfg"].status_path).parent
    run.mkdir(parents=True, exist_ok=True)
    (run / "status.json").write_text(json.dumps({"state": "moving", "has_fix": True, "satellites": 9,
                                                 "position": {"lat": 59.33, "lon": 18.06, "speed": 13.9}}))
    uplink.run_once(w["vcfg"], w["vconn"], w["http"])
    st = _login(w["scfg"]).get("/api/status").json()
    assert st["logger"]["running"] is True and st["logger"]["position"]["lat"] == 59.33


def test_login_lockout(world, monkeypatch):
    import korjournal.api.app as appmod
    monkeypatch.setattr(appmod.time, "sleep", lambda s: None)
    s = world["server"]
    for _ in range(10):
        assert s.post("/api/auth/login", json={"password": "fel"}).status_code == 401
    assert s.post("/api/auth/login", json={"password": "hemligt"}).status_code == 429


def test_vehicle_only_endpoints_not_on_server(world, monkeypatch):
    from korjournal import updater
    monkeypatch.setattr(updater, "PREFIX", world["tmp"] / "opt")      # ingen install-lxc.sh (t.ex. Docker)
    srv = _login(world["scfg"])
    for path in ("/api/system/version", "/api/system/bt-pan", "/api/system/gps"):
        r = srv.get(path)
        assert r.status_code == 404 or path == "/api/system/version", path
    assert srv.post("/api/system/update").status_code == 404
    assert srv.get("/api/health").json()["role"] == "server"


def test_login_global_cap_against_spoofed_addresses(world, monkeypatch):
    import korjournal.api.app as appmod
    monkeypatch.setattr(appmod.time, "sleep", lambda s: None)
    s = world["server"]
    for i in range(50):
        s.post("/api/auth/login", json={"password": "fel"}, headers={"X-Forwarded-For": f"10.0.0.{i}"})
    assert s.post("/api/auth/login", json={"password": "hemligt"}, headers={"X-Forwarded-For": "10.9.9.9"}).status_code == 429


def test_lockout_uses_cloudflare_client_ip(world, monkeypatch):
    import korjournal.api.app as appmod
    monkeypatch.setattr(appmod.time, "sleep", lambda s: None)
    s = world["server"]
    for _ in range(10):
        s.post("/api/auth/login", json={"password": "fel"}, headers={"CF-Connecting-IP": "203.0.113.7"})
    assert s.post("/api/auth/login", json={"password": "hemligt"}, headers={"CF-Connecting-IP": "203.0.113.7"}).status_code == 429
    # En annan besökare (samma cloudflared-anslutning) påverkas inte
    assert s.post("/api/auth/login", json={"password": "hemligt"}, headers={"CF-Connecting-IP": "198.51.100.2"}).status_code == 200


def test_server_updates_itself_from_web_when_installed_with_script(world, monkeypatch):
    from korjournal import updater
    prefix = world["tmp"] / "opt"
    prefix.mkdir()
    (prefix / "install-lxc.sh").write_text("#!/bin/bash\n")
    (prefix / "VERSION").write_text("1.1.24\n")
    monkeypatch.setattr(updater, "PREFIX", prefix)
    monkeypatch.setattr(updater, "STATE_DIR", world["tmp"] / "update")
    monkeypatch.setenv("KORJOURNAL_VERSION_FILE", str(prefix / "VERSION"))
    monkeypatch.setattr(updater, "fetch_manifest", lambda url, timeout=10: {"version": "1.1.26"})
    srv = _login(world["scfg"])
    v = srv.get("/api/system/version?refresh=true").json()
    assert v["installed"] == "1.1.24" and v["update_available"] is True and v["self_update"] is True
    assert srv.post("/api/system/update").json()["status"] == "requested"
    assert json.loads(updater.request_path().read_text())["source"] == "github"   # startar korjournal-server-update
    assert srv.get("/api/system/version").json()["pending"] is True
    assert srv.post("/api/system/update-bundle", content=b"x").status_code == 404   # bara bilenheten
    assert TestClient(create_app(world["scfg"])).post("/api/system/update").status_code == 401
