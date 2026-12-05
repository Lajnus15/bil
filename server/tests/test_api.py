import io
import zipfile

import pytest
from fastapi.testclient import TestClient
from openpyxl import load_workbook

from korjournal.api.app import create_app
from korjournal.auth import hash_password
from korjournal.backup import check_and_recover, create_backup, list_backups, rotate
from korjournal.config import Config

from tracks import Track, log_track


@pytest.fixture
def cfg(tmp_path):
    c = Config()
    c.db_path = str(tmp_path / "k.db")
    c.backup_dir = str(tmp_path / "backups")
    c.static_dir = str(tmp_path / "nostatic")
    c.password_hash = hash_password("hemligt")
    return c


def make_trips(cfg, tmp_path, n=2):
    tr = Track().stand(60)
    for _ in range(n):
        tr.drive(5000).stand(400)
    log_track(cfg, tr)


@pytest.fixture
def client(cfg, tmp_path):
    make_trips(cfg, tmp_path)
    c = TestClient(create_app(cfg))
    tok = c.post("/api/auth/login", json={"password": "hemligt"}).json()["token"]
    c.headers["Authorization"] = f"Bearer {tok}"
    return c


def test_auth_required(cfg, tmp_path):
    c = TestClient(create_app(cfg))
    assert c.get("/api/health").status_code == 200
    assert c.get("/api/trips").status_code == 401
    assert c.post("/api/auth/login", json={"password": "fel"}).status_code == 401


def test_list_and_classify_with_audit(client):
    trips = client.get("/api/trips").json()
    assert len(trips) == 2
    assert all(t["classification"] == "unclassified" for t in trips)
    assert all(2 <= len(t["route_preview"]) <= 24 for t in trips)
    t = trips[0]
    r = client.patch(f"/api/trips/{t['id']}", json={
        "changes": {"classification": "business", "purpose": "Servicebesök", "customer": "Acme AB",
                    "contact": "Anna Andersson", "visit_address": "Industrivägen 3"},
        "base_revision": 0, "op_id": "op-1"})
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["trip"]["classification"] == "business"
    assert body["trip"]["revision"] == 1
    # Idempotent: samma op_id igen ger samma svar och ingen ny revision.
    r2 = client.patch(f"/api/trips/{t['id']}", json={"changes": {"classification": "business"},
                                                      "base_revision": 0, "op_id": "op-1"})
    assert r2.json()["trip"]["revision"] == 1
    # Ändra i efterhand → loggas.
    r3 = client.patch(f"/api/trips/{t['id']}", json={"changes": {"classification": "private"},
                                                      "base_revision": 1, "op_id": "op-2", "reason": "fel klassad"})
    assert r3.json()["trip"]["classification"] == "private"
    hist = client.get(f"/api/trips/{t['id']}/history").json()
    cls = [h for h in hist if h["field"] == "classification"]
    assert [(h["old_value"], h["new_value"]) for h in cls] == [("unclassified", "business"), ("business", "private")]
    assert cls[1]["reason"] == "fel klassad"


def test_conflict_detection_and_auto_merge(client):
    t = client.get("/api/trips").json()[0]
    tid = t["id"]
    client.patch(f"/api/trips/{tid}", json={"changes": {"purpose": "A"}, "base_revision": 0, "op_id": "a"})
    # Annan ändring baserad på gammal revision men annat fält → slås ihop.
    r = client.patch(f"/api/trips/{tid}", json={"changes": {"notes": "N"}, "base_revision": 0, "op_id": "b"})
    assert r.status_code == 200
    # Samma fält med annat värde → konflikt.
    r = client.patch(f"/api/trips/{tid}", json={"changes": {"purpose": "B"}, "base_revision": 0, "op_id": "c"})
    assert r.status_code == 409
    assert r.json()["fields"] == ["purpose"]
    r = client.patch(f"/api/trips/{tid}", json={"changes": {"purpose": "B"}, "base_revision": 0, "op_id": "d",
                                                 "force": True})
    assert r.json()["trip"]["purpose"] == "B"


