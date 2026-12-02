"""Import av appens *Fullständig säkerhetskopia* till en tom server (utan att bilenheten parkopplats först)."""

import hashlib
import io
import json
import zipfile

from fastapi.testclient import TestClient

from korjournal import replication as rep
from korjournal import uplink
from korjournal.api.app import create_app
from korjournal.db import connect

from test_uplink import _login, world  # noqa: F401 – fixturen återanvänds


def _count(path, table):
    return connect(path).execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0]


def _backup(w) -> bytes:
    r = _login(w["vcfg"]).get("/api/backup/export")
    assert r.status_code == 200
    return r.content


def test_import_fills_empty_server_and_uplink_adds_no_duplicates(world):  # noqa: F811
    w = world
    srv = _login(w["scfg"])
    assert srv.get("/api/system/import").json()["available"] is True
    r = srv.post("/api/system/import", content=_backup(w), headers={"Content-Type": "application/zip"})
    assert r.status_code == 200, r.text
    res = r.json()
    vdb, sdb = w["vcfg"].db_path, w["scfg"].db_path
    for t in ("trips", "gps_points", "boot_sessions", "places", "odometer_readings", "audit_log", "trip_details",
              "trip_geocode", "system_events"):
        assert _count(sdb, t) == _count(vdb, t), t
    assert res["trips"] == 3 and res["points"] == _count(vdb, "gps_points")
    st = {t["id"]: t for t in srv.get("/api/trips").json()}
    first = st[w["trips"][0]["id"]]
    assert first["classification"] == "business" and first["purpose"] == "Kundbesök"
    q = "SELECT id, start_place_id, end_place_id, distance_m, route_polyline FROM trips ORDER BY id"
    assert [tuple(r) for r in connect(sdb).execute(q)] == [tuple(r) for r in connect(vdb).execute(q)]
    # Hemligheter följer inte med.
    assert _count(sdb, "device_keys") == 1 and _count(sdb, "api_tokens") == 1   # serverns egna
    assert srv.get("/api/system/import").json()["available"] is False

    # Bilenheten parkopplas efteråt: servern är inte tom, så bara rådata som saknas laddas upp.
    rep.state_set(w["vconn"], "manual_upload_pending", False)
    before = {t: _count(sdb, t) for t in ("gps_points", "trips", "audit_log", "places")}
    out = uplink.run_once(w["vcfg"], w["vconn"], w["http"])
    assert out["uploaded"]["points"] == before["gps_points"]                # skickat, men…
    assert {t: _count(sdb, t) for t in before} == before                    # …inga dubbletter
    # Bilenhetens kopia oförändrad efter hämtningen från servern.
    car = _login(w["vcfg"])
    ct = {t["id"]: t for t in car.get("/api/trips").json()}
    assert ct[first["id"]]["classification"] == "business"
    assert [p["name"] for p in car.get("/api/places").json()] == ["Kontoret"]


def test_import_only_to_empty_server(world):  # noqa: F811
    w = world
    srv = _login(w["scfg"])
    data = _backup(w)
    assert srv.post("/api/system/import", content=data).status_code == 200
    r = srv.post("/api/system/import", content=data)
    assert r.status_code == 409 and "redan" in r.json()["detail"]


def test_import_rejects_bad_files_and_needs_login(world):  # noqa: F811
    w = world
    srv = _login(w["scfg"])
    assert TestClient(create_app(w["scfg"])).post("/api/system/import", content=b"x").status_code == 401
    assert srv.post("/api/system/import", content=b"inte en zip").status_code == 422
    # Ändrad databas → kontrollsumman stämmer inte.
    src = zipfile.ZipFile(io.BytesIO(_backup(w)))
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        zf.writestr("manifest.json", src.read("manifest.json"))
        zf.writestr("korjournal.db", src.read("korjournal.db")[:-10] + b"\0" * 10)
    r = srv.post("/api/system/import", content=buf.getvalue())
    assert r.status_code == 422 and "Kontrollsumman" in r.json()["detail"]
    # Rätt kontrollsumma men ingen körjournal.
    junk = b"SQLite format 3\0" + b"\0" * 100
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        zf.writestr("manifest.json", json.dumps({"files": {"korjournal.db": hashlib.sha256(junk).hexdigest()}}))
        zf.writestr("korjournal.db", junk)
    assert srv.post("/api/system/import", content=buf.getvalue()).status_code == 422
    assert _count(w["scfg"].db_path, "trips") == 0
    # Bilenheten har ingen import.
    assert _login(w["vcfg"]).post("/api/system/import", content=b"x").status_code == 404
