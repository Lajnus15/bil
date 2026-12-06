from datetime import timedelta

from korjournal.config import TripConfig
from korjournal.trips.detector import Fix, TripDetector, TripEnded, TripStarted

from tracks import Track


def run(fixes, det=None):
    det = det or TripDetector(TripConfig())
    events = []
    for f in fixes:
        events.extend(det.process(f))
    return det, events


def starts(events):
    return [e for e in events if isinstance(e, TripStarted)]


def ends(events):
    return [e for e in events if isinstance(e, TripEnded)]


def test_single_trip_detected_with_distance_and_stats():
    tr = Track().stand(60).drive(5000, kmh=60).stand(400)
    det, ev = run(tr.fixes)
    assert len(starts(ev)) == 1
    assert len(ends(ev)) == 1
    end = ends(ev)[0]
    assert abs(end.stats.distance_m - 5000) < 100
    assert abs(end.stats.max_speed * 3.6 - 60) < 1
    # Starttid = sista stillastående sekund, sluttid = när bilen stannade.
    assert end.stats.start_ts == tr.fixes[59].ts
    duration = (end.end_ts - end.stats.start_ts).total_seconds()
    assert 290 < duration < 310
    assert end.reason == "stopped"
    assert det.trip is None


def test_short_stop_does_not_split_trip():
    tr = Track().stand(30).drive(2000).stand(180).drive(2000).stand(400)
    _, ev = run(tr.fixes)
    assert len(starts(ev)) == 1
    assert len(ends(ev)) == 1
    assert abs(ends(ev)[0].stats.distance_m - 4000) < 100


def test_long_stop_splits_trip():
    tr = Track().stand(30).drive(2000).stand(400).drive(2000).stand(400)
    _, ev = run(tr.fixes)
    assert len(starts(ev)) == 2
    assert len(ends(ev)) == 2


def test_gps_jitter_while_parked_is_not_a_trip_and_adds_no_distance():
    tr = Track().stand(1800, jitter_m=15)
    det, ev = run(tr.fixes)
    assert ev == []
    assert det.trip is None


def test_tunnel_gap_bridged():
    tr = Track().stand(30).drive(3000).gap(120, meters=2000).drive(3000).stand(400)
    _, ev = run(tr.fixes)
    assert len(starts(ev)) == 1
    end = ends(ev)[0]
    assert abs(end.stats.distance_m - 8000) < 150
    assert abs(end.stats.gap_distance_m - 2000) < 60


def test_long_gap_while_driving_far_bridged():
    # 15 min utan GPS men 15 km förflyttning → fortsatt körning.
    tr = Track().stand(30).drive(1000).gap(900, meters=15000).drive(1000).stand(400)
    _, ev = run(tr.fixes)
    assert len(starts(ev)) == 1


def test_jump_outlier_rejected():
    tr = Track().stand(30).drive(2000)
    bad = Fix(tr.t + timedelta(seconds=1), tr.lat + 0.05, tr.lon, speed=14, hdop=1)
    tr.t += timedelta(seconds=1)
    fixes = tr.fixes + [bad]
    tr.drive(1000).stand(400)
    fixes += tr.fixes[len(fixes) - 1:]
    _, ev = run(fixes)
    assert abs(ends(ev)[0].stats.distance_m - 3000) < 100


def test_bad_hdop_ignored():
    tr = Track().stand(30)
    noisy = [Fix(f.ts, f.lat + 0.01, f.lon, speed=20, hdop=20) for f in Track(t=tr.t).stand(60).fixes]
    _, ev = run(tr.fixes + noisy)
    assert ev == []


def test_power_cut_short_stop_continues_same_trip():
    """Tankstopp: tändning av 3 min (Pi:n strömlös), sedan vidare."""
    cfg = TripConfig()
    a = Track().stand(30).drive(3000)
    det, ev = run(a.fixes, TripDetector(cfg))
    stats = det.trip
    assert stats is not None
    # Ny Pi-start: ny detektor återställd från DB-värden.
    det2 = TripDetector(cfg)
    det2.restore_open_trip(stats)
    a.gap(180)
    b = Track(a.lat, a.lon, a.t).stand(20).drive(3000).stand(400)
    _, ev2 = run(b.fixes, det2)
    assert starts(ev2) == []
    assert len(ends(ev2)) == 1
    assert abs(ends(ev2)[0].stats.distance_m - 6000) < 150