def test_sync_full_and_incremental(client, cfg):
    import time as _time

    from korjournal.db import connect
    from korjournal.journal import Journal

    first = client.get("/api/sync").json()
    assert first["full"] and len(first["trips"]) == 2
    assert first["vehicle"]["id"] == 1 and isinstance(first["places"], list)
    assert first["audit"] == [] and first["audit_cursor"] == 0
    assert sorted(first["trip_ids"]) == sorted(t["id"] for t in first["trips"])
    assert all(t["route_preview"] for t in first["trips"])

    # Via API med standardöverlapp: ändringar strax efter markören kommer med.
    tid = first["trips"][0]["id"]
    client.patch(f"/api/trips/{tid}", json={"changes": {"classification": "private"}})
    second = client.get("/api/sync", params={"since": first["cursor"], "audit_after": first["audit_cursor"]}).json()
    assert tid in [t["id"] for t in second["trips"]]
    assert [a["field"] for a in second["audit"]] == ["classification"]
    assert second["audit_cursor"] == second["audit"][-1]["id"]

    # Utan överlapp: bara det som ändrats efter markören.
    j = Journal(connect(cfg.db_path))
    cur = j.sync_changes()["cursor"]
    _time.sleep(0.01)
    assert j.sync_changes(cur, overlap_s=0)["trips"] == []
    other = first["trips"][1]["id"]
    _time.sleep(0.01)
    j.update_trip(other, {"notes": "x"})
    delta = j.sync_changes(cur, second["audit_cursor"], overlap_s=0)
    assert [t["id"] for t in delta["trips"]] == [other]
    assert [a["new_value"] for a in delta["audit"]] == ["x"]


def test_validation(client):
    tid = client.get("/api/trips").json()[0]["id"]
    assert client.patch(f"/api/trips/{tid}", json={"changes": {"classification": "x"}}).status_code == 422
    assert client.patch(f"/api/trips/{tid}", json={"changes": {"distance_m": 1}}).status_code == 422
    assert client.patch("/api/trips/999", json={"changes": {"notes": "x"}}).status_code == 404


def test_odometer_summary_and_estimates(client):
    trips = sorted(client.get("/api/trips").json(), key=lambda t: t["start_ts"])
    year = int(trips[0]["start_ts"][:4])
    r = client.post("/api/odometer", json={"year": year, "kind": "year_start", "value_km": 12000,
                                           "reading_date": f"{year}-01-01", "op_id": "o1"})
    assert r.status_code == 200, r.text
    client.post("/api/odometer", json={"year": year, "kind": "year_end", "value_km": 12011, "op_id": "o2"})
    # Uppdatering av årets början loggas.
    client.post("/api/odometer", json={"year": year, "kind": "year_start", "value_km": 12001, "op_id": "o3"})
    assert len(client.get(f"/api/odometer?year={year}").json()) == 2

    d = client.get(f"/api/trips/{trips[1]['id']}").json()
    est = d["odometer_estimate"]
    assert est["start_estimated"] and abs(est["start"] - (12001 + trips[0]["distance_km"])) < 0.2

    client.patch(f"/api/trips/{trips[0]['id']}", json={"changes": {"classification": "business"}})
    client.patch(f"/api/trips/{trips[1]['id']}", json={"changes": {"classification": "private"}})
    s = client.get(f"/api/summary?year={year}").json()
    assert s["trips"] == 2
    assert abs(s["business_km"] - 5) < 0.2 and abs(s["private_km"] - 5) < 0.2
    assert s["odometer"]["odometer_km"] == 10
    assert s["unclassified_total"] == 0


def test_reports_pdf_and_xlsx(client):
    trips = client.get("/api/trips").json()
    year = int(trips[0]["start_ts"][:4])
    month = int(trips[0]["start_ts"][5:7])
    client.put("/api/vehicle", json={"changes": {"registration": "ABC123", "company": "Firma AB",
                                                 "default_driver": "Kim"}})
    client.patch(f"/api/trips/{trips[0]['id']}", json={"changes": {"classification": "business",
                                                                    "purpose": "Kundmöte", "customer": "Acme AB"}})
    r = client.get(f"/api/reports/{year}.pdf")
    assert r.status_code == 200 and r.content[:4] == b"%PDF"
    r = client.get(f"/api/reports/{year}/{month}.xlsx")
    assert r.status_code == 200
    wb = load_workbook(io.BytesIO(r.content))
    assert "Resor" in wb.sheetnames and "Ändringslogg" in wb.sheetnames
    ws = wb["Resor"]
    header = [c.value for c in ws[1]]
    for col in ("Datum", "Mätarställning start", "Mätarställning slut", "Km", "Startadress", "Slutadress",
                "Syfte/ärende", "Kund/företag", "Kontaktperson", "Förare"):
        assert col in header
    values = [c.value for row in ws.iter_rows(min_row=2) for c in row]
    assert "Kundmöte" in values and "Acme AB" in values
    assert wb["Sammanställning"]["B2"].value == "ABC123"
    # Inloggningen godtas bara i headern, aldrig i adressen (den hamnar annars i loggar och historik).
    tok = client.headers["Authorization"][7:]
    assert TestClient(client.app).get(f"/api/reports/{year}.xlsx?token={tok}").status_code == 401


