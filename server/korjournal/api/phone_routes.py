"""Telefonen som loggare (beacon i bilen): mottagning av telefonens GPS-punkter på servern.

* ``POST /api/phone/points`` – punkter i sessioner från appen (inloggad), idempotent per löpnummer.
* ``GET  /api/phone/trips``  – nyss avslutade resor från telefonen med förslag (notisen efter en resa).
* ``GET  /api/phone/status`` – telefonernas läge och pågående resa (webben och appen).
"""

from __future__ import annotations

import zlib
import json
import sqlite3

from fastapi import Depends, HTTPException, Request
from starlette.concurrency import run_in_threadpool

from .. import phone_ingest

MAX_BODY = 20 * 1024 * 1024


def register_phone(app, cfg, get_conn, auth) -> None:
    @app.post("/api/phone/points", dependencies=auth)
    async def phone_points(request: Request, conn: sqlite3.Connection = Depends(get_conn)):
        raw = await request.body()
        if len(raw) > MAX_BODY:
            raise HTTPException(413, "för stort anrop")
        try:
            if request.headers.get("content-encoding", "").lower() == "gzip":
                # Packas upp i bitar med tak, så att en liten "zip-bomb" inte fyller minnet.
                d = zlib.decompressobj(16 + zlib.MAX_WBITS)
                raw = d.decompress(raw, MAX_BODY * 4)
                if d.unconsumed_tail:
                    raise HTTPException(413, "för stort anrop")
            body = json.loads(raw)
        except (OSError, ValueError, zlib.error):
            raise HTTPException(422, "ogiltig JSON") from None
        try:
            return await run_in_threadpool(phone_ingest.ingest, conn, cfg, body)
        except (ValueError, KeyError, TypeError) as exc:
            raise HTTPException(422, str(exc)) from None

    @app.get("/api/phone/trips", dependencies=auth)
    def phone_trips(device_id: str, after_id: int | None = None, conn: sqlite3.Connection = Depends(get_conn)):
        return phone_ingest.recent_trips(conn, device_id, after_id, cfg.timezone)

    @app.get("/api/phone/status", dependencies=auth)
    def phone_status(conn: sqlite3.Connection = Depends(get_conn)):
        return {"devices": phone_ingest.status(conn)}
