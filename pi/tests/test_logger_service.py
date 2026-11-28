import sqlite3

import pytest

from korjournal.config import Config
from korjournal.db import open_db
from korjournal.logger.gps_reader import FileSource
from korjournal.logger.service import LoggerService

from tracks import Track


@pytest.fixture
def cfg(tmp_path):
    c = Config()
    c.db_path = str(tmp_path / "k.db")
    c.status_path = str(tmp_path / "status.json")
    c.commit_interval_s = 0  # skriv direkt i test
    return c


def run_file(cfg, track, path, power_cut_after=None):
    track_file = str(path)
    track.to_jsonl(track_file, power_cut_after)
    svc = LoggerService(cfg, FileSource(track_file))
    svc.run()


def test_trip_persisted_and_closed(cfg, tmp_path):
    tr = Track().stand(60).drive(4000).stand(400)
    run_file(cfg, tr, tmp_path / "a.jsonl")
    conn = open_db(cfg.db_path)
    trips = conn.execute("SELECT * FROM trips").fetchall()
    assert len(trips) == 1
    t = trips[0]
    assert t["status"] == "closed"
    assert abs(t["distance_m"] - 4000) < 100
    assert t["route_polyline"]
    d = conn.execute("SELECT * FROM trip_details WHERE trip_id = ?", (t["id"],)).fetchone()
    assert d["classification"] == "unclassified"
    n = conn.execute("SELECT COUNT(*) FROM gps_points WHERE ts BETWEEN ? AND ?", (t["start_ts"], t["end_ts"])).fetchone()[0]
    assert n > 70
    s = conn.execute("SELECT shutdown_kind FROM boot_sessions").fetchone()[0]
    assert s == "clean"


def test_raw_data_is_immutable(cfg, tmp_path):
    tr = Track().stand(60).drive(2000).stand(400)
    run_file(cfg, tr, tmp_path / "a.jsonl")
    conn = open_db(cfg.db_path)
    with pytest.raises(sqlite3.DatabaseError):
        conn.execute("UPDATE gps_points SET lat = 0")
    with pytest.raises(sqlite3.DatabaseError):
        conn.execute("DELETE FROM gps_points")
    with pytest.raises(sqlite3.DatabaseError):
        conn.execute("UPDATE trips SET distance_m = 1")
    with pytest.raises(sqlite3.DatabaseError):
        conn.execute("DELETE FROM trips")


def test_power_cut_then_resume_same_trip(cfg, tmp_path):
    tr = Track().stand(60).drive(3000)
    cut_at = len(tr.fixes)
    tr.gap(120)
    tr.stand(10).drive(3000).stand(400)
    fixes = tr.fixes

    first = Track()
    first.fixes = fixes[:cut_at]
    run_file(cfg, first, tmp_path / "a.jsonl", power_cut_after=cut_at - 1)

    conn = open_db(cfg.db_path)
    assert conn.execute("SELECT status FROM trips").fetchone()[0] == "open"
    conn.close()

    second = Track()
    second.fixes = fixes[cut_at:]
    run_file(cfg, second, tmp_path / "b.jsonl")
    conn = open_db(cfg.db_path)
    trips = conn.execute("SELECT * FROM trips").fetchall()
    assert len(trips) == 1
    assert trips[0]["status"] == "closed"
    assert abs(trips[0]["distance_m"] - 6000) < 200
    kinds = [r[0] for r in conn.execute("SELECT shutdown_kind FROM boot_sessions ORDER BY id")]
    assert kinds == ["power_loss", "clean"]
    assert conn.execute("PRAGMA integrity_check").fetchone()[0] == "ok"


def test_place_matching_sets_address(cfg, tmp_path):
    tr = Track().stand(60).drive(3000).stand(400)
    conn = open_db(cfg.db_path)
    conn.execute(
        "INSERT INTO places (name, kind, address, lat, lon, radius_m) VALUES ('Kontoret', 'office', 'Storgatan 1, Stockholm', ?, ?, 200)",
        (tr.fixes[0].lat, tr.fixes[0].lon),
    )
    conn.close()
    run_file(cfg, tr, tmp_path / "a.jsonl")
    conn = open_db(cfg.db_path)
    g = conn.execute("SELECT * FROM trip_geocode").fetchall()
    assert [(r["which"], r["address"]) for r in g] == [("start", "Kontoret, Storgatan 1, Stockholm")]
    assert conn.execute("SELECT start_place_id FROM trips").fetchone()[0] == 1