def test_places_and_geocode(client):
    tid = client.get("/api/trips").json()[0]["id"]
    r = client.post("/api/places", json={"data": {"name": "Kund X", "lat": 59.33, "lon": 18.07, "radius_m": 100,
                                                  "kind": "customer", "default_customer": "X AB"}})
    assert r.status_code == 200
    assert client.put(f"/api/trips/{tid}/geocode", json={"which": "start", "address": "Gatan 1, Stad"}).status_code == 200
    assert client.get(f"/api/trips/{tid}").json()["start_address"] == "Gatan 1, Stad"
    client.patch(f"/api/trips/{tid}", json={"changes": {"start_address": "Rättad gata 2"}})
    t = client.get(f"/api/trips/{tid}").json()
    assert t["start_address"] == "Rättad gata 2" and t["start_address_auto"] == "Gatan 1, Stad"


def test_backup_export_and_recovery(client, cfg):
    r = client.get("/api/backup/export")
    zf = zipfile.ZipFile(io.BytesIO(r.content))
    names = zf.namelist()
    assert "korjournal.db" in names and "json/trips.json" in names and "manifest.json" in names
    assert "json/api_tokens.json" not in names

    b = create_backup(cfg)
    assert b.exists()
    # Korrumpera databasen och återställ.
    with open(cfg.db_path, "r+b") as fh:
        fh.seek(4096)
        fh.write(b"\xff" * 8192)
    res = check_and_recover(cfg)
    assert res.startswith("restored"), res


def test_backup_rotation(tmp_path):
    d = tmp_path / "b"
    d.mkdir()
    for m in range(1, 13):
        for day in range(1, 6):
            (d / f"korjournal-2026{m:02d}{day:02d}-120000.db").write_text("x")
    rotate(d, keep=5, keep_monthly=6)
    left = sorted(p.name for p in list_backups(d))
    assert len(left) == 5 + 5  # 5 senaste (alla i december) + 6 månader varav december redan inkluderad
    assert "korjournal-20260701-120000.db" in left


def test_place_applies_to_past_trips(client):
    trips = sorted(client.get("/api/trips").json(), key=lambda t: t["start_ts"])
    t1, t2 = trips
    end = t1["end"]          # t1 slutar där t2 börjar
    cur = client.get("/api/sync").json()["cursor"]

    # Utan "tidigare resor": inga adresser ändras
    r = client.post("/api/places", json={"data": {"name": "Kund X", "address": "Gatan 1", "lat": end["lat"],
                                                  "lon": end["lon"], "radius_m": 150}})
    assert r.json()["applied"] == 0
    pid = r.json()["place"]["id"]
    assert client.get(f"/api/trips/{t1['id']}").json()["end_address_auto"] is None

    # Egen adress på t2:s start ska ligga kvar
    client.patch(f"/api/trips/{t2['id']}", json={"changes": {"start_address": "Min egen adress"}})

    r = client.put(f"/api/places/{pid}", json={"data": {"name": "Kund X"}, "apply_to_past": True})
    assert r.json()["applied"] == 2
    a = client.get(f"/api/trips/{t1['id']}").json()
    b = client.get(f"/api/trips/{t2['id']}").json()
    assert a["end_address"] == "Kund X, Gatan 1" and a["start_address_auto"] is None
    assert b["start_address_auto"] == "Kund X, Gatan 1" and b["start_address"] == "Min egen adress"

    # Deltasynken ser ändringen
    delta = client.get("/api/sync", params={"since": cur}).json()
    assert {t1["id"], t2["id"]} <= {t["id"] for t in delta["trips"]}

    # Byt namn → adresserna följer med
    client.put(f"/api/places/{pid}", json={"data": {"name": "Kund Y"}})
    assert client.get(f"/api/trips/{t1['id']}").json()["end_address"] == "Kund Y, Gatan 1"

    # Flytta långt bort → platsadresserna tas bort (appen slår upp nya)
    r = client.put(f"/api/places/{pid}", json={"data": {"lat": end["lat"] + 1, "lon": end["lon"]}})
    assert r.json()["applied"] == 2
    a = client.get(f"/api/trips/{t1['id']}").json()
    assert not a["end_address_auto"] and not a["end_address"].startswith("Kund")

    # Tillbaka och sedan borttagen
    client.put(f"/api/places/{pid}", json={"data": {"lat": end["lat"], "lon": end["lon"]}, "apply_to_past": True})
    assert client.get(f"/api/trips/{t1['id']}").json()["end_address"].startswith("Kund Y")
    client.delete(f"/api/places/{pid}")
    assert not client.get(f"/api/trips/{t1['id']}").json()["end_address_auto"]
    # Nominatim får skriva över en borttagen platsadress
    client.put(f"/api/trips/{t1['id']}/geocode", json={"which": "end", "address": "Storgatan 9"})
    assert client.get(f"/api/trips/{t1['id']}").json()["end_address"] == "Storgatan 9"
    hist = [h for h in client.get("/api/sync", params={"audit_after": 0}).json()["audit"]
            if h["entity"] == "place" and h["field"] == "applied"]
    assert hist


