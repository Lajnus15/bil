"""Import av en säkerhetskopia till en tom server (Mer → Importera körjournal i webbläsaren).

* ``GET  /api/system/import`` – om import är möjlig (servern är tom) och största tillåtna fil.
* ``POST /api/system/import`` – zip-filen från *Fullständig säkerhetskopia* (``GET /api/backup/export``).
"""

from __future__ import annotations

import hashlib
import json
import logging
import shutil
import sqlite3
import tempfile
import threading
import zipfile
from pathlib import Path

from fastapi import Depends, HTTPException, Request
from starlette.concurrency import run_in_threadpool

from .. import restore

log = logging.getLogger("korjournal.import")


def register_import(app, cfg, get_conn, auth) -> None:
    # ------------------------------------------------------------ import av säkerhetskopia (tom server)
    import_lock = threading.Lock()

    @app.get("/api/system/import", dependencies=auth)
    def import_info(conn: sqlite3.Connection = Depends(get_conn)):
        return {"available": restore.server_is_empty(conn), "max_bytes": IMPORT_MAX_BYTES}

    @app.post("/api/system/import", dependencies=auth)
    async def import_backup(request: Request, conn: sqlite3.Connection = Depends(get_conn)):
        if not restore.server_is_empty(conn):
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
                res = await run_in_threadpool(restore.import_backup, conn, str(db))
            except restore.BackupError as exc:
                raise HTTPException(422, str(exc)) from None
            except FileExistsError as exc:
                raise HTTPException(409, str(exc)) from None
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
