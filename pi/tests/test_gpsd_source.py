import json
import socket
import threading

from korjournal.logger.gps_reader import GpsdSource


def test_gpsd_protocol():
    srv = socket.socket()
    srv.bind(("127.0.0.1", 0))
    srv.listen(1)
    port = srv.getsockname()[1]

    def serve():
        c, _ = srv.accept()
        assert b"WATCH" in c.recv(1024)
        msgs = [
            {"class": "VERSION", "release": "3.25"},
            {"class": "SKY", "hdop": 0.9, "uSat": 9},
            {"class": "TPV", "mode": 1, "time": "2026-05-01T10:00:00.000Z"},
            {"class": "TPV", "mode": 3, "time": "2026-05-01T10:00:01.000Z", "lat": 59.1, "lon": 18.2,
             "speed": 12.5, "track": 90.0, "altMSL": 30.0},
        ]
        c.sendall(b"".join(json.dumps(m).encode() + b"\n" for m in msgs))
        c.close()

    threading.Thread(target=serve, daemon=True).start()
    src = GpsdSource("127.0.0.1", port)
    it = src.fixes()
    assert next(it) is None            # mode 1 = ingen fix
    fix = next(it)
    assert fix.lat == 59.1 and fix.speed == 12.5 and fix.hdop == 0.9 and fix.alt == 30.0
    assert src.satellites_used == 9 and src.has_fix


def _serve(msgs, hold=0.0):
    srv = socket.socket()
    srv.bind(("127.0.0.1", 0))
    srv.listen(1)

    def run():
        c, _ = srv.accept()
        c.recv(1024)
        c.sendall(b"".join(json.dumps(m).encode() + b"\n" for m in msgs))
        import time as _t
        _t.sleep(hold)
        c.close()

    threading.Thread(target=run, daemon=True).start()
    return srv.getsockname()[1]


def test_receiver_state_tracks_devices(monkeypatch):
    port = _serve([
        {"class": "VERSION"},
        {"class": "DEVICES", "devices": []},
        {"class": "DEVICE", "path": "/dev/gps0", "driver": "u-blox", "activated": "2026-01-01T00:00:00Z"},
        {"class": "TPV", "mode": 1, "device": "/dev/gps0", "time": "2026-05-01T10:00:00.000Z"},
        {"class": "DEVICE", "path": "/dev/gps0", "activated": 0},
    ])
    src = GpsdSource("127.0.0.1", port)
    it = src.fixes()
    assert next(it) is None          # TPV utan fix
    assert {k: src.device[k] for k in ("path", "driver")} == {"path": "/dev/gps0", "driver": "u-blox"}
    assert src.receiver == "ok"
    # Enheten kopplas bort och inga fler TPV kommer
    import korjournal.logger.gps_reader as gr
    t0 = gr.time.monotonic()
    monkeypatch.setattr(gr.time, "monotonic", lambda: t0 + 60)
    next(it)                          # timeout/frånkoppling → tick
    assert src.devices == {} or src.receiver in ("no_receiver", "gpsd_down")
    assert src.receiver in ("no_receiver", "gpsd_down")


def test_receiver_gpsd_down():
    src = GpsdSource("127.0.0.1", 1)
    assert src.receiver == "gpsd_down"


def test_status_file_has_receiver(tmp_path):
    from korjournal.config import Config
    from korjournal.logger.service import LoggerService

    class Fake:
        has_fix = False
        receiver = "no_receiver"
        device = None
        satellites_used = None
        gps_time = None

        def fixes(self):
            return iter([None])

    c = Config()
    c.db_path = str(tmp_path / "k.db")
    c.status_path = str(tmp_path / "s.json")
    svc = LoggerService(c, Fake())
    svc.run()
    st = json.loads((tmp_path / "s.json").read_text())
    assert st["receiver"] == "no_receiver" and st["state"] == "no_receiver"


def test_admin_gps_sample_reads_devices_and_fix():
    from korjournal.admin import _gps_sample
    port = _serve([
        {"class": "VERSION"},
        {"class": "DEVICES", "devices": [{"path": "/dev/gps0", "driver": "u-blox"}]},
        {"class": "SKY", "uSat": 7},
        {"class": "TPV", "mode": 3, "time": "2026-05-01T10:00:00.000Z", "lat": 59.0, "lon": 18.0},
        {"class": "TPV", "mode": 3, "time": "2026-05-01T10:00:01.000Z", "lat": 59.0, "lon": 18.0},
        {"class": "TPV", "mode": 3, "time": "2026-05-01T10:00:02.000Z", "lat": 59.0, "lon": 18.0},
    ], hold=0.5)
    s = _gps_sample("127.0.0.1", port, seconds=3)
    assert s["reachable"] and s["devices"] == ["/dev/gps0"] and s["best_mode"] == 3 and s["sats"] == 7