def test_odometer_delete(client):
    r = client.post("/api/odometer", json={"year": 2025, "kind": "other", "value_km": 12345, "note": "fel"}).json()
    rid = r["reading"]["id"]
    body = {"op_id": "del-1", "client_id": "tel"}
    assert client.post(f"/api/odometer/{rid}/delete", json=body).json()["deleted"] == rid
    # Idempotent: samma op igen, och en redan borttagen avläsning, ger inget fel.
    assert client.post(f"/api/odometer/{rid}/delete", json=body).status_code == 200
    assert client.post(f"/api/odometer/{rid}/delete", json={"op_id": "del-2"}).status_code == 200
    assert all(x["id"] != rid for x in client.get("/api/odometer").json())
    sync = client.get("/api/sync").json()
    assert all(x["id"] != rid for x in sync["odometer"])
    log = [a for a in sync["audit"] if a["entity"] == "odometer" and a["entity_id"] == rid]
    assert any(a["new_value"] is None and float(a["old_value"]) == 12345 for a in log)
    # Årets början kan läggas in igen efter borttagning.
    ys = client.post("/api/odometer", json={"year": 2025, "kind": "year_start", "value_km": 1000}).json()["reading"]["id"]
    client.post(f"/api/odometer/{ys}/delete", json={})
    assert client.post("/api/odometer", json={"year": 2025, "kind": "year_start", "value_km": 1100}).json()["reading"]["value_km"] == 1100


def _merge_setup(cfg, tmp_path, n=3):
    make_trips(cfg, tmp_path, n=n)
    c = TestClient(create_app(cfg))
    c.headers["Authorization"] = "Bearer " + c.post("/api/auth/login", json={"password": "hemligt"}).json()["token"]
    trips = sorted(c.get("/api/trips").json(), key=lambda t: t["start_ts"])
    return c, trips


def test_merge_trips_and_undo(cfg, tmp_path):
    c, trips = _merge_setup(cfg, tmp_path, 3)
    a, b, d = trips
    c.patch(f"/api/trips/{b['id']}", json={"changes": {"classification": "private", "purpose": "eget"}})
    r = c.post(f"/api/trips/{a['id']}/merge-next", json={"op_id": "m1"}).json()["trip"]
    assert r["end_ts"] == b["end_ts"] and r["end"] == b["end"]
    assert abs(r["gps_distance_km"] - (a["gps_distance_km"] + b["gps_distance_km"])) < 0.01
    assert [p["id"] for p in r["parts"]] == [a["id"], b["id"]]
    assert len(r["stops"]) == 1 and r["stops"][0]["start_ts"] == a["end_ts"]
    # Idempotent
    assert c.post(f"/api/trips/{a['id']}/merge-next", json={"op_id": "m1"}).status_code == 200
    listed = c.get("/api/trips").json()
    assert {t["id"] for t in listed} == {a["id"], d["id"]}
    # Delresan kan inte ändras
    assert c.patch(f"/api/trips/{b['id']}", json={"changes": {"purpose": "x"}}).status_code == 422
    assert c.get(f"/api/trips/{b['id']}").json()["merged_into"] == a["id"]
    # Tre resor i rad
    r = c.post(f"/api/trips/{a['id']}/merge-next", json={}).json()["trip"]
    assert [p["id"] for p in r["parts"]] == [a["id"], b["id"], d["id"]] and len(r["stops"]) == 2
    assert len(c.get("/api/trips").json()) == 1
    # Rutten och punkterna täcker alla delar
    pts = c.get(f"/api/trips/{a['id']}/points").json()
    assert pts[-1]["ts"] >= d["end_ts"][:19]
    # Mätarställning beräknas på hela den sammanslagna resan
    c.post("/api/odometer", json={"year": int(a["start_ts"][:4]), "kind": "year_start", "value_km": 1000})
    est = c.get(f"/api/trips/{a['id']}").json()["odometer_estimate"]
    assert abs(est["end"] - (1000 + r["gps_distance_km"])) < 0.2
    # Synk: delresor kommer med merged_into
    sync = c.get("/api/sync").json()
    by_id = {t["id"]: t for t in sync["trips"]}
    assert by_id[b["id"]]["merged_into"] == a["id"] and by_id[a["id"]]["merged_into"] is None
    # Ångra: delresorna kommer tillbaka med egna uppgifter
    u = c.post(f"/api/trips/{b['id']}/unmerge", json={}).json()
    assert {t["id"] for t in u["restored"]} == {b["id"], d["id"]}
    listed = {t["id"]: t for t in c.get("/api/trips").json()}
    assert set(listed) == {a["id"], b["id"], d["id"]}
    assert listed[b["id"]]["purpose"] == "eget" and listed[b["id"]]["classification"] == "private"
    assert listed[a["id"]]["parts"] is None
    log = [e for e in c.get("/api/sync").json()["audit"] if e["field"] in ("merged_into", "merged_with")]
    assert len(log) >= 6


