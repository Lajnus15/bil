"""Servern som huvudlager: mottagning från bilenheten och vidarebefordran av ändringar.

* ``POST /api/uplink/pair``   – bilenheten parkopplas med lösenordet en gång och får en enhetsnyckel.
* ``POST /api/uplink/batch``  – rådata (och första gången manuella uppgifter) + bilenhetens status.
* ``GET  /api/uplink/manual`` – serverns manuella uppgifter till bilenhetens kopia.
* ``POST /api/system/import`` – en tom server fylls från appens *Fullständig säkerhetskopia* (zip).

På bilenheten registrerar ``ForwardRecorder`` ändringar som appen gjort direkt mot den, så att
``korjournal-uplink`` kan skicka dem vidare till servern med samma op_id.
"""

from __future__ import annotations

import gzip
import hashlib
import json
import logging
import re
import secrets
import shutil
import sqlite3
import tempfile
import threading
import zipfile
from pathlib import Path

from starlette.concurrency import run_in_threadpool

from fastapi import Depends, HTTPException, Request
from pydantic import BaseModel

from ..db import connect, iso, utcnow
from .. import replication

log = logging.getLogger("korjournal.uplink")


def _hash(key: str) -> str:
    return hashlib.sha256(key.encode()).hexdigest()


def check_device_key(conn: sqlite3.Connection, key: str | None) -> bool:
    if not key:
        return False
    h = _hash(key)
    row = conn.execute("SELECT last_seen_at FROM device_keys WHERE key_hash = ?", (h,)).fetchone()
    if row is None:
        return False
    now = iso(utcnow())
    if not row[0] or row[0][:16] != now[:16]:
        conn.execute("UPDATE device_keys SET last_seen_at = ? WHERE key_hash = ?", (now, h))
    return True


class PairIn(BaseModel):
    password: str
    label: str | None = None


def register_uplink(app, cfg, get_conn, auth, check_password) -> None:
    def require_device(request: Request, conn: sqlite3.Connection = Depends(get_conn)) -> None:
        if cfg.role != "server":
            raise HTTPException(404, "inte en server")
        if not check_device_key(conn, request.headers.get("x-device-key")):
            raise HTTPException(401, "okänd bilenhet")

    async def read_json(request: Request) -> dict:
        raw = await request.body()
        if request.headers.get("content-encoding", "").lower() == "gzip":
            raw = gzip.decompress(raw)
        try:
            return json.loads(raw)
        except ValueError:
            raise HTTPException(422, "ogiltig JSON") from None

    @app.post("/api/uplink/pair")
    def pair(body: PairIn, request: Request, conn: sqlite3.Connection = Depends(get_conn)):
        if cfg.role != "server":
            raise HTTPException(404, "inte en server")
        check_password(request, conn, body.password)
        key = secrets.token_urlsafe(32)
        conn.execute("INSERT INTO device_keys (key_hash, label) VALUES (?, ?)", (_hash(key), (body.label or "bilenhet")[:100]))
        return {"key": key, "fresh": replication.server_is_fresh(conn)}

    @app.post("/api/uplink/batch", dependencies=[Depends(require_device)])
    async def batch(request: Request, conn: sqlite3.Connection = Depends(get_conn)):
        data = await read_json(request)
        # Databasarbetet i en tråd, så att servern (webben, live-läget) svarar under tiden.
        counts = await run_in_threadpool(replication.ingest_raw, conn, data)
        result = {"ok": True, "counts": counts}
        if data.get("manual") is not None:
            result["manual"] = await run_in_threadpool(replication.import_manual, conn, data["manual"])
        result["fresh"] = replication.server_is_fresh(conn)
        # Bilenhetens status (position, GPS, resa) – visas av /api/status på servern ("live").
        run = Path(cfg.status_path).parent
        for name, key in (("status.json", "status"), ("network.json", "network")):
            if isinstance(data.get(key), dict):
                run.mkdir(parents=True, exist_ok=True)
                tmp = run / (name + ".tmp")
                tmp.write_text(json.dumps({**data[key], "received_at": iso(utcnow())}))
                tmp.replace(run / name)
        return result

    @app.get("/api/uplink/manual", dependencies=[Depends(require_device)])
    def manual(since: str | None = None, conn: sqlite3.Connection = Depends(get_conn)):
        return replication.export_manual(conn, since)

    # ------------------------------------------------------------ import av säkerhetskopia (tom server)
    import_lock = threading.Lock()

    @app.get("/api/system/import", dependencies=auth)
    def import_info(conn: sqlite3.Connection = Depends(get_conn)):
        if cfg.role != "server":
            raise HTTPException(404, "inte en server")
        return {"available": replication.server_is_empty(conn), "max_bytes": IMPORT_MAX_BYTES}

    @app.post("/api/system/import", dependencies=auth)
    async def import_backup(request: Request, conn: sqlite3.Connection = Depends(get_conn)):
        if cfg.role != "server":
            raise HTTPException(404, "inte en server")
        if not replication.server_is_empty(conn):
            raise HTTPException(409, "Servern har redan en körjournal – import går bara till en tom server")
        if not import_lock.acquire(blocking=False):
            raise HTTPException(409, "En import pågår redan")
        work = Path(tempfile.mkdtemp(prefix=".import-", dir=Path(cfg.db_path).parent))
        try:
            upload, size = work / "upload.zip", 0
            with open(upload, "wb") as fh:
                async for chunk in request.stream():
                    size += len(chunk)
                    if size > IMPORT_MAX_BYTES:
                        raise HTTPException(413, "Filen är för stor")
                    fh.write(chunk)
            db = await run_in_threadpool(unpack_backup, upload, work)
            try:
                res = await run_in_threadpool(replication.import_backup, conn, str(db))
            except replication.BackupError as exc:
                raise HTTPException(422, str(exc)) from None
            except FileExistsError as exc:
                raise HTTPException(409, str(exc)) from None
            # Ingen system_event här: id:t skulle krocka med bilenhetens händelser som laddas upp senare.
            log.info("Säkerhetskopia importerad: %s", res)
            return {"ok": True, **res}
        finally:
            import_lock.release()
            shutil.rmtree(work, ignore_errors=True)


