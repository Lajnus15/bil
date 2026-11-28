"""Tar emot krypterade anrop via Bluetooth och kör dem mot samma API som Wi-Fi-vägen.

FastAPI-appen körs i samma process via ``httpx.ASGITransport`` – ingen nätverksport behövs och
exakt samma regler (inloggning, validering, ändringslogg) gäller som över HTTPS.
"""

from __future__ import annotations

import base64
import logging
import secrets
import sqlite3

import httpx

from ..config import Config
from ..db import connect, iso, utcnow
from .codec import CodecError, open_envelope, peek_client_id, seal

log = logging.getLogger("korjournal.ble")

MAX_BODY = 4 * 1024 * 1024
TEXT_TYPES = ("application/json", "text/")


def create_client(conn: sqlite3.Connection, label: str = "") -> tuple[str, bytes]:
    """Ny BLE-klient med slumpad nyckel (anropas vid parkoppling över HTTPS)."""
    client_id = secrets.token_urlsafe(9)
    key = secrets.token_bytes(32)
    conn.execute("INSERT INTO ble_clients (client_id, key_b64, label) VALUES (?, ?, ?)",
                 (client_id, base64.b64encode(key).decode(), label[:100]))
    return client_id, key


def key_for(conn: sqlite3.Connection, client_id: str) -> bytes | None:
    row = conn.execute("SELECT key_b64 FROM ble_clients WHERE client_id = ?", (client_id,)).fetchone()
    return base64.b64decode(row[0]) if row else None


class Dispatcher:
    def __init__(self, cfg: Config, app=None):
        if app is None:
            from ..api.app import create_app
            app = create_app(cfg)
        self.cfg = cfg
        self.client = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://korjournal.ble",
                                        timeout=120)

    async def close(self):
        await self.client.aclose()

    def _key(self, client_id: str) -> bytes | None:
        conn = connect(self.cfg.db_path)
        try:
            key = key_for(conn, client_id)
            if key is not None:
                conn.execute("UPDATE ble_clients SET last_seen_at = ? WHERE client_id = ?", (iso(utcnow()), client_id))
            return key
        finally:
            conn.close()

    async def handle(self, envelope: bytes) -> bytes | None:
        """Ett krypterat anrop in → ett krypterat svar ut. None om avsändaren är okänd."""
        try:
            client_id = peek_client_id(envelope)
        except CodecError as exc:
            log.warning("Ogiltigt BLE-meddelande: %s", exc)
            return None
        key = self._key(client_id)
        if key is None:
            log.warning("Okänd BLE-klient %s", client_id)
            return None
        try:
            req = open_envelope(key, envelope)
        except CodecError as exc:
            log.warning("Kunde inte öppna meddelande från %s: %s", client_id, exc)
            return None
        reply = await self.execute(req)
        return seal(key, client_id, reply)

    async def execute(self, req: dict) -> dict:
        rid = req.get("id")
        method = str(req.get("method", "GET")).upper()
        path = str(req.get("path", "/"))
        if not path.startswith("/api/"):
            return {"id": rid, "status": 400, "contentType": "application/json", "body": '{"detail":"ogiltig sökväg"}'}
        headers = {str(k): str(v) for k, v in (req.get("headers") or {}).items()
                   if k.lower() not in ("host", "content-length")}
        body = req.get("body")
        if body is None and req.get("body_b64"):
            body = base64.b64decode(req["body_b64"])
        try:
            resp = await self.client.request(method, path, headers=headers,
                                             content=body.encode() if isinstance(body, str) else body)
        except Exception as exc:  # noqa: BLE001
            log.exception("Fel vid BLE-anrop %s %s", method, path)
            return {"id": rid, "status": 500, "contentType": "application/json", "body": '{"detail":"internt fel"}'}
        ctype = resp.headers.get("content-type", "")
        out = {"id": rid, "status": resp.status_code, "contentType": ctype,
               "contentDisposition": resp.headers.get("content-disposition")}
        data = resp.content[:MAX_BODY]
        if any(ctype.startswith(t) for t in TEXT_TYPES):
            out["body"] = data.decode("utf-8", "replace")
        else:
            out["body_b64"] = base64.b64encode(data).decode()
        return out