def test_merge_incremental_sync_and_rules(cfg, tmp_path):
    c, trips = _merge_setup(cfg, tmp_path, 2)
    a, b = trips
    cursor = c.get("/api/sync").json()["cursor"]
    import time as _t
    _t.sleep(0.01)
    c.post(f"/api/trips/{a['id']}/merge-next", json={})
    changed = {t["id"]: t for t in c.get("/api/sync", params={"since": cursor}).json()["trips"]}
    assert a["id"] in changed and b["id"] in changed and changed[b["id"]]["merged_into"] == a["id"]
    # Inga fler resor att slå ihop med
    assert c.post(f"/api/trips/{a['id']}/merge-next", json={}).status_code == 422
    # Delresa kan inte vara huvudresa
    assert c.post(f"/api/trips/{b['id']}/merge-next", json={}).status_code == 422
    # Ångra på en resa som inte är sammanslagen
    c.post(f"/api/trips/{a['id']}/unmerge", json={})
    assert c.post(f"/api/trips/{a['id']}/unmerge", json={}).status_code == 422


def test_merge_rejects_long_stop(cfg, tmp_path):
    from korjournal.db import connect
    from korjournal.journal import Journal, ValidationError
    tr = Track().stand(60).drive(3000).stand(400).gap(3 * 3600).stand(60).drive(3000).stand(400)
    log_track(cfg, tr)
    j = Journal(connect(cfg.db_path))
    ts = sorted(j.list_trips(), key=lambda t: t["start_ts"])
    assert len(ts) == 2
    with pytest.raises(ValidationError, match="2 timmar"):
        j.merge_with_next(ts[0]["id"])


def test_trip_gaps_returned(cfg, tmp_path):
    tr = Track().stand(60).drive(3000).gap(120, meters=2000).drive(3000).stand(400)
    log_track(cfg, tr)
    c = TestClient(create_app(cfg))
    c.headers["Authorization"] = "Bearer " + c.post("/api/auth/login", json={"password": "hemligt"}).json()["token"]
    t = c.get("/api/trips").json()[0]
    full = c.get(f"/api/trips/{t['id']}").json()
    assert len(full["gaps"]) == 1
    lat1, lon1, lat2, lon2 = full["gaps"][0]
    assert lat2 > lat1 and abs(full["gap_distance_km"] - 2.0) < 0.1


def test_merged_duration_excludes_stop(cfg, tmp_path):
    c, trips = _merge_setup(cfg, tmp_path, 2)
    a, b = trips
    m = c.post(f"/api/trips/{a['id']}/merge-next", json={}).json()["trip"]
    assert m["duration_s"] == a["duration_s"] + b["duration_s"]
    assert m["avg_speed_kmh"] > 20


