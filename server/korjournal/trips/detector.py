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
# Promenad från bilen: telefonen loggar tills den märker att beaconen i bilen är borta, och följer
# under tiden med föraren. Resan kortas bara av när telefonen säger att den lämnat bilen (car_left),
# aldrig av farten ensam – en bilkö i gångfart ser likadan ut. Var bilen parkerades: sista stoppet,
# annars punkten före ett GPS-bortfall (p-hus/garage), annars sista punkten i bilfart.
# Fart över detta två fixar i rad är bilkörning (stoppen före glöms).
WALK_MAX_KMH = 9.0
# Kortare förflyttning än så efter stoppet bryr vi oss inte om; längre än så är ingen promenad.
WALK_MIN_M = 10.0
WALK_MAX_M = 800.0
MAX_STOPS = 50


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
    reason: str                  # 'stopped', 'gap', 'resume_stationary' (+ '+walk')
    walk_m: float = 0.0          # bortklippt promenad efter parkeringen
    car_left: datetime | None = None   # telefonens besked om att den lämnat bilen, när resan stängdes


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
        # Stopp sedan senaste bilfarten: (tid, lat, lon, sträcka, bortfallssträcka, körtid) där farten
        # gick under stoppgränsen. Nollställs när bilen kör igen.
        self._stops: list[tuple] = []
        # Sista punkten i bilfart, och punkten före ett GPS-bortfall efter den (bilen körde in i ett
        # p-hus/garage) – samma form som stoppen. Används när inget stopp hann registreras.
        self._last_car: tuple | None = None
        self._gap_park: tuple | None = None
        self._last_drive_ts: datetime | None = None     # senaste gången bilfart två fixar i rad
        self._fast_count = 0
        self._was_still = False
        # När telefonen märkte att den lämnat bilen (beaconen hördes inte längre), annars None.
        self.car_left: datetime | None = None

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
        if fix.after_gap and self._last_car is not None and not self._stops and self._gap_park is None:
            # GPS:en tappades efter bilfarten utan att bilen hunnit stå still med fix (t.ex. inkörning i
            # p-hus): bilen parkerades troligen där sista punkten före bortfallet togs.
            t = self.trip
            self._gap_park = (prev.ts, prev.lat, prev.lon, t.distance_m, t.gap_distance_m, t.moving_s)
        self._accumulate(fix, prev, gap)
        events: list[Event] = [PointAdded(fix, self.trip)]
        speed = self._speed(fix, prev)
        self._track_stops(fix, speed)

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

    def _track_stops(self, fix: Fix, speed: float) -> None:
        """Minns var bilen (eller telefonen) stannat sedan senaste bilfarten."""
        t = self.trip
        assert t is not None
        if speed >= WALK_MAX_KMH * KMH and not fix.after_gap:
            self._fast_count += 1
            if self._fast_count >= 2:
                self._stops = []
                self._gap_park = None
                self._last_drive_ts = fix.ts
            self._last_car = (fix.ts, fix.lat, fix.lon, t.distance_m, t.gap_distance_m, t.moving_s)
            self._was_still = False
            return
        self._fast_count = 0
        still = speed < self.cfg.stop_speed_kmh * KMH
        if still and not self._was_still and fix.ts > t.start_ts:
            self._stops.append((fix.ts, fix.lat, fix.lon, t.distance_m, t.gap_distance_m, t.moving_s))
            del self._stops[:-MAX_STOPS]
        self._was_still = still

    def _walk_start(self, end_lat: float, end_lon: float) -> tuple[tuple | None, str]:
        """Där föraren lämnade bilen, om telefonen sagt att den gjort det, och annars varför inte.

        Bilen parkerades (i den ordningen):
        1. där GPS:en tappades efter bilfarten utan att bilen stått still med fix (p-hus/garage),
        2. vid det sista stoppet innan telefonen slutade höra beaconen – föraren satt i bilen när den
           stannade, så det stoppet ligger alltid före; ett senare stopp kan bara vara en paus under promenaden,
        3. vid sista punkten i bilfart (föraren gick direkt utan att något stopp registrerades).
        Alla ligger efter sista bilfarten, så resan kortas aldrig av mitt i en körning."""
        t = self.trip
        left = self.car_left
        if left is None or t is None or left <= t.start_ts:
            return None, ""
        if self._last_drive_ts is not None and self._last_drive_ts > left:
            return None, "drove-after-left"     # glapp i Bluetooth: telefonen satt kvar i bilen
        before = [s for s in self._stops if s[0] <= left]
        if self._gap_park is not None and self._gap_park[0] <= left:
            park = self._gap_park
        elif before:
            park = before[-1]
        elif self._last_car is not None and self._last_car[0] <= left:
            park = self._last_car
        else:
            return None, "no-park"
        d = haversine_m(park[1], park[2], end_lat, end_lon)
        if d < WALK_MIN_M:
            return None, "near"
        if d > WALK_MAX_M:
            return None, "far"
        return park, ""

    def _end_trip(self, reason: str) -> TripEnded:
        t = self.trip
        assert t is not None
        if self._stop_since is not None and self._stop_pos is not None:
            end_ts, (end_lat, end_lon) = self._stop_since, self._stop_pos
        else:
            end_ts, end_lat, end_lon = t.last_ts, t.last_lat, t.last_lon
        park, why = self._walk_start(end_lat, end_lon)
        if why:
            reason += f"+walk-skipped:{why}"
        walk_m = 0.0
        if park is not None:
            walk_m = max(0.0, t.distance_m - park[3])
            # Föraren gick från bilen med telefonen: resan slutar där bilen parkerades,
            # och promenaden ingår inte i sträckan.
            end_ts, end_lat, end_lon = park[0], park[1], park[2]
            t.distance_m, t.gap_distance_m, t.moving_s = park[3], park[4], park[5]
            t.last_ts, t.last_lat, t.last_lon = end_ts, end_lat, end_lon
            reason += "+walk"
        ev = TripEnded(t, end_ts, end_lat, end_lon, reason, walk_m, self.car_left)
        self._stops = []
        self._last_car = None
        self._gap_park = None
        self._last_drive_ts = None
        self._fast_count = 0
        self._was_still = False
        self.car_left = None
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