IMPORT_MAX_BYTES = 200 * 1024 * 1024
IMPORT_MAX_DB_BYTES = 4 * 1024 * 1024 * 1024   # uppackad databas (skydd mot zip-bomb)


def unpack_backup(upload: Path, work: Path) -> Path:
    """Packar upp ``korjournal.db`` ur säkerhetskopian och kontrollerar SHA-256 mot ``manifest.json``."""
    try:
        with zipfile.ZipFile(upload) as zf:
            names = set(zf.namelist())
            if "korjournal.db" not in names or "manifest.json" not in names:
                raise HTTPException(422, "Filen är ingen säkerhetskopia från Körjournal (korjournal.db saknas)")
            try:
                manifest = json.loads(zf.read("manifest.json"))
                want = manifest["files"]["korjournal.db"]
            except (ValueError, KeyError, TypeError):
                raise HTTPException(422, "Säkerhetskopians manifest är ogiltigt") from None
            db, h = work / "korjournal.db", hashlib.sha256()
            n = 0
            with zf.open("korjournal.db") as src, open(db, "wb") as dst:
                while chunk := src.read(1 << 20):
                    n += len(chunk)
                    if n > IMPORT_MAX_DB_BYTES:
                        raise HTTPException(413, "Databasen i kopian är för stor")
                    h.update(chunk)
                    dst.write(chunk)
    except zipfile.BadZipFile:
        raise HTTPException(422, "Filen är ingen giltig zip-fil") from None
    if h.hexdigest() != want:
        raise HTTPException(422, "Kontrollsumman stämmer inte – filen är skadad")
    return db


# ---------------------------------------------------------------------- bilenheten: vidarebefordran
FORWARD = [
    ("PATCH", re.compile(r"^/api/trips/\d+$")),
    ("PUT", re.compile(r"^/api/trips/\d+/geocode$")),
    ("POST", re.compile(r"^/api/trips/\d+/(merge-next|unmerge)$")),
    ("POST", re.compile(r"^/api/odometer$")),
    ("PUT", re.compile(r"^/api/odometer/\d+$")),
    ("POST", re.compile(r"^/api/odometer/\d+/delete$")),
    ("PUT", re.compile(r"^/api/vehicle$")),
    ("POST", re.compile(r"^/api/places$")),
    ("PUT", re.compile(r"^/api/places/\d+$")),
]


def forwardable(method: str, path: str) -> bool:
    return any(m == method and rx.match(path) for m, rx in FORWARD)


class ForwardRecorder:
    """ASGI-middleware: lyckade ändringar mot bilenheten köas för vidarebefordran till servern."""

    def __init__(self, app, db_path: str):
        self.app, self.db_path = app, db_path

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http" or not forwardable(scope["method"], scope["path"]):
            return await self.app(scope, receive, send)
        body = bytearray()
        status = {"code": 500}

        async def recv():
            msg = await receive()
            if msg["type"] == "http.request":
                body.extend(msg.get("body", b""))
            return msg

        async def snd(msg):
            if msg["type"] == "http.response.start":
                status["code"] = msg["status"]
            await send(msg)

        await self.app(scope, recv, snd)
        if status["code"] < 300:
            try:
                op_id = json.loads(body or b"{}").get("op_id")
            except (ValueError, AttributeError):
                op_id = None
            conn = connect(self.db_path)
            try:
                conn.execute("INSERT INTO forward_queue (op_id, method, path, body) VALUES (?, ?, ?, ?)",
                             (op_id, scope["method"], scope["path"], bytes(body).decode("utf-8", "replace")))
            finally:
                conn.close()
        return None

