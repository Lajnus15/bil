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
