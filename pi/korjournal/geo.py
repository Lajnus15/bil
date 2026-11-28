"""Geografiska hjälpfunktioner."""

from __future__ import annotations

import math
from typing import Iterable, Sequence

EARTH_RADIUS_M = 6_371_008.8


def haversine_m(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp = p2 - p1
    dl = math.radians(lon2 - lon1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * EARTH_RADIUS_M * math.asin(min(1.0, math.sqrt(a)))


def _perp_distance_m(p: Sequence[float], a: Sequence[float], b: Sequence[float]) -> float:
    # Lokal ekvirektangulär projektion – tillräckligt noggrant för korta segment.
    lat0 = math.radians((a[0] + b[0]) / 2)
    def xy(q):
        return (math.radians(q[1]) * math.cos(lat0) * EARTH_RADIUS_M, math.radians(q[0]) * EARTH_RADIUS_M)
    px, py = xy(p)
    ax, ay = xy(a)
    bx, by = xy(b)
    dx, dy = bx - ax, by - ay
    if dx == 0 and dy == 0:
        return math.hypot(px - ax, py - ay)
    t = max(0.0, min(1.0, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)))
    return math.hypot(px - (ax + t * dx), py - (ay + t * dy))


def simplify(points: list[Sequence[float]], tolerance_m: float = 10.0) -> list[list[float]]:
    """Douglas-Peucker (iterativ) för att lagra en kompakt rutt."""
    n = len(points)
    if n <= 2:
        return [[round(p[0], 6), round(p[1], 6)] for p in points]
    keep = [False] * n
    keep[0] = keep[-1] = True
    stack = [(0, n - 1)]
    while stack:
        i, j = stack.pop()
        best, idx = 0.0, -1
        for k in range(i + 1, j):
            d = _perp_distance_m(points[k], points[i], points[j])
            if d > best:
                best, idx = d, k
        if idx >= 0 and best > tolerance_m:
            keep[idx] = True
            stack.append((i, idx))
            stack.append((idx, j))
    return [[round(p[0], 6), round(p[1], 6)] for p, k in zip(points, keep) if k]


def match_place(lat: float, lon: float, places: Iterable) -> dict | None:
    """Närmaste aktiva sparade plats inom platsens radie."""
    best = None
    best_d = float("inf")
    for p in places:
        d = haversine_m(lat, lon, p["lat"], p["lon"])
        if d <= p["radius_m"] and d < best_d:
            best, best_d = p, d
    return dict(best) if best is not None else None