def test_power_cut_long_park_closes_old_trip_and_starts_new():
    cfg = TripConfig()
    a = Track().stand(30).drive(3000)
    det, _ = run(a.fixes, TripDetector(cfg))
    stats = det.trip
    end_time = a.t
    det2 = TripDetector(cfg)
    det2.restore_open_trip(stats)
    a.gap(3 * 3600)
    b = Track(a.lat, a.lon, a.t).stand(30).drive(2000).stand(400)
    _, ev2 = run(b.fixes, det2)
    e = ends(ev2)
    assert len(e) == 2
    assert e[0].end_ts == end_time
    assert e[0].reason == "resume_stationary"
    assert len(starts(ev2)) == 1
    assert abs(e[1].stats.distance_m - 2000) < 80


def test_anchor_from_last_known_position_used_as_start():
    """Efter start kör bilen iväg innan GPS fått fix – startpunkten blir parkeringsplatsen."""
    det = TripDetector(TripConfig())
    park = Track()
    det.restore_anchor(park.lat, park.lon, park.t)
    tr = Track(park.lat, park.lon, park.t + timedelta(seconds=60))
    tr.gap(0, meters=300)
    tr.drive(2000).stand(400)
    _, ev = run(tr.fixes, det)
    s = starts(ev)[0]
    assert s.points[0].synthetic
    assert s.stats.start_lat == park.lat
    assert s.stats.start_ts == park.t


def test_slow_queue_creep_counts_as_moving():
    tr = Track().stand(30).drive(1000).drive(300, kmh=2.5).drive(1000).stand(400)
    _, ev = run(tr.fixes)
    assert len(starts(ev)) == 1
    assert abs(ends(ev)[0].stats.distance_m - 2300) < 120


def test_tunnel_queue_long_gap_short_distance_is_one_trip():
    """Kö i tunnel: GPS:en tappas under körning, 10 min utan fix och bara 150 m framåt → samma resa."""
    tr = Track().stand(30).drive(3000).gap(600, meters=150).drive(2000).stand(400)
    _, ev = run(tr.fixes)
    assert len(starts(ev)) == 1
    e = ends(ev)
    assert len(e) == 1 and e[0].reason == "stopped"
    assert abs(e[0].stats.distance_m - 5150) < 150


def test_gap_starting_while_stopped_still_splits():
    """Bilen har stannat (motorn igång) när GPS:en försvinner i 10 min → parkering, två resor."""
    tr = Track().stand(30).drive(3000).stand(60).gap(600, meters=20).stand(20).drive(2000).stand(400)
    _, ev = run(tr.fixes)
    assert len(starts(ev)) == 2
    assert len(ends(ev)) == 2


def test_power_cut_during_drive_gap_uses_normal_rules():
    """Strömmen bröts (bilen stängdes av) – ingen tunnelregel; 10 min på samma plats → ny resa."""
    cfg = TripConfig()
    a = Track().stand(30).drive(3000)
    det, _ = run(a.fixes, TripDetector(cfg))
    det2 = TripDetector(cfg)
    det2.restore_open_trip(det.trip)
    a.gap(600, meters=30)
    b = Track(a.lat, a.lon, a.t).stand(30).drive(2000).stand(400)
    _, ev = run(b.fixes, det2)
    assert len(ends(ev)) == 2
    assert ends(ev)[0].reason == "resume_stationary"
    assert len(starts(ev)) == 1


def test_gap_longer_than_max_still_ends_trip():
    tr = Track().stand(30).drive(3000).gap(2 * 3600, meters=100).stand(30).drive(2000).stand(400)
    _, ev = run(tr.fixes)
    assert len(starts(ev)) == 2


