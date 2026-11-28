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
