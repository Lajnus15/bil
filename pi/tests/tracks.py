"""Hjälpare för syntetiska GPS-spår i tester."""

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