def _at_2hz(fixes):
    """Lägg in en mellanpunkt mellan varje fix (2 Hz, som VK-162 med standardinställningen)."""
    out = []
    for a, b in zip(fixes, fixes[1:]):
        out.append(a)
        if (b.ts - a.ts).total_seconds() == 1:
            out.append(Fix(a.ts + timedelta(milliseconds=500), (a.lat + b.lat) / 2, (a.lon + b.lon) / 2,
                           speed=a.speed, hdop=a.hdop))
    out.append(fixes[-1])
    return out


def test_two_hz_gives_same_trips_and_distance():
    tr = Track().stand(30).drive(3000).stand(120).drive(2000, kmh=20).stand(400)
    _, ev1 = run(tr.fixes)
    _, ev2 = run(_at_2hz(tr.fixes))
    assert len(starts(ev2)) == len(starts(ev1)) == 1
    d1, d2 = ends(ev1)[0].stats.distance_m, ends(ev2)[0].stats.distance_m
    assert abs(d1 - d2) < 30 and abs(d2 - 5000) < 120


def test_two_hz_parked_jitter_adds_no_distance():
    tr = Track().stand(30).drive(2000).stand(600, jitter_m=4)
    _, ev = run(_at_2hz(tr.fixes))
    assert len(starts(ev)) == 1
    assert abs(ends(ev)[0].stats.distance_m - 2000) < 80



def _walk_home(queue=False):
    """Kör 3 km, (kanske kö i gångfart på slutet), parkera, sitt kvar 20 s, gå 150 m hem."""
    tr = Track().stand(30).drive(3000, kmh=50)
    if queue:
        tr.stand(30).drive(80, kmh=5).stand(15).drive(120, kmh=6)
    tr.stand(20)
    car = (tr.lat, tr.lon, tr.t)
    tr.drive(150, kmh=5, bearing="E")
    left = tr.t - timedelta(seconds=60)      # första missade skanningen, en bit in i promenaden
    tr.stand(400)
    return tr, car, left


def test_walk_from_parked_car_not_part_of_trip():
    """Telefonen följer med föraren hem och säger när den slutade höra beaconen: resan slutar vid bilen."""
    tr, (lat, lon, _), left = _walk_home()
    det = TripDetector(TripConfig())
    det.car_left = left
    det, ev = run(tr.fixes, det)
    assert len(starts(ev)) == 1 and len(ends(ev)) == 1
    end = ends(ev)[0]
    # Samma resa utan promenad, som facit för sluttiden.
    park_ts = ends(run(Track().stand(30).drive(3000, kmh=50).stand(400).fixes)[1])[0].end_ts
    assert end.end_ts == park_ts
    assert abs(end.end_lat - lat) < 1e-6 and abs(end.end_lon - lon) < 1e-6
    assert abs(end.stats.distance_m - 3000) < 30
    assert end.reason == "stopped+walk"
    assert det.trip is None and det.car_left is None


def test_walk_without_word_from_phone_is_kept():
    """Utan besked om att telefonen lämnat bilen kortas inget av (det kan lika gärna vara en kö)."""
    tr, _, _ = _walk_home()
    _, ev = run(tr.fixes)
    assert len(ends(ev)) == 1
    assert abs(ends(ev)[0].stats.distance_m - 3150) < 40


def test_queue_before_parking_is_kept():
    """Kö i gångfart med stopp precis före parkeringen: bara promenaden efter sista stoppet tas bort."""
    tr, (lat, lon, _), left = _walk_home(queue=True)
    det = TripDetector(TripConfig())
    det.car_left = left
    _, ev = run(tr.fixes, det)
    end = ends(ev)[0]
    assert abs(end.stats.distance_m - 3200) < 40
    assert abs(end.end_lat - lat) < 1e-6 and abs(end.end_lon - lon) < 1e-6


def test_queue_with_beacon_flake_earlier_is_not_cut():
    """Ett gammalt besked (före resan) gäller inte."""
    tr, _, _ = _walk_home(queue=True)
    det = TripDetector(TripConfig())
    det.car_left = tr.fixes[0].ts - timedelta(minutes=30)
    _, ev = run(tr.fixes, det)
    assert abs(ends(ev)[0].stats.distance_m - 3350) < 50


