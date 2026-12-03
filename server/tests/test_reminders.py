"""Påminnelser: oklassade resor i avslutade månader och mätarställning vid årsskiftet."""

from datetime import date

from korjournal.db import open_db
from korjournal.journal import Journal

from tracks import Track, log_track, login, make_cfg


def _j(cfg):
    return Journal(open_db(cfg.db_path), cfg.timezone)


def test_reminders(tmp_path):
    cfg = make_cfg(tmp_path / "s")
    # Två resor i mars 2026.
    log_track(cfg, Track().stand(60).drive(3000).stand(400).drive(3000, bearing="S").stand(400))
    j = _j(cfg)

    # Under mars: månaden är inte slut – ingen påminnelse om oklassade resor än.
    r = j.reminders(date(2026, 3, 20))
    assert r["unclassified"] == [] and r["odometer_missing"] == [{"year": 2026, "kind": "year_start"}]

    r = j.reminders(date(2026, 4, 2))
    assert r["unclassified"] == [{"year": 2026, "month": 3, "count": 2}] and r["unclassified_total"] == 2

    tid = j.list_trips()[0]["id"]
    j.update_trip(tid, {"classification": "private"})
    j.set_odometer(2026, "year_start", 10000)
    r = j.reminders(date(2026, 4, 2))
    assert r["unclassified_total"] == 1 and r["odometer_missing"] == []
    assert not r["year_change"] and j.reminders(date(2026, 12, 30))["year_change"]

    # Nytt år: mätarställningen vid slutet av 2026 saknas.
    assert j.reminders(date(2027, 1, 3))["odometer_missing"] == [{"year": 2026, "kind": "year_end"}]

    c = login(cfg)
    assert c.get("/api/reminders").status_code == 200
