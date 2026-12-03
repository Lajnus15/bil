"""Import av en fullständig säkerhetskopia till en tom server."""

import hashlib
import io
import json
import zipfile

import pytest
from fastapi.testclient import TestClient

from korjournal.api.app import create_app
from korjournal.db import connect

from tracks import Track, log_track, login, make_cfg


def _count(path, table):
    return connect(path).execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0]


@pytest.fixture
def world(tmp_path):
    """Server A med resor, platser och klassificeringar; server B tom."""
    a = make_cfg(tmp_path / "a")
    tr = Track().stand(60)
    for _ in range(3):
        tr.drive(4000).stand(400)
    log_track(a, tr)
    ca = login(a)
    trips = sorted(ca.get("/api/trips").json(), key=lambda t: t["start_ts"])
    ca.patch(f"/api/trips/{trips[0]['id']}", json={"changes": {"classification": "business", "purpose": "Kundbesök"}})
    ca.post("/api/places", json={"name": "Kontoret", "lat": trips[0]["end"]["lat"], "lon": trips[0]["end"]["lon"],
                                 "radius_m": 150})
    return {"a": a, "b": make_cfg(tmp_path / "b"), "trips": trips}


def _backup(w) -> bytes:
    r = login(w["a"]).get("/api/backup/export")
    assert r.status_code == 200
    return r.content


def test_import_fills_empty_server(world):
    w = world
    srv = login(w["b"])
    assert srv.get("/api/system/import").json()["available"] is True
    r = srv.post("/api/system/import", content=_backup(w), headers={"Content-Type": "application/zip"})
    assert r.status_code == 200, r.text
    res = r.json()
    adb, bdb = w["a"].db_path, w["b"].db_path
    for t in ("trips", "gps_points", "boot_sessions", "places", "audit_log", "system_events",
              "phone_devices", "phone_sessions"):
        assert _count(bdb, t) == _count(adb, t), t
    assert res["trips"] == 3 and res["points"] == _count(adb, "gps_points")
    st = {t["id"]: t for t in srv.get("/api/trips").json()}
    first = st[w["trips"][0]["id"]]
    assert first["classification"] == "business" and first["purpose"] == "Kundbesök"
    q = "SELECT id, start_place_id, end_place_id, distance_m, route_polyline FROM trips ORDER BY id"
    assert [tuple(r) for r in connect(bdb).execute(q)] == [tuple(r) for r in connect(adb).execute(q)]
    assert _count(bdb, "api_tokens") == 1   # bara serverns egen inloggning, inga från kopian
    assert srv.get("/api/system/import").json()["available"] is False


def test_import_only_to_empty_server(world):
    w = world
    srv = login(w["b"])
    data = _backup(w)
    assert srv.post("/api/system/import", content=data).status_code == 200
    r = srv.post("/api/system/import", content=data)
    assert r.status_code == 409 and "redan" in r.json()["detail"]


def test_import_rejects_bad_files_and_needs_login(world):
    w = world
    srv = login(w["b"])
    assert TestClient(create_app(w["b"])).post("/api/system/import", content=b"x").status_code == 401
    assert srv.post("/api/system/import", content=b"inte en zip").status_code == 422
    src = zipfile.ZipFile(io.BytesIO(_backup(w)))
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        zf.writestr("manifest.json", src.read("manifest.json"))
        zf.writestr("korjournal.db", src.read("korjournal.db")[:-10] + b"\0" * 10)
    r = srv.post("/api/system/import", content=buf.getvalue())
    assert r.status_code == 422 and "Kontrollsumman" in r.json()["detail"]
    junk = b"SQLite format 3\0" + b"\0" * 100
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        zf.writestr("manifest.json", json.dumps({"files": {"korjournal.db": hashlib.sha256(junk).hexdigest()}}))
        zf.writestr("korjournal.db", junk)
    assert srv.post("/api/system/import", content=buf.getvalue()).status_code == 422
    assert _count(w["b"].db_path, "trips") == 0
