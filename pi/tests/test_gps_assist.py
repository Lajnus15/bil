"""GPS-hjälp (u-blox AID): UBX-ramar, AID-INI, tidskällor, spara/återställa mot en falsk gpsd."""

import json
import os
import socket
import struct
import threading
import time
from datetime import datetime, timedelta, timezone

import pytest

from korjournal import gps_assist as ga
from korjournal.config import Config


def test_checksum_known_frame():
    # UBX-MON-VER-fråga: B5 62 0A 04 00 00 0E 34 (från u-blox protokollbeskrivning)
    assert ga.ubx(0x0A, 0x04) == bytes.fromhex("b5620a0400000e34")


def test_split_ubx_skips_nmea_and_keeps_partial():
    a = ga.ubx(0x0B, 0x30, bytes(40))
    b = ga.ubx(0x0B, 0x31, bytes(104))
    stream = b"$GPGGA,123*00\r\n" + a + b"garbage\xb5x" + b[:20]
    msgs, rest = ga.split_ubx(stream)
    assert [(m.cls, m.id, len(m.payload)) for m in msgs] == [(0x0B, 0x30, 40)]
    msgs2, rest2 = ga.split_ubx(rest + b[20:])
    assert [(m.id, len(m.payload)) for m in msgs2] == [(0x31, 104)] and rest2 == b""
    # Fel checksumma hoppas över
    bad = bytearray(a); bad[-1] ^= 0xFF
    assert ga.split_ubx(bytes(bad))[0] == []


def test_gps_week_tow():
    # 2026-12-01 12:00:00 UTC → GPS-tid +18 s
    wn, tow = ga.gps_week_tow(datetime(2026, 12, 1, 12, 0, 0, tzinfo=timezone.utc))
    t = ga.GPS_EPOCH + timedelta(weeks=wn, milliseconds=tow) - timedelta(seconds=18)
    assert t == datetime(2026, 12, 1, 12, 0, 0, tzinfo=timezone.utc)


def test_aid_ini_fields():
    t = datetime(2026, 12, 1, 7, 30, tzinfo=timezone.utc)
    f = ga.aid_ini(59.3293, 18.0686, 5000, t, 3.0)
    msgs, _ = ga.split_ubx(f)
    p = msgs[0].payload
    assert (msgs[0].cls, msgs[0].id, len(p)) == (0x0B, 0x01, 48)
    lat, lon, alt, acc, tmcfg, wn, tow, towns, tacc_ms, tacc_ns, clk, clkacc, flags = struct.unpack("<iiiIHHIiIIiII", p)
    assert (lat, lon, acc) == (593293000, 180686000, 500000)
    assert (wn, tow) == ga.gps_week_tow(t) and tacc_ms == 3000
    assert flags == 0x01 | 0x02 | 0x20 | 0x40
    # Utan position: bara tid
    p2 = ga.split_ubx(ga.aid_ini(None, None, 0, t, 2.0))[0][0].payload
    assert struct.unpack_from("<I", p2, 44)[0] == 0x02


def test_trusted_time_sources(tmp_path):
    wall = datetime(2026, 12, 1, 8, 0, tzinfo=timezone.utc)
    assert ga.trusted_time(tmp_path, rtc=True, wall=wall).source == "rtc"
    assert ga.trusted_time(tmp_path, rtc=False) is None
    (tmp_path / "phone-time.json").write_text(json.dumps(
        {"phone_ts": "2026-12-01T08:00:00+00:00", "received_monotonic": 100.0, "boot_id": "abc"}))
    t = ga.trusted_time(tmp_path, rtc=False, now_mono=130.0, current_boot="abc")
    assert t.source == "phone" and t.now == datetime(2026, 12, 1, 8, 0, 30, tzinfo=timezone.utc)
    assert ga.trusted_time(tmp_path, rtc=False, now_mono=130.0, current_boot="annan") is None   # ny start
    assert ga.trusted_time(tmp_path, rtc=False, now_mono=100.0 + 7 * 3600, current_boot="abc") is None  # för gammal


def _saved(age_min):
    t0 = datetime(2026, 12, 1, 8, 0, tzinfo=timezone.utc)
    return t0, {"saved_at": (t0 - timedelta(minutes=age_min)).isoformat(), "lat": 59.0, "lon": 18.0,
                "eph": [ga.ubx(0x0B, 0x31, bytes([i]) + bytes(103)).hex() for i in range(1, 9)],
                "alm": [ga.ubx(0x0B, 0x30, bytes([i]) + bytes(39)).hex() for i in range(1, 33)],
                "hui": [ga.ubx(0x0B, 0x02, bytes(72)).hex()]}


def test_plan_restore_respects_ages():
    t0, saved = _saved(30)
    frames, what = ga.plan_restore(saved, ga.TrustedTime(t0, 3.0, "phone"), (59.1, 18.1))
    kinds = [ga.split_ubx(f)[0][0].id for f in frames]
    assert kinds[0] == ga.ID_INI and kinds.count(ga.ID_EPH) == 8 and kinds.count(ga.ID_ALM) == 32 and kinds.count(ga.ID_HUI) == 1
    assert any("ephemeris" in w for w in what)
    t0, saved = _saved(5 * 60)                       # 5 h: ephemeris för gammal, almanacka ok
    frames, what = ga.plan_restore(saved, ga.TrustedTime(t0, 3.0, "phone"), None)
    kinds = [ga.split_ubx(f)[0][0].id for f in frames]
    assert ga.ID_EPH not in kinds and kinds.count(ga.ID_ALM) == 32
    assert ga.plan_restore(saved, None, None) == ([], [])   # ingen pålitlig tid → inget


