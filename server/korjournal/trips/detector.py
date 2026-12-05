"""Resedetektering – ren tillståndsmaskin utan I/O, så att den kan testas fullt ut.

Indata är telefonens GPS-fixar i tidsordning. Utdata är händelser som servern
sparar (se ``store.py``):

* ``TripStarted``  – en resa har påbörjats. Innehåller startpunkt (ankarpunkten,
  dvs. sista stillastående position) och de fixar som buffrats sedan dess.
* ``PointAdded``   – en fix ingår i pågående resa (med sträcka som adderats).
* ``TripEnded``    – resan har avslutats (tid och position då bilen stannade).

Tillstånd:

* IDLE    – ingen resa pågår. Ankarpunkt = var bilen står.
* MOVING  – resa pågår.
* STOPPED – resa pågår men bilen står still; avslutas efter ``stop_timeout_s``.

Ny session (telefonen tappade beaconen en stund) eller omstart av servern: en öppen resa
återställs med ``restore_open_trip``. Nästa fix behandlas som ett GPS-bortfall och regeln för
bortfall avgör om resan fortsätter (t.ex. kort tankstopp) eller avslutas.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime
from typing import Union

from ..config import TripConfig
from ..geo import haversine_m

KMH = 1 / 3.6
# Gång: fart över detta (två fixar i rad) räknas som bilkörning. Under det kan det vara föraren som
# går från den parkerade bilen med telefonen.
WALK_MAX_KMH = 9.0
# Har telefonen rört sig minst så här långt i gångfart efter att bilen stannat, slutar resan där bilen stod.
WALK_MIN_M = 25.0
# Längre än så hinner man inte gå innan telefonen slutar logga (5 min); längre i låg fart är bilkö.
WALK_MAX_M = 500.0


@dataclass
class Fix:
    ts: datetime
    lat: float
    lon: float
    speed: float | None = None   # m/s
    heading: float | None = None
    alt: float | None = None
    hdop: float | None = None
    mode: int = 3
    after_gap: bool = False
    synthetic: bool = False


@dataclass
class TripStats:
    start_ts: datetime
    start_lat: float
    start_lon: float
    last_ts: datetime
    last_lat: float
    last_lon: float
    distance_m: float = 0.0
    gap_distance_m: float = 0.0
    moving_s: float = 0.0
    max_speed: float = 0.0


@dataclass
class TripStarted:
    stats: TripStats
    points: list[Fix]            # ankarpunkt (synthetic) + buffrade fixar


@dataclass
class PointAdded:
    fix: Fix
    stats: TripStats


@dataclass
class TripEnded:
    stats: TripStats
    end_ts: datetime
    end_lat: float
    end_lon: float
    reason: str                  # 'stopped', 'gap', 'resume_stationary'


Event = Union[TripStarted, PointAdded, TripEnded]

IDLE, MOVING, STOPPED = "idle", "moving", "stopped"


@dataclass
class _Anchor:
    lat: float
    lon: float
    ts: datetime


class TripDetector:
    def __init__(self, cfg: TripConfig | None = None):
        self.cfg = cfg or TripConfig()
        self.state = IDLE
        self.anchor: _Anchor | None = None
        self.trip: TripStats | None = None
        self.last_fix: Fix | None = None          # senast accepterade fix
        self._last_dist_pos: tuple[float, float] | None = None
        self._moving_since: datetime | None = None
        self._pending: list[Fix] = []             # fixar i IDLE sedan ankarpunkten
        self._stop_since: datetime | None = None
        self._stop_pos: tuple[float, float] | None = None
        # Ungefärlig tidpunkt då enheten (och därmed bilen) startades. Används som starttid
        # när bilen kör iväg innan GPS:en hunnit få fix.
        self.session_start: datetime | None = None
        # Sant efter ett strömavbrott (bilen har stängts av) tills nästa fix har behandlats.
        self._restored = False
        # Där bilen senast stannade efter körning: (tid, lat, lon, sträcka, bortfallssträcka, körtid).
        # Nollställs när bilen kör igen; används för att inte räkna promenaden från bilen.
        self._park: tuple | None = None
        self._fast_count = 0

    # ------------------------------------------------------------------ återställning
    def restore_anchor(self, lat: float, lon: float, ts: datetime) -> None:
        """Sista kända position från föregående körning (bilen har stått där)."""
        self.anchor = _Anchor(lat, lon, ts)

    def restore_open_trip(self, stats: TripStats) -> None:
        """Återuppta en resa som var öppen när strömmen bröts."""
        self.trip = stats
        self.state = STOPPED
        self._stop_since = stats.last_ts
        self._stop_pos = (stats.last_lat, stats.last_lon)
        self.last_fix = Fix(stats.last_ts, stats.last_lat, stats.last_lon, speed=0.0)
        self._last_dist_pos = (stats.last_lat, stats.last_lon)
        self._restored = True

    # ------------------------------------------------------------------ filter
    def _valid(self, fix: Fix) -> bool:
        c = self.cfg
        if fix.mode < 2:
            return False
        if fix.hdop is not None and fix.hdop > c.max_hdop:
            return False
        if not (-90 <= fix.lat <= 90 and -180 <= fix.lon <= 180):
            return False
        if self.last_fix is not None:
            dt = (fix.ts - self.last_fix.ts).total_seconds()
            if dt <= 0:
                return False
            d = haversine_m(self.last_fix.lat, self.last_fix.lon, fix.lat, fix.lon)
            # Orimligt hopp (multipath m.m.). Vid långa luckor är kontrollen inte meningsfull.
            if dt < self.cfg.gap_threshold_s and d / dt > c.max_speed_kmh * KMH:
                return False
        return True

    @staticmethod
    def _speed(fix: Fix, prev: Fix | None) -> float:
        if fix.speed is not None:
            return fix.speed
        if prev is None:
            return 0.0
        dt = (fix.ts - prev.ts).total_seconds()
        return haversine_m(prev.lat, prev.lon, fix.lat, fix.lon) / dt if dt > 0 else 0.0

    # ------------------------------------------------------------------ huvudlogik
    def process(self, fix: Fix) -> list[Event]:
        if not self._valid(fix):
            return []
        events: list[Event] = []
        prev = self.last_fix
        gap = (fix.ts - prev.ts).total_seconds() if prev else 0.0

        if self.trip is not None and prev is not None and gap > self.cfg.gap_threshold_s:
            fix.after_gap = True
            # GPS:en tappades under körning och bilen har inte stängts av: tunnel/garage, inte parkering.
            moving_at_loss = (self.state == MOVING and not self._restored
                              and (prev.speed is None or prev.speed >= self.cfg.start_speed_kmh * KMH))
            if not self._continue_after_gap(fix, prev, gap, moving_at_loss):
                end = self._end_trip("gap" if self.state == MOVING else "resume_stationary")
                events.append(end)
                # Bilen stod på slutpositionen; den blir ny ankarpunkt.
                anchor_ts = fix.ts
                if self.session_start is not None and end.end_ts < self.session_start < fix.ts:
                    anchor_ts = self.session_start
                self.anchor = _Anchor(end.end_lat, end.end_lon, anchor_ts)
                prev = None
        elif self.trip is None and prev is not None and gap > self.cfg.gap_threshold_s:
            fix.after_gap = True

        self.last_fix = fix
        self._restored = False
        if self.trip is None:
            events.extend(self._process_idle(fix, prev))
        else:
            events.extend(self._process_trip(fix, prev, gap))
        return events

    def _continue_after_gap(self, fix: Fix, prev: Fix, gap: float, moving_at_loss: bool = False) -> bool:
        c = self.cfg
        d = haversine_m(prev.lat, prev.lon, fix.lat, fix.lon)
        if gap > c.max_gap_continue_s:
            return False
        if gap <= c.merge_gap_s:
            return True                      # kort bortfall/stopp → samma resa
        if moving_at_loss:
            return True                      # tappad under körning utan avstängning (t.ex. kö i tunnel)
        if d < c.resume_radius_m:
            return False                     # långt uppehåll på samma plats → resan var slut
        # Långt bortfall men bilen har förflyttat sig: tunnel/garage under körning?
        return d / gap >= c.gap_min_avg_speed_kmh * KMH

    def _process_idle(self, fix: Fix, prev: Fix | None) -> list[Event]:
        c = self.cfg
        if self.anchor is None:
            self.anchor = _Anchor(fix.lat, fix.lon, fix.ts)
        speed = self._speed(fix, prev)
        dist_from_anchor = haversine_m(self.anchor.lat, self.anchor.lon, fix.lat, fix.lon)

        # Långt från ankarpunkten räcker som start bara efter ett bortfall (bilen flyttades utan fix),
        # inte när telefonen går därifrån i gångfart (föraren på väg från den parkerade bilen).
        jumped = dist_from_anchor >= c.start_distance_m and (prev is None or fix.after_gap)
        if speed >= c.start_speed_kmh * KMH:
            if self._moving_since is None:
                self._moving_since = fix.ts
            self._pending.append(fix)
        elif jumped:
            self._pending.append(fix)
        else:
            # Står still: uppdatera ankarets tid, släng buffert.
            self._moving_since = None
            self._pending.clear()
            self.anchor.ts = fix.ts
            return []

        moving_long = self._moving_since is not None and (
            (fix.ts - self._moving_since).total_seconds() >= c.start_duration_s
        )
        if moving_long or (jumped and self._pending):
            return [self._start_trip()]
        return []

    def _start_trip(self) -> TripStarted:
        a = self.anchor
        assert a is not None
        first = self._pending[0]
        if haversine_m(a.lat, a.lon, first.lat, first.lon) <= self.cfg.anchor_max_distance_m:
            start = Fix(a.ts, a.lat, a.lon, speed=0.0, synthetic=True)
        else:
            start = first
        stats = TripStats(start.ts, start.lat, start.lon, start.ts, start.lat, start.lon)
        self.trip = stats
        self.state = MOVING
        self._last_dist_pos = (start.lat, start.lon)
        points = [start] + [p for p in self._pending if p is not start]
        prev = start
        for p in points[1:]:
            self._accumulate(p, prev, (p.ts - prev.ts).total_seconds())
            prev = p
        self._pending = []
        self._moving_since = None
        self.anchor = None
        return TripStarted(stats, points)

    def _accumulate(self, fix: Fix, prev: Fix, dt: float) -> None:
        t = self.trip
        assert t is not None
        speed = self._speed(fix, prev)
        lp = self._last_dist_pos or (prev.lat, prev.lon)
        d = haversine_m(lp[0], lp[1], fix.lat, fix.lon)
        if fix.after_gap:
            t.distance_m += d
            t.gap_distance_m += d
            self._last_dist_pos = (fix.lat, fix.lon)
        elif speed >= self.cfg.stop_speed_kmh * KMH or d >= self.cfg.min_step_m * 3:
            t.distance_m += d
            self._last_dist_pos = (fix.lat, fix.lon)
        elif d >= self.cfg.min_step_m and speed > 0.5:
            t.distance_m += d
            self._last_dist_pos = (fix.lat, fix.lon)
        if speed >= self.cfg.stop_speed_kmh * KMH and not fix.after_gap:
            t.moving_s += max(0.0, dt)
        if not fix.after_gap and fix.speed is not None:
            t.max_speed = max(t.max_speed, fix.speed)
        t.last_ts, t.last_lat, t.last_lon = fix.ts, fix.lat, fix.lon

    def _process_trip(self, fix: Fix, prev: Fix | None, gap: float) -> list[Event]:
        c = self.cfg
        assert self.trip is not None
        if prev is None:
            prev = Fix(self.trip.last_ts, self.trip.last_lat, self.trip.last_lon, speed=0.0)
        self._accumulate(fix, prev, gap)
        events: list[Event] = [PointAdded(fix, self.trip)]
        speed = self._speed(fix, prev)
        self._track_park(fix, speed)

        if speed < c.stop_speed_kmh * KMH:
            if self.state == MOVING or self._stop_pos is None:
                self.state = STOPPED
                self._stop_since = fix.ts
                self._stop_pos = (fix.lat, fix.lon)
            elif haversine_m(self._stop_pos[0], self._stop_pos[1], fix.lat, fix.lon) >= c.start_distance_m:
                # Krypkörning bort från stoppunkten räknas som rörelse.
                self.state = MOVING
                self._stop_since = None
                self._stop_pos = None
        else:
            self.state = MOVING
            self._stop_since = None
            self._stop_pos = None

        if self.state == STOPPED and self._stop_since is not None:
            if (fix.ts - self._stop_since).total_seconds() >= c.stop_timeout_s:
                end = self._end_trip("stopped")
                self.anchor = _Anchor(end.end_lat, end.end_lon, fix.ts)
                events.append(end)
        return events

    def _track_park(self, fix: Fix, speed: float) -> None:
        """Minns var bilen stannade; glöms när bilen kör igen (bilfart två fixar i rad)."""
        t = self.trip
        assert t is not None
        if speed >= WALK_MAX_KMH * KMH and not fix.after_gap:
            self._fast_count += 1
            if self._fast_count >= 2:
                self._park = None
            return
        self._fast_count = 0
        if self._park is None and speed < self.cfg.stop_speed_kmh * KMH and fix.ts > t.start_ts:
            self._park = (fix.ts, fix.lat, fix.lon, t.distance_m, t.gap_distance_m, t.moving_s)

    def _end_trip(self, reason: str) -> TripEnded:
        t = self.trip
        assert t is not None
        if self._stop_since is not None and self._stop_pos is not None:
            end_ts, (end_lat, end_lon) = self._stop_since, self._stop_pos
        else:
            end_ts, end_lat, end_lon = t.last_ts, t.last_lat, t.last_lon
        park = self._park
        if park is not None and WALK_MIN_M <= haversine_m(park[1], park[2], end_lat, end_lon) <= WALK_MAX_M \
                and t.distance_m - park[3] <= WALK_MAX_M * 1.5:
            # Efter att bilen stannade har telefonen bara rört sig i gångfart: föraren gick från bilen.
            # Resan slutar där bilen parkerades; promenaden ingår inte i sträckan.
            end_ts, end_lat, end_lon = park[0], park[1], park[2]
            t.distance_m, t.gap_distance_m, t.moving_s = park[3], park[4], park[5]
            t.last_ts, t.last_lat, t.last_lon = end_ts, end_lat, end_lon
            reason += "+walk"
        ev = TripEnded(t, end_ts, end_lat, end_lon, reason)
        self._park = None
        self._fast_count = 0
        self.trip = None
        self.state = IDLE
        self._stop_since = None
        self._stop_pos = None
        self._last_dist_pos = None
        self._pending = []
        self._moving_since = None
        return ev

    def force_end(self, reason: str = "manual") -> TripEnded | None:
        """Avsluta pågående resa (t.ex. vid kontrollerad avstängning när ett stopp redan pågått)."""
        if self.trip is None:
            return None
        return self._end_trip(reason)
