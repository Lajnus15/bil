"""GPS-frekvens: loggtjänsten ber gpsd ställa in mottagaren (t.ex. VK-162/u-blox) och följer appens val."""

import json

from fastapi.testclient import TestClient

from korjournal.api.app import create_app
from korjournal.auth import hash_password
from korjournal.config import Config, gps_rate_file
from korjournal.logger import gps_reader
from korjournal.logger.gps_reader import GpsdSource


class FakeSock:
    def __init__(self):
        self.sent = []

    def sendall(self, b):
        self.sent.append(b.decode())


def cycles(sock):
    return [json.loads(s[len("?DEVICE="):].rstrip(";\n"))["cycle"] for s in sock.sent]


def make(tmp_path, monkeypatch, clock):
    monkeypatch.setattr(gps_reader.time, "monotonic", lambda: clock[0])
    src = GpsdSource(rate_hz=2.0, rate_file=str(tmp_path / "gps.json"))
    src._sock = FakeSock()
    return src


def test_sets_rate_when_receiver_attached_and_follows_reports(tmp_path, monkeypatch):
    clock = [1000.0]
    src = make(tmp_path, monkeypatch, clock)
    src._on_devices({"class": "DEVICES", "devices": [{"path": "/dev/gps0", "driver": "u-blox", "cycle": 1.0}]})
    assert cycles(src._sock) == [0.5]
    # gpsd bekräftar 2 Hz → inget mer skickas
    src._on_devices({"class": "DEVICE", "path": "/dev/gps0", "driver": "u-blox", "cycle": 0.5})
    clock[0] += 60
    src.check_rate()
    assert cycles(src._sock) == [0.5]
    assert src.device["rate_hz"] == 2.0


def test_app_setting_and_receiver_limit(tmp_path, monkeypatch):
    clock = [1000.0]
    src = make(tmp_path, monkeypatch, clock)
    src._on_devices({"class": "DEVICE", "path": "/dev/gps0", "driver": "u-blox", "cycle": 0.5, "mincycle": 0.25})
    assert src._sock.sent == []
    (tmp_path / "gps.json").write_text('{"rate_hz": 5}')
    clock[0] += 11
    src.check_rate()
    assert cycles(src._sock) == [0.25]          # mottagaren klarar högst 4 Hz


def test_replugged_receiver_is_set_again(tmp_path, monkeypatch):
    clock = [1000.0]
    src = make(tmp_path, monkeypatch, clock)
    src._on_devices({"class": "DEVICE", "path": "/dev/gps0", "driver": "u-blox", "cycle": 1.0})
    src._on_devices({"class": "DEVICE", "path": "/dev/gps0", "activated": 0})
    src._on_devices({"class": "DEVICE", "path": "/dev/gps0", "driver": "u-blox", "cycle": 1.0})
    assert cycles(src._sock) == [0.5, 0.5]
    # Ingen omedelbar spam om gpsd inte kan ändra (t.ex. enkel NMEA-mottagare)
    src._on_devices({"class": "DEVICE", "path": "/dev/gps0", "driver": "NMEA0183", "cycle": 1.0})
    assert len(src._sock.sent) == 2
    clock[0] += 31
    src.check_rate()
    assert len(src._sock.sent) == 3


def test_api_gps_setting(tmp_path):
    c = Config()
    c.db_path = str(tmp_path / "k.db")
    c.status_path = str(tmp_path / "status.json")
    c.static_dir = str(tmp_path / "x")
    c.password_hash = hash_password("hemligt")
    client = TestClient(create_app(c))
    assert client.get("/api/system/gps").status_code == 401
    client.headers["Authorization"] = "Bearer " + client.post("/api/auth/login", json={"password": "hemligt"}).json()["token"]
    assert client.get("/api/system/gps").json()["rate_hz"] == 2.0
    assert client.put("/api/system/gps", json={"rate_hz": 3}).status_code == 422
    assert client.put("/api/system/gps", json={"rate_hz": 5}).json()["rate_hz"] == 5.0
    assert json.loads(open(gps_rate_file(c)).read()) == {"rate_hz": 5.0}


def test_ttff_measured_with_and_without_assist(tmp_path, monkeypatch):
    from datetime import datetime, timezone
    clock = [1000.0]
    monkeypatch.setattr(gps_reader.time, "monotonic", lambda: clock[0])
    assist = tmp_path / "gps-assist.json"
    src = GpsdSource(rate_hz=2.0, rate_file=str(tmp_path / "gps.json"), assist_file=str(assist))
    src._sock = FakeSock()
    src._on_devices({"class": "DEVICE", "path": "/dev/gps0", "driver": "u-blox", "cycle": 0.5})
    clock[0] += 40
    src._on_fix(2)                     # 2D räknas inte
    assert src.ttff is None
    clock[0] += 95
    src._on_fix(3)
    assert src.ttff["s"] == 135.0 and src.ttff["assisted"] is False
    assert src.take_ttff()["s"] == 135.0 and src.take_ttff() is None
    clock[0] += 10
    src._on_fix(3)                     # bara första fixen per inkoppling
    assert src.ttff["s"] == 135.0
    # Ny inkoppling med GPS-hjälp
    src._on_devices({"class": "DEVICE", "path": "/dev/gps0", "activated": 0})
    src._on_devices({"class": "DEVICE", "path": "/dev/gps0", "driver": "u-blox", "cycle": 1.0})
    assist.write_text(json.dumps({"at": datetime.now(timezone.utc).isoformat(), "sent": ["tid och position"], "time_source": "phone"}))
    clock[0] += 8
    src._on_fix(3)
    assert src.ttff == {"s": 8.0, "assisted": True, "assist": ["tid och position"], "time_source": "phone"}


def test_api_phone_time(tmp_path):
    from datetime import datetime, timezone
    c = Config()
    c.db_path = str(tmp_path / "k.db")
    c.status_path = str(tmp_path / "status.json")
    c.static_dir = str(tmp_path / "x")
    c.password_hash = hash_password("hemligt")
    client = TestClient(create_app(c))
    assert client.post("/api/system/time", json={"ts": "2026-12-01T08:00:00Z"}).status_code == 401
    client.headers["Authorization"] = "Bearer " + client.post("/api/auth/login", json={"password": "hemligt"}).json()["token"]
    assert client.post("/api/system/time", json={"ts": "nonsens"}).status_code == 422
    assert client.post("/api/system/time", json={"ts": "2001-01-01T00:00:00Z"}).status_code == 422
    (tmp_path / "status.json").write_text('{"gps_time": "2026-12-01T08:00:00+00:00"}')
    assert client.post("/api/system/time", json={"ts": "2027-06-01T08:00:00Z"}).status_code == 422
    now = datetime.now(timezone.utc).replace(microsecond=0)
    (tmp_path / "status.json").write_text("{}")
    assert client.post("/api/system/time", json={"ts": now.isoformat()}).status_code == 200
    from korjournal import gps_assist
    t = gps_assist.trusted_time(tmp_path, rtc=False)
    assert t.source == "phone" and abs((t.now - now).total_seconds()) < 5