def test_routes_for_map(cfg, tmp_path):
    c, trips = _merge_setup(cfg, tmp_path, 3)
    a, b, d = trips
    assert TestClient(create_app(cfg)).get("/api/routes").status_code == 401
    r = c.get("/api/routes").json()
    assert [x["id"] for x in r] == [a["id"], b["id"], d["id"]]
    assert all(2 <= len(x["route"]) <= 150 and x["parts"] == 1 for x in r)
    c.post(f"/api/trips/{a['id']}/merge-next", json={})
    r = c.get("/api/routes").json()
    assert [x["id"] for x in r] == [a["id"], d["id"]] and r[0]["parts"] == 2
    # Datumspann
    r = c.get("/api/routes", params={"start": d["start_ts"]}).json()
    assert [x["id"] for x in r] == [d["id"]]


def test_logout_revokes_token(tmp_path):
    from tracks import login as _login, make_cfg
    c = _login(make_cfg(tmp_path / "lo"))
    assert c.get("/api/trips").status_code == 200
    assert c.post("/api/auth/logout").status_code == 200
    assert c.get("/api/trips").status_code == 401


def test_security_headers(tmp_path):
    from tracks import login as _login, make_cfg
    r = _login(make_cfg(tmp_path / "sh")).get("/api/health")
    assert "script-src 'self'" in r.headers["content-security-policy"]
    assert r.headers["x-frame-options"] == "DENY"


def test_vehicle_purposes_and_old_backup(client, cfg):
    """Förvalda ärenden sparas på fordonet, följer med synken och äldre kopior (utan kolumnen) går att läsa in."""
    r = client.put("/api/vehicle", json={"changes": {"purposes": "Servicebesök\nMöte\nLeverans"}})
    assert r.status_code == 200 and r.json()["vehicle"]["purposes"] == "Servicebesök\nMöte\nLeverans"
    assert client.get("/api/vehicle").json()["purposes"].split("\n") == ["Servicebesök", "Möte", "Leverans"]

    import sqlite3
    from korjournal.db import connect, migrate
    from korjournal.restore import VEHICLE_COLS, export_manual_full, import_manual
    conn = connect(cfg.db_path)
    m = export_manual_full(conn)
    assert m["vehicle"][0][VEHICLE_COLS.index("purposes")] == "Servicebesök\nMöte\nLeverans"
    fresh = sqlite3.connect(":memory:")
    fresh.row_factory = sqlite3.Row
    migrate(fresh)
    old = {"vehicle": [["ABC123", "Bil", "Kim", "Firma", 3]]}   # kopia från före förvalda ärenden
    assert import_manual(fresh, old)["imported"]
    v = dict(fresh.execute("SELECT * FROM vehicle").fetchone())
    assert v["registration"] == "ABC123" and v["revision"] == 3 and v["purposes"] is None

    # Ärenden med beskrivning och kund (tabbseparerat) – får vara längre än vanliga textfält.
    rows = "\n".join(f"Ärende {i}\tEn ganska lång beskrivning av ärendet nummer {i}\t@företag" for i in range(60))
    assert len(rows) > 2000
    r = client.put("/api/vehicle", json={"changes": {"purposes": rows}})
    assert r.status_code == 200 and r.json()["vehicle"]["purposes"].split("\n")[1].split("\t") == ["Ärende 1", "En ganska lång beskrivning av ärendet nummer 1", "@företag"]
    r = client.put("/api/vehicle", json={"changes": {"purposes": "Installation\tHos kund\tKunden AB\tTa med verktygslåda"}})
    assert r.json()["vehicle"]["purposes"].split("\t") == ["Installation", "Hos kund", "Kunden AB", "Ta med verktygslåda"]


def test_customer_not_required_for_some_purposes():
    """Kund krävs inte för t.ex. Resa till kontoret; det går att ändra per förvalt ärende."""
    from korjournal.reports.model import is_incomplete, optional_customer_purposes
    std = optional_customer_purposes(None)
    biz = lambda p, c="": {"classification": "business", "purpose": p, "customer": c}
    assert not is_incomplete(biz("Resa till kontoret"), std)
    assert not is_incomplete(biz("tillfälligt boende"), std)
    assert is_incomplete(biz("Installation"), std)
    assert not is_incomplete(biz("Installation", "Kunden AB"), std)
    assert is_incomplete(biz(""), std)
    assert not is_incomplete({"classification": "private", "purpose": "", "customer": ""}, std)
    own = optional_customer_purposes("Installation\t\t\t\tvalfri\nKontorsarbete\t\t@företag\t\tkund\nResa till kontoret")
    assert not is_incomplete(biz("Installation"), own)
    assert is_incomplete(biz("Kontorsarbete"), own)
    assert not is_incomplete(biz("Resa till kontoret"), own)
