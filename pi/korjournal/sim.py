"""Simulering av GPS-spår – används i tester och för demodata."""

from __future__ import annotations

import json
import math
from datetime import datetime, timedelta, timezone

from korjournal.logger.trip_detector import Fix

T0 = datetime(2026, 3, 2, 7, 30, tzinfo=timezone.utc)
M_PER_DEG_LAT = 111_195.0


class Track:
    """Bygger en följd av fixar, 1 Hz, längs nord-sydlig/öst-västlig riktning."""

    def __init__(self, lat=59.3293, lon=18.0686, t=T0):
        self.lat, self.lon, self.t = lat, lon, t
        self.fixes: list[Fix] = []

    def _emit(self, speed, hdop=1.0):
        self.fixes.append(Fix(self.t, self.lat, self.lon, speed=speed, hdop=hdop))

    def stand(self, seconds, jitter_m=0.0):
        for i in range(int(seconds)):
            j = jitter_m * math.sin(i * 1.7) / M_PER_DEG_LAT
            self.fixes.append(Fix(self.t, self.lat + j, self.lon, speed=0.1 if jitter_m else 0.0, hdop=1.2))
            self.t += timedelta(seconds=1)
        return self

    def drive(self, meters, kmh=50.0, bearing="N"):
        v = kmh / 3.6
        steps = int(round(meters / v))
        for _ in range(steps):
            self.t += timedelta(seconds=1)
            dlat = v / M_PER_DEG_LAT
            dlon = v / (M_PER_DEG_LAT * math.cos(math.radians(self.lat)))
            if bearing == "N":
                self.lat += dlat
            elif bearing == "S":
                self.lat -= dlat
            elif bearing == "E":
                self.lon += dlon
            else:
                self.lon -= dlon
            self._emit(v)
        return self

    def gap(self, seconds, meters=0.0, bearing="N"):
        """Inga fixar under `seconds`; bilen förflyttas `meters`."""
        self.t += timedelta(seconds=seconds)
        if bearing == "N":
            self.lat += meters / M_PER_DEG_LAT
        else:
            self.lon += meters / (M_PER_DEG_LAT * math.cos(math.radians(self.lat)))
        return self

    def to_jsonl(self, path, power_cut_after: int | None = None):
        with open(path, "w") as fh:
            for i, f in enumerate(self.fixes):
                if power_cut_after is not None and i == power_cut_after:
                    fh.write(json.dumps({"class": "_POWER_CUT"}) + "\n")
                    break
                fh.write(json.dumps({
                    "class": "TPV", "mode": 3, "time": f.ts.isoformat().replace("+00:00", "Z"),
                    "lat": f.lat, "lon": f.lon, "speed": f.speed, "hdop": f.hdop,
                }) + "\n")


# ---------------------------------------------------------------------------- demodata
def _towards(track: Track, lat: float, lon: float, kmh: float) -> None:
    """Kör rakt mot en punkt med given hastighet (1 Hz)."""
    v = kmh / 3.6
    while True:
        dy = (lat - track.lat) * M_PER_DEG_LAT
        dx = (lon - track.lon) * M_PER_DEG_LAT * math.cos(math.radians(track.lat))
        d = math.hypot(dx, dy)
        if d < v:
            track.t += timedelta(seconds=1)
            track.lat, track.lon = lat, lon
            track._emit(v)
            return
        track.t += timedelta(seconds=1)
        track.lat += (dy / d) * v / M_PER_DEG_LAT
        track.lon += (dx / d) * v / (M_PER_DEG_LAT * math.cos(math.radians(track.lat)))
        track._emit(v)


DEMO_PLACES = {
    "Hem": (59.3601, 18.0005, "home", "Råsundavägen 12, Solna", None, None),
    "Kontoret": (59.4031, 17.9445, "office", "Kistagången 20, Kista", None, None),
    "Acme AB": (59.3136, 18.0742, "customer", "Götgatan 45, Stockholm", "Acme AB", "Serviceavtal – kvartalsmöte"),
    "Nordbygg": (59.3110, 18.1630, "customer", "Värmdövägen 84, Nacka", "Nordbygg AB", "Projektmöte"),
    "Täby Centrum": (59.4439, 18.0687, "other", "Stora Marknadsvägen 15, Täby", None, None),
}

