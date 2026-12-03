"""Telefonen som loggare (beacon i bilen): mottagning av telefonens GPS-punkter på servern.

* ``POST /api/phone/points`` – punkter i sessioner från appen (inloggad), idempotent per löpnummer.
* ``GET  /api/phone/status`` – telefonernas läge och pågående resa (webben och appen).
"""

from __future__ import annotations

import gzip
import json
import sqlite3

from fastapi import Depends, HTTPException, Request
from starlette.concurrency import run_in_threadpool

from .. import phone_ingest

MAX_BODY = 20 * 1024 * 1024


def register_phone(app, cfg, get_conn, auth) -> None:
    def require_server():
        if cfg.role != "server":
            raise HTTPException(404, "telefonloggning tas emot av servern")

    @app.post("/api/phone/points", dependencies=auth + [Depends(require_server)])
    async def phone_points(request: Request, conn: sqlite3.Connection = Depends(get_conn)):
        raw = await request.body()
        if len(raw) > MAX_BODY:
            raise HTTPException(413, "för stort anrop")
        try:
            if request.headers.get("content-encoding", "").lower() == "gzip":
                raw = gzip.decompress(raw)
            body = json.loads(raw)
        except (OSError, ValueError):
            raise HTTPException(422, "ogiltig JSON") from None
        try:
            return await run_in_threadpool(phone_ingest.ingest, conn, cfg, body)
        except (ValueError, KeyError, TypeError) as exc:
            raise HTTPException(422, str(exc)) from None

    @app.get("/api/phone/status", dependencies=auth + [Depends(require_server)])
    def phone_status(conn: sqlite3.Connection = Depends(get_conn)):
        return {"devices": phone_ingest.status(conn)}