def test_walk_then_drive_away_is_one_more_trip_from_car():
    tr = Track().stand(30).drive(3000).stand(20).drive(150, kmh=5, bearing="E").stand(600)
    tr.drive(150, kmh=5, bearing="W").stand(10).drive(2000).stand(400)
    _, ev = run(tr.fixes)
    # Promenaderna startar ingen egen resa.
    assert len(starts(ev)) == 2 and len(ends(ev)) == 2


def _ended(tr, left):
    det = TripDetector(TripConfig())
    det.car_left = left
    _, ev = run(tr.fixes, det)
    assert len(ends(ev)) == 1
    return ends(ev)[0]


def test_walk_from_parking_garage_without_stop_fix():
    """P-hus: GPS:en tappas när bilen kör in, och ute igen går föraren direkt (inget stopp med fix).
    Resan slutar där GPS:en tappades, inte vid lägenheten."""
    tr = Track().stand(30).drive(3000, kmh=50).drive(60, kmh=15)
    car = (tr.lat, tr.lon)
    tr.gap(60, meters=40, bearing="E").drive(300, kmh=5, bearing="E")
    left = tr.t - timedelta(seconds=120)
    tr.stand(400)
    end = _ended(tr, left)
    assert abs(end.end_lat - car[0]) < 1e-6 and abs(end.end_lon - car[1]) < 1e-6
    assert abs(end.stats.distance_m - 3060) < 30
    assert 300 < end.walk_m < 400 and end.reason == "stopped+walk"


def test_walk_without_any_stop_ends_at_last_car_speed():
    """Bilen bromsar in och föraren går direkt – ingen fix under stoppgränsen hinner komma."""
    tr = Track().stand(30).drive(3000, kmh=50).drive(30, kmh=12)
    car = (tr.lat, tr.lon)
    tr.drive(250, kmh=5, bearing="E")
    left = tr.t - timedelta(seconds=60)
    tr.stand(400)
    end = _ended(tr, left)
    assert abs(end.end_lat - car[0]) < 1e-6 and abs(end.end_lon - car[1]) < 1e-6
    assert abs(end.stats.distance_m - 3030) < 30 and end.reason == "stopped+walk"


def test_walk_home_with_indoor_jitter_is_cut():
    """400 m promenad och sedan GPS-brus inne i lägenheten: brusets sträcka stoppar inte avkortningen."""
    tr = Track().stand(30).drive(3000, kmh=50).stand(20)
    car = (tr.lat, tr.lon)
    tr.drive(400, kmh=5, bearing="E")
    left = tr.t - timedelta(seconds=200)
    for _ in range(8):
        tr.stand(30, jitter_m=15).drive(40, kmh=4, bearing="E").drive(40, kmh=4, bearing="W")
    tr.stand(400)
    end = _ended(tr, left)
    assert abs(end.end_lat - car[0]) < 1e-6 and abs(end.end_lon - car[1]) < 1e-6
    assert abs(end.stats.distance_m - 3000) < 30


def test_too_long_walk_is_not_cut_and_says_why():
    tr = Track().stand(30).drive(3000, kmh=50).stand(20).drive(1200, kmh=5, bearing="E")
    left = tr.t - timedelta(seconds=600)
    tr.stand(400)
    end = _ended(tr, left)
    assert end.reason == "stopped+walk-skipped:far"
    assert abs(end.stats.distance_m - 4200) < 50


def test_bluetooth_flake_while_driving_is_not_cut():
    """Telefonen tappade beaconen en stund under körningen men satt kvar i bilen."""
    tr = Track().stand(30).drive(3000, kmh=50)
    left = tr.t - timedelta(seconds=20)
    tr.drive(400, kmh=40).stand(400)
    end = _ended(tr, left)
    assert end.reason == "stopped+walk-skipped:drove-after-left"
    assert abs(end.stats.distance_m - 3400) < 40
