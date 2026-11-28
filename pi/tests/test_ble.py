import asyncio
import base64
import json
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from korjournal.api.app import create_app
from korjournal.auth import hash_password
from korjournal.ble.codec import (CodecError, Reassembler, open_envelope, peek_client_id, seal,
                                  split_frames)
from korjournal.ble.dispatch import Dispatcher
from korjournal.config import Config
from korjournal.logger.gps_reader import FileSource
from korjournal.logger.service import LoggerService

from tracks import Track

KEY = bytes(range(32))
VECTORS = Path(__file__).parent / "ble_vectors.json"


def test_seal_open_roundtrip_and_tamper():
    msg = {"id": 7, "method": "GET", "path": "/api/sync", "body": "åäö" * 100}
    env = seal(KEY, "klient-1", msg)
    assert peek_client_id(env) == "klient-1"
    assert open_envelope(KEY, env) == msg
    with pytest.raises(CodecError):
        open_envelope(bytes(32), env)
    bad = bytearray(env)
    bad[-1] ^= 1
    with pytest.raises(CodecError):
        open_envelope(KEY, bytes(bad))
    # Klient-id ingår i AAD – kan inte bytas ut.
    swapped = env.replace(b"klient-1", b"klient-2", 1)
    with pytest.raises(CodecError):
        open_envelope(KEY, swapped)


def test_frames_split_and_reassemble():
    data = bytes(range(256)) * 40
    frames = split_frames(513, data, 185)
    assert all(len(f) <= 185 for f in frames)
    r = Reassembler()
    out = None
    for f in frames:
        res = r.feed(f)
        if res:
            out = res
    assert out == (513, data)
    # Ett meddelande på exakt en ram
    assert r.feed(split_frames(1, b"x", 20)[0]) == (1, b"x")


def test_reassembler_interleaved_messages():
    a = split_frames(1, b"A" * 100, 30)
    b = split_frames(2, b"B" * 100, 30)
    r = Reassembler()
    results = [x for pair in zip(a, b) for f in pair if (x := r.feed(f))]
    assert sorted(results) == [(1, b"A" * 100), (2, b"B" * 100)]


def test_vectors_for_java():
    """Fasta testvektorer som även BleCodecTest.java kontrollerar (samma format åt båda håll)."""
    msg = {"id": 1, "method": "GET", "path": "/api/health", "headers": {"Authorization": "Bearer t"}}
    nonce = bytes(range(12))
    env = seal(KEY, "vektor", msg, nonce=nonce)
    frames = split_frames(42, env, 23)
    data = {"key_b64": base64.b64encode(KEY).decode(), "client_id": "vektor", "message": msg,
            "envelope_b64": base64.b64encode(env).decode(),
            "frames_b64": [base64.b64encode(f).decode() for f in frames], "max_frame": 23, "msg_id": 42}
    if not VECTORS.exists() or json.loads(VECTORS.read_text()) != data:
        VECTORS.write_text(json.dumps(data, indent=1, ensure_ascii=False))
    assert open_envelope(KEY, env) == msg
    # Ett kuvert skapat av Java-koden (om det finns) ska kunna öppnas här.
    java = Path(__file__).parent / "ble_vectors_java.json"
    if java.exists():
        j = json.loads(java.read_text())
        assert open_envelope(KEY, base64.b64decode(j["envelope_b64"])) == j["message"]


@pytest.fixture
def cfg(tmp_path):
    c = Config()
    c.db_path = str(tmp_path / "k.db")
    c.backup_dir = str(tmp_path / "b")
    c.status_path = str(tmp_path / "s.json")
    c.static_dir = str(tmp_path / "none")
    c.tls_cert = str(tmp_path / "tls/server.crt")
    c.commit_interval_s = 0
    c.password_hash = hash_password("hemligt")
    tr = Track().stand(60).drive(3000).stand(400)
    tr.to_jsonl(tmp_path / "t.jsonl")
    LoggerService(c, FileSource(str(tmp_path / "t.jsonl"))).run()
    return c


def test_pair_and_full_request_over_ble(cfg):
    app = create_app(cfg)
    http = TestClient(app)
    assert http.post("/api/ble/pair", json={}).status_code == 401
    token = http.post("/api/auth/login", json={"password": "hemligt"}).json()["token"]
    hdr = {"Authorization": f"Bearer {token}"}
    pair = http.post("/api/ble/pair", json={"label": "test"}, headers=hdr).json()
    key = base64.b64decode(pair["key"])
    cid = pair["client_id"]
    assert len(key) == 32 and pair["service_uuid"]

    async def run():
        d = Dispatcher(cfg, app)
        try:
            # Synk via Bluetooth
            env = seal(key, cid, {"id": 1, "method": "GET", "path": "/api/sync", "headers": hdr})
            reply = open_envelope(key, await d.handle(env))
            assert reply["id"] == 1 and reply["status"] == 200
            body = json.loads(reply["body"])
            assert len(body["trips"]) == 1
            tid = body["trips"][0]["id"]
            # Ändring via Bluetooth – loggas som vanligt
            env = seal(key, cid, {"id": 2, "method": "PATCH", "path": f"/api/trips/{tid}",
                                  "headers": {**hdr, "Content-Type": "application/json"},
                                  "body": json.dumps({"changes": {"classification": "private"}, "op_id": "ble-1"})})
            reply = open_envelope(key, await d.handle(env))
            assert reply["status"] == 200 and json.loads(reply["body"])["trip"]["classification"] == "private"
            # Utan token → 401 även via Bluetooth
            env = seal(key, cid, {"id": 3, "method": "GET", "path": "/api/sync"})
            assert open_envelope(key, await d.handle(env))["status"] == 401
            # Binärt svar (zip) kommer som base64
            env = seal(key, cid, {"id": 4, "method": "GET", "path": "/api/backup/export", "headers": hdr})
            reply = open_envelope(key, await d.handle(env))
            assert reply["status"] == 200 and base64.b64decode(reply["body_b64"])[:2] == b"PK"
            # Fel nyckel / okänd klient → inget svar
            assert await d.handle(seal(bytes(32), cid, {"id": 5})) is None
            assert await d.handle(seal(key, "okand", {"id": 6})) is None
            # Bara /api/ tillåts
            env = seal(key, cid, {"id": 7, "method": "GET", "path": "/sw.js"})
            assert open_envelope(key, await d.handle(env))["status"] == 400
        finally:
            await d.close()

    asyncio.run(run())
    hist = http.get(f"/api/trips/1/history", headers=hdr).json()
    assert hist[-1]["op_id"] == "ble-1"
    # Nycklar följer inte med i exporten
    import io, zipfile
    z = zipfile.ZipFile(io.BytesIO(http.get("/api/backup/export", headers=hdr).content))
    assert "json/ble_clients.json" not in z.namelist()
