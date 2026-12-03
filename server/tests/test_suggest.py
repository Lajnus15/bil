"""Förslag på klassificering utifrån tidigare liknande resor, och notisdata till telefonen."""

import pytest

from tracks import Track, log_track, login, make_cfg


@pytest.fixture
def server(tmp_path):
    cfg = make_cfg(tmp_path / "s")
    # Tre resor: A→B, B→A, A→B.
    tr = (Track().stand(60).drive(3000, bearing="N").stand(400)
          .drive(3000, bearing="S").stand(400).drive(3000, bearing="N").stand(400))
    log_track(cfg, tr)
    c = login(cfg)
    trips = sorted(c.get("/api/trips").json(), key=lambda t: t["start_ts"])
    assert len(trips) == 3
    return c, trips


def _set(c, t, **changes):
    r = c.patch(f"/api/trips/{t['id']}", json={"changes": changes})
    assert r.status_code == 200, r.text


def test_no_suggestion_without_history(server):
    c, trips = server
    assert all(t["suggestion"] is None for t in c.get("/api/trips").json())


def test_suggests_from_same_route_both_directions(server):
    c, (a, b, x) = server
    _set(c, a, classification="business", customer="Acme AB", purpose="Möte")
    _set(c, b, classification="business")
    s = c.get(f"/api/trips/{x['id']}").json()["suggestion"]
    assert s["classification"] == "business"
    assert s["customer"] == "Acme AB" and s["purpose"] == "Möte"
    assert "2 av 2" in s["basis"]
    sync = c.get("/api/sync").json()
    assert sync["suggestions"][str(x["id"])]["classification"] == "business"
    # Klassade resor får inga förslag.
    assert str(a["id"]) not in sync["suggestions"]


def test_mixed_history_gives_no_suggestion(server):
    c, (a, b, x) = server
    _set(c, a, classification="business")
    _set(c, b, classification="private")
    assert c.get(f"/api/trips/{x['id']}").json()["suggestion"] is None


def test_phone_recent_trips(server):
    c, trips = server
    first = c.get("/api/phone/trips", params={"device_id": "tel-test"}).json()
    assert first["trips"] == [] and first["max_id"] == max(t["id"] for t in trips)
    r = c.get("/api/phone/trips", params={"device_id": "tel-test", "after_id": trips[0]["id"]}).json()
    assert [t["id"] for t in r["trips"]] == [t["id"] for t in trips[1:]]
    assert r["trips"][0]["distance_km"] > 2.5
    assert c.get("/api/phone/trips", params={"device_id": "annan", "after_id": 0}).json()["trips"] == []
