"""Protokoll för "HTTP över Bluetooth LE" mellan appen och bilenheten.

Samma format implementeras i Android-appen (BleCodec.java) – ändras något här måste det ändras där.

Meddelande (både anrop och svar)::

    JSON (UTF-8) --zlib--> komprimerat --AES-256-GCM--> kuvert --delas--> ramar

Kuvert::

    ver(1)=1 | idLen(1) | clientId (UTF-8, idLen byte) | nonce(12) | ciphertext + tag(16)

Huvudet (ver, idLen, clientId) används som AAD, så att klient-id inte kan bytas ut.

Ram (en GATT-skrivning/notis)::

    msgId (u16, big endian) | seq (u16, big endian) | flags (u8, bit 0 = sista ramen) | data
"""

from __future__ import annotations

import json
import os
import struct
import time
import zlib
from dataclasses import dataclass, field

from cryptography.hazmat.primitives.ciphers.aead import AESGCM

VERSION = 1
NONCE_LEN = 12
FRAME_HEADER = 5
SERVICE_UUID = "6f1d0001-5c2a-4b7e-9e3a-6b6f726a6f75"
REQ_UUID = "6f1d0002-5c2a-4b7e-9e3a-6b6f726a6f75"
RESP_UUID = "6f1d0003-5c2a-4b7e-9e3a-6b6f726a6f75"
INFO_UUID = "6f1d0004-5c2a-4b7e-9e3a-6b6f726a6f75"


class CodecError(ValueError):
    pass


def _header(client_id: str) -> bytes:
    cid = client_id.encode("utf-8")
    if not 0 < len(cid) < 256:
        raise CodecError("ogiltigt klient-id")
    return bytes([VERSION, len(cid)]) + cid


def seal(key: bytes, client_id: str, message: dict, nonce: bytes | None = None) -> bytes:
    """JSON → komprimerat → krypterat kuvert."""
    plain = zlib.compress(json.dumps(message, separators=(",", ":"), ensure_ascii=False).encode("utf-8"), 6)
    head = _header(client_id)
    nonce = nonce or os.urandom(NONCE_LEN)
    return head + nonce + AESGCM(key).encrypt(nonce, plain, head)


def peek_client_id(envelope: bytes) -> str:
    if len(envelope) < 2 or envelope[0] != VERSION:
        raise CodecError("okänd protokollversion")
    n = envelope[1]
    if len(envelope) < 2 + n + NONCE_LEN + 16:
        raise CodecError("för kort kuvert")
    return envelope[2:2 + n].decode("utf-8")


def open_envelope(key: bytes, envelope: bytes) -> dict:
    """Kuvert → JSON. Felaktig nyckel eller manipulerat innehåll ger CodecError."""
    client_id = peek_client_id(envelope)
    head = _header(client_id)
    nonce = envelope[len(head):len(head) + NONCE_LEN]
    try:
        plain = AESGCM(key).decrypt(nonce, envelope[len(head) + NONCE_LEN:], head)
        return json.loads(zlib.decompress(plain).decode("utf-8"))
    except Exception as exc:  # noqa: BLE001 – InvalidTag, zlib.error, JSONDecodeError
        raise CodecError("kunde inte dekryptera meddelandet") from exc


def split_frames(msg_id: int, data: bytes, max_frame: int) -> list[bytes]:
    """Delar ett kuvert i ramar om högst ``max_frame`` byte (inklusive ramhuvud)."""
    chunk = max_frame - FRAME_HEADER
    if chunk < 1:
        raise CodecError("för liten ramstorlek")
    parts = [data[i:i + chunk] for i in range(0, len(data), chunk)] or [b""]
    if len(parts) > 0xFFFF:
        raise CodecError("meddelandet är för stort")
    return [struct.pack(">HHB", msg_id & 0xFFFF, i, 1 if i == len(parts) - 1 else 0) + p
            for i, p in enumerate(parts)]


@dataclass
class _Partial:
    parts: dict[int, bytes] = field(default_factory=dict)
    last: int | None = None
    started: float = field(default_factory=time.monotonic)


class Reassembler:
    """Sätter ihop ramar till kompletta kuvert. Ofullständiga meddelanden släpps efter ``timeout_s``."""

    def __init__(self, timeout_s: float = 30.0, max_bytes: int = 8 * 1024 * 1024):
        self.timeout_s = timeout_s
        self.max_bytes = max_bytes
        self._partial: dict[int, _Partial] = {}

    def feed(self, frame: bytes) -> tuple[int, bytes] | None:
        if len(frame) < FRAME_HEADER:
            raise CodecError("för kort ram")
        msg_id, seq, flags = struct.unpack(">HHB", frame[:FRAME_HEADER])
        now = time.monotonic()
        for k in [k for k, p in self._partial.items() if now - p.started > self.timeout_s]:
            del self._partial[k]
        p = self._partial.setdefault(msg_id, _Partial())
        p.parts[seq] = frame[FRAME_HEADER:]
        if sum(len(x) for x in p.parts.values()) > self.max_bytes:
            del self._partial[msg_id]
            raise CodecError("meddelandet är för stort")
        if flags & 1:
            p.last = seq
        if p.last is not None and len(p.parts) == p.last + 1:
            del self._partial[msg_id]
            return msg_id, b"".join(p.parts[i] for i in range(p.last + 1))
        return None