# Rutter som listor av mellanpunkter (lat, lon, km/h)
DEMO_ROUTES = {
    ("Hem", "Kontoret"): [(59.3680, 17.9900, 50), (59.3850, 17.9600, 90), (59.3990, 17.9480, 50)],
    ("Kontoret", "Acme AB"): [(59.3850, 17.9600, 70), (59.3480, 18.0280, 70), (59.3300, 18.0600, 50), (59.3200, 18.0720, 40)],
    ("Acme AB", "Nordbygg"): [(59.3150, 18.1000, 50), (59.3120, 18.1350, 70)],
    ("Nordbygg", "Kontoret"): [(59.3150, 18.1000, 70), (59.3480, 18.0280, 80), (59.3850, 17.9600, 90)],
    ("Kontoret", "Hem"): [(59.3990, 17.9480, 50), (59.3850, 17.9600, 90), (59.3680, 17.9900, 50)],
    ("Hem", "Täby Centrum"): [(59.3800, 18.0300, 70), (59.4200, 18.0550, 90)],
    ("Täby Centrum", "Hem"): [(59.4200, 18.0550, 90), (59.3800, 18.0300, 70)],
    ("Hem", "Acme AB"): [(59.3480, 18.0280, 60), (59.3300, 18.0600, 50)],
    ("Acme AB", "Hem"): [(59.3300, 18.0600, 50), (59.3480, 18.0280, 60)],
}

DEMO_DAYS = [
    [("Hem", "Kontoret", 7.75), ("Kontoret", "Acme AB", 10.0), ("Acme AB", "Nordbygg", 13.0), ("Nordbygg", "Kontoret", 15.0), ("Kontoret", "Hem", 17.0)],
    [("Hem", "Kontoret", 8.0), ("Kontoret", "Hem", 16.5), ("Hem", "Täby Centrum", 18.0), ("Täby Centrum", "Hem", 19.5)],
    [("Hem", "Acme AB", 8.5), ("Acme AB", "Hem", 12.0)],
    [("Hem", "Täby Centrum", 11.0), ("Täby Centrum", "Hem", 13.0)],
]


def demo_sessions(days: int = 21, end: datetime | None = None, tz: str = "Europe/Stockholm") -> list[list[Fix]]:
    """En lista med 'sessioner' (Pi:n strömsatt) med realistiska resor de senaste dagarna."""
    from zoneinfo import ZoneInfo
    zone = ZoneInfo(tz)
    end = end or datetime.now(zone)
    sessions: list[list[Fix]] = []
    for i in range(days, 0, -1):
        day = (end - timedelta(days=i)).date()
        wd = day.weekday()
        plan = DEMO_DAYS[3] if wd >= 5 and i % 2 == 0 else ([] if wd >= 5 else DEMO_DAYS[i % 3])
        for n, (a, b, hour) in enumerate(plan):
            start_local = datetime(day.year, day.month, day.day, int(hour), int((hour % 1) * 60), (i * 7 + n * 13) % 60, tzinfo=zone)
            lat, lon = DEMO_PLACES[a][0], DEMO_PLACES[a][1]
            tr = Track(lat, lon, start_local.astimezone(timezone.utc))
            tr.stand(40)                                   # motorn igång, GPS-fix
            for (wlat, wlon, kmh) in DEMO_ROUTES[(a, b)]:
                _towards(tr, wlat, wlon, kmh)
                if (i + n) % 4 == 0 and kmh <= 50:
                    tr.stand(45)                           # rödljus/kö
            if (a, b) == ("Kontoret", "Acme AB") and i % 2:
                tr.gap(60, 0)                              # tunnel utan GPS
            _towards(tr, DEMO_PLACES[b][0], DEMO_PLACES[b][1], 30)
            tr.stand(20)                                   # parkerar, tändning av → strömavbrott
            sessions.append(tr.fixes)
    return sessions


def demo_places():
    return [dict(name=k, lat=v[0], lon=v[1], kind=v[2], address=v[3], default_customer=v[4], default_purpose=v[5])
            for k, v in DEMO_PLACES.items()]
