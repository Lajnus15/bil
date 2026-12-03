"""Hjälpare för testerna: simulerade spår som "loggas" av en telefon och skickas till servern."""

from __future__ import annotations

from datetime import timedelta
from pathlib import Path

from fastapi.testclient import TestClient

from korjournal import phone_ingest
from korjournal.api.app import create_app
from korjournal.auth import hash_password
from korjournal.config import Config
from korjournal.db import open_db, utcnow
from korjournal.sim import T0, Track  # noqa: F401


def make_cfg(d: Path) -> Config:
    d.mkdir(parents=True, exist_ok=True)
    c = Config()
    c.db_path = str(d / "k.db")
    c.backup_dir = str(d / "backups")
    c.static_dir = str(d / "nostatic")
    c.password_hash = hash_password("hemligt")
    return c


def login(cfg: Config) -> TestClient:
    c = TestClient(create_app(cfg))
    c.headers["Authorization"] = "Bearer " + c.post("/api/auth/login", json={"password": "hemligt"}).json()["token"]
    return c


def points(track: Track, seq0: int = 0, acc: float = 5.0) -> list:
    return [[seq0 + i, int(f.ts.timestamp() * 1000), f.lat, f.lon, f.speed, None, None, acc]
            for i, f in enumerate(track.fixes)]


_keys = iter(range(1, 10**9))


def log_track(cfg: Config, track: Track, device_id: str = "tel-test") -> None:
    """Skickar spåret som en avslutad session och stänger resorna (som serverns bakgrundstråd gör)."""
    key = f"k{next(_keys)}"
    pts = points(track)
    conn = open_db(cfg.db_path)
    try:
        step = 5000
        for i in range(0, len(pts), step):
            phone_ingest.ingest(conn, cfg, {"device_id": device_id, "sessions": [
                {"key": key, "start": pts[0][1], "points": pts[i:i + step], "end": i + step >= len(pts)}]})
        phone_ingest.close_stale_all(conn, cfg, now=utcnow() + timedelta(minutes=20))
    finally:
        conn.close()