# ---------------------------------------------------------------------- falsk gpsd
class FakeGpsd:
    """Kontrollsocket (&dev=hex → OK) och TCP med rå ström. Svarar på AID-frågor som en u-blox."""

    def __init__(self, tmp_path):
        self.received: list[bytes] = []
        self.ctrl_path = str(tmp_path / "gpsd.sock")
        self.ctrl = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        self.ctrl.bind(self.ctrl_path)
        self.ctrl.listen()
        self.tcp = socket.socket()
        self.tcp.bind(("127.0.0.1", 0))
        self.tcp.listen()
        self.port = self.tcp.getsockname()[1]
        self.watchers: list[socket.socket] = []
        threading.Thread(target=self._ctrl_loop, daemon=True).start()
        threading.Thread(target=self._tcp_loop, daemon=True).start()

    def _tcp_loop(self):
        while True:
            c, _ = self.tcp.accept()
            c.recv(1024)
            c.sendall(b'{"class":"VERSION"}\n')
            self.watchers.append(c)

    def _ctrl_loop(self):
        while True:
            c, _ = self.ctrl.accept()
            threading.Thread(target=self._serve, args=(c,), daemon=True).start()

    def _serve(self, c):
        buf = b""
        while True:
            d = c.recv(4096)
            if not d:
                return
            buf += d
            while b"\n" in buf:
                line, buf = buf.split(b"\n", 1)
                frame = bytes.fromhex(line.decode().split("=", 1)[1])
                self.received.append(frame)
                c.sendall(b"OK\n")
                self._answer(frame)

    def _answer(self, frame):
        m = ga.split_ubx(frame)[0][0]
        out = b"$GPRMC,junk*00\r\n"
        if (m.cls, m.id, len(m.payload)) == (0x0B, ga.ID_EPH, 0):
            out += b"".join(ga.ubx(0x0B, ga.ID_EPH, struct.pack("<I", sv) + (bytes(100) if sv <= 9 else b"\0" * 4)) for sv in range(1, 33))
        elif (m.cls, m.id, len(m.payload)) == (0x0B, ga.ID_ALM, 0):
            out += b"".join(ga.ubx(0x0B, ga.ID_ALM, struct.pack("<I", sv) + bytes(36)) for sv in range(1, 33))
        elif (m.cls, m.id, len(m.payload)) == (0x0B, ga.ID_HUI, 0):
            out += ga.ubx(0x0B, ga.ID_HUI, bytes(72))
        for w in list(self.watchers):
            try:
                for i in range(0, len(out), 700):      # i delar, som en riktig ström
                    w.sendall(out[i:i + 700])
            except OSError:
                self.watchers.remove(w)


@pytest.fixture
def env(tmp_path, monkeypatch):
    cfg = Config()
    cfg.db_path = str(tmp_path / "k.db")
    cfg.status_path = str(tmp_path / "run" / "status.json")
    os.makedirs(tmp_path / "run")
    fake = FakeGpsd(tmp_path)
    g = ga.Gpsd("/dev/gps0", "127.0.0.1", fake.port, control=fake.ctrl_path)
    monkeypatch.setattr(ga.time, "sleep", lambda s: None if s < 0.5 else time.sleep(0.05))
    return cfg, fake, g, tmp_path


def test_save_and_restore_roundtrip(env, monkeypatch):
    cfg, fake, g, tmp = env
    status = tmp / "run" / "status.json"
    status.write_text(json.dumps({"has_fix": True, "position": {"lat": 59.33, "lon": 18.07}}))
    monkeypatch.setattr(ga.Gpsd, "collect", lambda self, polls, seconds=6.0: ga.Gpsd.__dict__["_collect"](self, polls, 1.5))
    saved = ga.save(cfg, g)
    assert saved and len(saved["eph"]) == 9 and len(saved["alm"]) == 32 and len(saved["hui"]) == 1
    # Ny start: ingen fix, telefonens tid finns
    status.write_text(json.dumps({"has_fix": False}))
    (tmp / "run" / "phone-time.json").write_text(json.dumps(
        {"phone_ts": datetime.now(timezone.utc).isoformat(), "received_monotonic": time.monotonic(), "boot_id": ga.boot_id()}))
    monkeypatch.setattr(ga, "rtc_synced", lambda *a: False)
    fake.received.clear()
    res = ga.restore(cfg, g, wait_s=5)
    assert res and res["time_source"] == "phone" and res["accepted"] == res["frames"] == 1 + 1 + 32 + 9
    first = ga.split_ubx(fake.received[0])[0][0]
    assert (first.cls, first.id) == (0x0B, ga.ID_INI)
    assert json.loads((tmp / "run" / "gps-assist.json").read_text())["sent"][0].startswith("tid")


def test_restore_without_time_sends_nothing(env, monkeypatch):
    cfg, fake, g, tmp = env
    monkeypatch.setattr(ga, "rtc_synced", lambda *a: False)
    assert ga.restore(cfg, g, wait_s=0.3, poll_s=0.05) is None
    assert fake.received == []


def test_rtc_setup_is_idempotent(tmp_path, capsys):
    from korjournal.admin import _rtc_setup
    boot = tmp_path / "config.txt"
    boot.write_text("[all]\ndtparam=audio=on\n")
    chrony = tmp_path / "chrony.conf"
    chrony.write_text("pool x\n")
    assert _rtc_setup(boot, chrony) == 0
    assert _rtc_setup(boot, chrony) == 0
    t = boot.read_text()
    assert t.count("dtoverlay=i2c-rtc,ds3231") == 1 and t.count("dtparam=i2c_arm=on") == 1
    assert chrony.read_text().count("rtcsync") == 1
