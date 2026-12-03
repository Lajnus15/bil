"""REST-API för mobilappen. Serverar även PWA:n (statiska filer)."""

from __future__ import annotations

import json
import re
import shutil
import sqlite3
import time
from datetime import datetime
from pathlib import Path
from typing import Any, Iterator

from fastapi import Depends, FastAPI, HTTPException, Query, Request
from fastapi.responses import FileResponse, JSONResponse, Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from .. import __version__
from ..auth import check_token, issue_token, verify_password
from ..backup import export_zip, list_backups
from ..config import Config, load_config
from ..db import connect, migrate
from ..journal import Conflict, Journal, NotFound, ValidationError
from ..version import installed_version
from ..reports.model import build_report
from ..reports.pdf import render_pdf
from ..reports.xlsx import render_xlsx


class LoginIn(BaseModel):
    password: str
    label: str = ""


class BlePairIn(BaseModel):
    label: str = Field(default="", max_length=100)
    replace_client_id: str | None = Field(default=None, max_length=64)


class TripPatchIn(BaseModel):
    changes: dict[str, Any]
    base_revision: int | None = None
    op_id: str | None = Field(default=None, max_length=100)
    reason: str | None = Field(default=None, max_length=500)
    client_id: str | None = Field(default=None, max_length=100)
    force: bool = False


class GeocodeIn(BaseModel):
    which: str
    address: str
    source: str = "nominatim"


class TimeIn(BaseModel):
    ts: str


class GpsIn(BaseModel):
    rate_hz: float


class BtAddressIn(BaseModel):
    address: str


class OpIn(BaseModel):
    op_id: str | None = None
    reason: str | None = None
    client_id: str | None = None


class OdometerIn(BaseModel):
    year: int
    kind: str
    value_km: float
    reading_date: str | None = None
    note: str | None = None
    op_id: str | None = None
    reason: str | None = None
    client_id: str | None = None


class VehicleIn(BaseModel):
    changes: dict[str, Any]
    op_id: str | None = None
    reason: str | None = None
    client_id: str | None = None


class PlaceIn(BaseModel):
    data: dict[str, Any]
    op_id: str | None = None
    client_id: str | None = None
    apply_to_past: bool = False


def create_app(cfg: Config | None = None) -> FastAPI:
    cfg = cfg or load_config()
    app = FastAPI(title="Körjournal", version=__version__, docs_url="/api/docs", openapi_url="/api/openapi.json")
    app.state.cfg = cfg

    c = connect(cfg.db_path)
    migrate(c)
    c.close()

    def get_conn() -> Iterator[sqlite3.Connection]:
        conn = connect(cfg.db_path)
        try:
            yield conn
        finally:
            conn.close()

    def journal(conn: sqlite3.Connection = Depends(get_conn)) -> Journal:
        return Journal(conn, cfg.timezone)

    def require_auth(request: Request, conn: sqlite3.Connection = Depends(get_conn)) -> None:
        token = None
        auth = request.headers.get("authorization", "")
        if auth.lower().startswith("bearer "):
            token = auth[7:].strip()
        token = token or request.query_params.get("token")
        if check_token(conn, token):
            return
        # Bilenheten mot servern (vidarebefordrade ändringar, synk av manuella uppgifter).
        from .uplink_routes import check_device_key
        if check_device_key(conn, request.headers.get("x-device-key")):
            return
        raise HTTPException(401, "inloggning krävs")

    @app.exception_handler(NotFound)
    async def _nf(_, exc):
        return JSONResponse({"detail": str(exc)}, status_code=404)

    @app.exception_handler(ValidationError)
    async def _ve(_, exc):
        return JSONResponse({"detail": str(exc)}, status_code=422)

    @app.exception_handler(Conflict)
    async def _cf(_, exc: Conflict):
        return JSONResponse({"detail": "konflikt", "fields": exc.fields, "current": exc.current}, status_code=409)

    # ------------------------------------------------------------------ öppna
    @app.get("/api/health")
    def health():
        return {"ok": True, "version": installed_version() or __version__, "server_time": datetime.now().astimezone().isoformat(),
                "auth_configured": bool(cfg.password_hash), "role": cfg.role}

    def check_password(request: Request, conn: sqlite3.Connection, password: str) -> None:
        """Lösenordskontroll med spärr: högst 10 felaktiga försök per IP och kvart (servern kan nås från internet)."""
        # Bakom Cloudflare Tunnel: besökarens adress i CF-Connecting-IP; annars X-Forwarded-For/anslutningen.
        ip = (request.headers.get("cf-connecting-ip", "").strip()
              or request.headers.get("x-forwarded-for", "").split(",")[0].strip()
              or (request.client.host if request.client else "?"))
        now = time.time()
        conn.execute("DELETE FROM login_attempts WHERE ts < ?", (now - 900,))
        if conn.execute("SELECT COUNT(*) FROM login_attempts WHERE ip = ?", (ip,)).fetchone()[0] >= 10:
            raise HTTPException(429, "för många felaktiga försök – vänta en kvart")
        # Totalt tak (adressen kan förfalskas bakom en proxy): 50 felaktiga försök per kvart.
        if conn.execute("SELECT COUNT(*) FROM login_attempts").fetchone()[0] >= 50:
            raise HTTPException(429, "för många felaktiga försök – vänta en kvart")
        if not cfg.password_hash or not verify_password(password, cfg.password_hash):
            conn.execute("INSERT INTO login_attempts (ip, ts) VALUES (?, ?)", (ip, now))
            time.sleep(1.0)
            raise HTTPException(401, "fel lösenord")

    @app.post("/api/auth/login")
    def login(body: LoginIn, request: Request, conn: sqlite3.Connection = Depends(get_conn)):
        check_password(request, conn, body.password)
        return {"token": issue_token(conn, body.label or "app")}

    auth = [Depends(require_auth)]

    # ------------------------------------------------------------------ server som huvudlager
    from .uplink_routes import ForwardRecorder, register_uplink
    register_uplink(app, cfg, get_conn, auth, check_password)
    from .phone_routes import register_phone
    register_phone(app, cfg, get_conn, auth)
    if cfg.role == "vehicle" and cfg.server_url:
        # Ändringar som appen gör direkt mot bilenheten skickas vidare till servern (korjournal-uplink).
        app.add_middleware(ForwardRecorder, db_path=cfg.db_path)

    if cfg.role == "server":
        # Funktioner som bara finns på bilenheten (uppdatering, Bluetooth, GPS) ska inte köras på servern.
        # Servern uppdaterar sig själv bara när den är installerad med install-lxc.sh (inte i Docker).
        vehicle_only = re.compile(r"^/api/(system/(update-bundle|bt-pan|gps|time)|ble/)")

        @app.middleware("http")
        async def _vehicle_only(request: Request, call_next):
            if vehicle_only.match(request.url.path):
                return JSONResponse({"detail": "finns bara på bilenheten"}, status_code=404)
            if request.url.path == "/api/system/update" and not server_self_update():
                return JSONResponse({"detail": "servern uppdateras med docker compose pull"}, status_code=404)
            return await call_next(request)

    @app.middleware("http")
    async def _security_headers(request: Request, call_next):
        resp = await call_next(request)
        resp.headers.setdefault("X-Content-Type-Options", "nosniff")
        # Bara ursprunget (https://värd) skickas vidare – OSM:s kartserver nekar kartbitar helt utan Referer.
        resp.headers.setdefault("Referrer-Policy", "strict-origin-when-cross-origin")
        resp.headers.setdefault("X-Frame-Options", "DENY")
        return resp

    # ------------------------------------------------------------------ uppdatering (bilenheten och servern)
    def server_self_update() -> bool:
        from .. import updater
        return (updater.PREFIX / "install-lxc.sh").is_file()

    latest_cache: dict = {"at": 0.0, "manifest": None, "error": None}

    def _latest_manifest() -> tuple[dict | None, str | None]:
        """Senaste version från GitHub (via telefonens surfzon). Cachas en timme."""
        from .. import updater
        if time.time() - latest_cache["at"] > 3600:
            try:
                latest_cache["manifest"] = updater.fetch_manifest(cfg.update_url, timeout=4)
                latest_cache["error"] = None
            except Exception as exc:  # noqa: BLE001
                latest_cache["manifest"], latest_cache["error"] = None, str(exc)
            latest_cache["at"] = time.time()
        return latest_cache["manifest"], latest_cache["error"]

    @app.get("/api/system/version", dependencies=auth)
    def system_version(refresh: bool = False):
        from .. import updater
        if refresh:
            latest_cache["at"] = 0.0
        manifest, err = _latest_manifest()
        current = installed_version() or __version__
        latest = manifest.get("version") if manifest else None
        return {"installed": current, "latest": latest, "update_available": updater.is_newer(latest, current),
                "check_error": err, "status": updater.read_status(),
                "pending": updater.request_path().exists(),
                "self_update": cfg.role != "server" or server_self_update()}

    @app.post("/api/system/update", dependencies=auth)
    def system_update(force: bool = False):
        from .. import updater
        updater.STATE_DIR.mkdir(parents=True, exist_ok=True)
        updater.write_status("requested")
        updater.request_path().write_text(json.dumps({"source": "github", "force": force}))
        return {"status": "requested"}

    @app.post("/api/system/update-bundle", dependencies=auth)
    async def system_update_bundle(request: Request, version: str | None = None, sha256: str | None = None):
        """Appen laddar upp versionspaketet (när bilenheten själv saknar internet)."""
        from .. import updater
        updater.STATE_DIR.mkdir(parents=True, exist_ok=True)
        dest = updater.STATE_DIR / "upload.tar.gz"
        size = 0
        with open(dest, "wb") as fh:
            async for chunk in request.stream():
                size += len(chunk)
                if size > 80 * 1024 * 1024:
                    raise HTTPException(413, "paketet är för stort")
                fh.write(chunk)
        if sha256 and updater.sha256_file(dest) != sha256.lower():
            dest.unlink(missing_ok=True)
            raise HTTPException(422, "kontrollsumman stämmer inte")
        updater.write_status("requested", target=version)
        updater.request_path().write_text(json.dumps({"source": "file", "file": str(dest), "sha256": sha256,
                                                      "version": version}))
        return {"status": "requested", "bytes": size}

    # ------------------------------------------------------------------ Bluetooth
    @app.post("/api/ble/pair", dependencies=auth)
    def ble_pair(body: BlePairIn, conn: sqlite3.Connection = Depends(get_conn)):
        """Skapar en nyckel för krypterad Bluetooth-trafik. Anropas av appen över den pinnade
        HTTPS-förbindelsen (eller via Bluetooth av en redan parkopplad klient som byter nyckel)."""
        from ..ble.codec import INFO_UUID, REQ_UUID, RESP_UUID, SERVICE_UUID
        from ..ble.dispatch import create_client
        import base64
        if body.replace_client_id:
            conn.execute("DELETE FROM ble_clients WHERE client_id = ?", (body.replace_client_id,))
        client_id, key = create_client(conn, body.label)
        return {"client_id": client_id, "key": base64.b64encode(key).decode(), "service_uuid": SERVICE_UUID,
                "req_uuid": REQ_UUID, "resp_uuid": RESP_UUID, "info_uuid": INFO_UUID, "name": "Körjournal"}

    # ------------------------------------------------------------------ status
    # ------------------------------------------------------------------ telefonens tid (GPS-hjälp)
    @app.post("/api/system/time", dependencies=auth)
    def phone_time(body: TimeIn):
        """Telefonens klocka – ger GPS-hjälpen pålitlig tid vid start (Pi 4 saknar klocka med batteri)."""
        from datetime import timezone as _tz
        from .. import gps_assist
        try:
            ts = datetime.fromisoformat(body.ts.replace("Z", "+00:00"))
        except ValueError:
            raise HTTPException(422, "ogiltig tid") from None
        if ts.tzinfo is None or ts.year < 2024:
            raise HTTPException(422, "ogiltig tid")
        p = Path(cfg.status_path)
        try:
            gps_time = json.loads(p.read_text()).get("gps_time")
            if gps_time and abs((ts - datetime.fromisoformat(gps_time.replace("Z", "+00:00"))).total_seconds()) > 30 * 86400:
                raise HTTPException(422, "tiden skiljer sig för mycket från GPS-tiden")
        except (OSError, ValueError):
            pass
        gps_assist._write(gps_assist.run_dir(cfg) / "phone-time.json",
                          {"phone_ts": ts.astimezone(_tz.utc).isoformat(), "received_monotonic": time.monotonic(),
                           "boot_id": gps_assist.boot_id()})
        return {"status": "ok"}

    # ------------------------------------------------------------------ GPS-frekvens
    @app.get("/api/system/gps", dependencies=auth)
    def gps_settings():
        from ..config import gps_rate_file
        from ..logger.gps_reader import RATES_HZ, read_rate_setting
        return {"rate_hz": read_rate_setting(gps_rate_file(cfg), cfg.gps_rate_hz), "options": list(RATES_HZ),
                "default_hz": cfg.gps_rate_hz}

    @app.put("/api/system/gps", dependencies=auth)
    def set_gps_settings(body: GpsIn):
        from ..btpan import write_json
        from ..config import gps_rate_file
        from ..logger.gps_reader import RATES_HZ
        if float(body.rate_hz) not in RATES_HZ:
            raise HTTPException(422, "frekvensen måste vara 1, 2 eller 5 Hz")
        write_json(Path(gps_rate_file(cfg)), {"rate_hz": float(body.rate_hz)})
        return gps_settings()

    # ------------------------------------------------------------------ internet via Bluetooth
    @app.get("/api/system/bt-pan", dependencies=auth)
    def bt_pan_status():
        from .. import btpan
        return btpan.status(cfg)

    @app.post("/api/system/bt-pan/pair", dependencies=auth)
    def bt_pan_pair():
        from .. import btpan
        btpan.request_pair(cfg)
        return {"status": "ok", "window_s": btpan.PAIR_WINDOW_S}

    @app.post("/api/system/bt-pan/forget", dependencies=auth)
    def bt_pan_forget(body: BtAddressIn):
        from .. import btpan
        try:
            btpan.request_forget(cfg, body.address)
        except ValueError as exc:
            raise HTTPException(422, str(exc)) from None
        return btpan.status(cfg)

    @app.get("/api/status", dependencies=auth)
    def status(j: Journal = Depends(journal)):
        logger = None
        p = Path(cfg.status_path)
        if p.is_file():
            try:
                logger = json.loads(p.read_text())
                age = time.time() - p.stat().st_mtime
                logger["running"] = age < 30
                logger["age_s"] = round(age)
            except (OSError, ValueError):
                logger = None
        backups = list_backups(cfg.backup_dir)
        disk = shutil.disk_usage(Path(cfg.db_path).parent)
        counts = j.conn.execute(
            "SELECT (SELECT COUNT(*) FROM trips), (SELECT COUNT(*) FROM gps_points)").fetchone()
        last_power_loss = j.conn.execute(
            "SELECT ts FROM system_events WHERE kind = 'power_loss' ORDER BY id DESC LIMIT 1").fetchone()
        return {
            "logger": logger,
            "last_backup": backups[-1].name if backups else None,
            "backup_count": len(backups),
            "disk_free_mb": disk.free // 1_000_000,
            "disk_total_mb": disk.total // 1_000_000,
            "db_size_mb": round(Path(cfg.db_path).stat().st_size / 1e6, 1) if Path(cfg.db_path).exists() else 0,
            "trip_count": counts[0],
            "point_count": counts[1],
            "last_power_loss": last_power_loss[0] if last_power_loss else None,
            "network": _network(),
        }

    def _network():
        from .. import btpan
        return btpan.read_network(cfg)

    @app.get("/api/events", dependencies=auth)
    def events(limit: int = 50, j: Journal = Depends(journal)):
        rows = j.conn.execute("SELECT * FROM system_events ORDER BY id DESC LIMIT ?", (min(limit, 500),))
        return [dict(r) for r in rows]

    # ------------------------------------------------------------------ resor
    @app.get("/api/trips", dependencies=auth)
    def trips(year: int | None = None, month: int | None = Query(None, ge=1, le=12),
              classification: str | None = None, status: str | None = None,
              start: str | None = None, end: str | None = None,
              limit: int = Query(200, le=5000), offset: int = 0, j: Journal = Depends(journal)):
        if year:
            start, end = j.period_bounds(year, month)
        return j.list_trips(start, end, classification, status, limit, offset)

    @app.get("/api/sync", dependencies=auth)
    def sync_data(since: str | None = None, audit_after: int = 0, j: Journal = Depends(journal)):
        """Inkrementell synk: ändrade resor sedan `since`, nya rader i ändringsloggen m.m."""
        return j.sync_changes(since, audit_after)

    @app.get("/api/routes", dependencies=auth)
    def routes(start: str | None = None, end: str | None = None, j: Journal = Depends(journal)):
        """Rutter för kartvyn i appen (ett datumspann)."""
        return j.routes(start, end)

    @app.get("/api/trips/{trip_id}", dependencies=auth)
    def trip(trip_id: int, j: Journal = Depends(journal)):
        return j.get_trip(trip_id)

    @app.get("/api/trips/{trip_id}/points", dependencies=auth)
    def trip_points(trip_id: int, j: Journal = Depends(journal)):
        return j.trip_points(trip_id)

    @app.get("/api/trips/{trip_id}/history", dependencies=auth)
    def trip_history(trip_id: int, j: Journal = Depends(journal)):
        return j.trip_history(trip_id)

    @app.post("/api/trips/{trip_id}/merge-next", dependencies=auth)
    def merge_next(trip_id: int, body: OpIn, j: Journal = Depends(journal)):
        return j.merge_with_next(trip_id, op_id=body.op_id, client_id=body.client_id)

    @app.post("/api/trips/{trip_id}/unmerge", dependencies=auth)
    def unmerge(trip_id: int, body: OpIn, j: Journal = Depends(journal)):
        return j.unmerge(trip_id, op_id=body.op_id, client_id=body.client_id)

    @app.patch("/api/trips/{trip_id}", dependencies=auth)
    def patch_trip(trip_id: int, body: TripPatchIn, j: Journal = Depends(journal)):
        return j.update_trip(trip_id, body.changes, body.base_revision, op_id=body.op_id, reason=body.reason,
                             client_id=body.client_id, force=body.force)

    @app.put("/api/trips/{trip_id}/geocode", dependencies=auth)
    def put_geocode(trip_id: int, body: GeocodeIn, j: Journal = Depends(journal)):
        if body.source not in ("nominatim", "phone"):
            raise HTTPException(422, "ogiltig källa")
        j.set_geocode(trip_id, body.which, body.address, body.source)
        return {"status": "ok"}

    # ------------------------------------------------------------------ mätarställning
    @app.get("/api/odometer", dependencies=auth)
    def odometer(year: int | None = None, j: Journal = Depends(journal)):
        return j.list_odometer(year)

    @app.post("/api/odometer", dependencies=auth)
    def post_odometer(body: OdometerIn, j: Journal = Depends(journal)):
        return j.set_odometer(body.year, body.kind, body.value_km, body.reading_date, body.note,
                              op_id=body.op_id, reason=body.reason, client_id=body.client_id)

    @app.put("/api/odometer/{reading_id}", dependencies=auth)
    def put_odometer(reading_id: int, body: OdometerIn, j: Journal = Depends(journal)):
        return j.set_odometer(body.year, body.kind, body.value_km, body.reading_date, body.note,
                              op_id=body.op_id, reason=body.reason, client_id=body.client_id, reading_id=reading_id)

    @app.post("/api/odometer/{reading_id}/delete", dependencies=auth)
    def delete_odometer(reading_id: int, body: OpIn, j: Journal = Depends(journal)):
        return j.delete_odometer(reading_id, op_id=body.op_id, reason=body.reason, client_id=body.client_id)

    # ------------------------------------------------------------------ fordon, platser
    @app.get("/api/vehicle", dependencies=auth)
    def vehicle(j: Journal = Depends(journal)):
        return j.get_vehicle()

    @app.put("/api/vehicle", dependencies=auth)
    def put_vehicle(body: VehicleIn, j: Journal = Depends(journal)):
        return j.update_vehicle(body.changes, op_id=body.op_id, reason=body.reason, client_id=body.client_id)

    @app.get("/api/places", dependencies=auth)
    def places(include_inactive: bool = False, j: Journal = Depends(journal)):
        return j.list_places(include_inactive)

    @app.post("/api/places", dependencies=auth)
    def post_place(body: PlaceIn, j: Journal = Depends(journal)):
        return j.save_place(body.data, op_id=body.op_id, client_id=body.client_id, apply_to_past=body.apply_to_past)

    @app.put("/api/places/{place_id}", dependencies=auth)
    def put_place(place_id: int, body: PlaceIn, j: Journal = Depends(journal)):
        return j.save_place(body.data, place_id, op_id=body.op_id, client_id=body.client_id,
                            apply_to_past=body.apply_to_past)

    @app.delete("/api/places/{place_id}", dependencies=auth)
    def delete_place(place_id: int, j: Journal = Depends(journal)):
        return j.save_place({"active": False}, place_id)

    # ------------------------------------------------------------------ sammanställning, rapporter
    @app.get("/api/summary", dependencies=auth)
    def summary(year: int, month: int | None = Query(None, ge=1, le=12), j: Journal = Depends(journal)):
        return j.summary(year, month)

    @app.get("/api/reports/{year}.{fmt}", dependencies=auth)
    def report_year(year: int, fmt: str, j: Journal = Depends(journal)):
        return _report(j, year, None, fmt)

    @app.get("/api/reports/{year}/{month}.{fmt}", dependencies=auth)
    def report_month(year: int, month: int, fmt: str, j: Journal = Depends(journal)):
        if not 1 <= month <= 12:
            raise HTTPException(422, "ogiltig månad")
        return _report(j, year, month, fmt)

    def _report(j: Journal, year: int, month: int | None, fmt: str) -> Response:
        r = build_report(j, year, month)
        reg = (r.registration or "bil").replace(" ", "")
        name = f"korjournal-{reg}-{year}" + (f"-{month:02d}" if month else "")
        if fmt == "pdf":
            return Response(render_pdf(r), media_type="application/pdf",
                            headers={"Content-Disposition": f'attachment; filename="{name}.pdf"'})
        if fmt == "xlsx":
            return Response(render_xlsx(r),
                            media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                            headers={"Content-Disposition": f'attachment; filename="{name}.xlsx"'})
        raise HTTPException(404, "okänt format")

    # ------------------------------------------------------------------ backup
    @app.get("/api/backup/export", dependencies=auth)
    def backup_export():
        data = export_zip(cfg)
        stamp = datetime.now().strftime("%Y%m%d-%H%M")
        return Response(data, media_type="application/zip",
                        headers={"Content-Disposition": f'attachment; filename="korjournal-backup-{stamp}.zip"'})

    @app.get("/api/ca.crt")
    def ca_cert():
        p = Path(cfg.tls_cert).parent / "ca.crt"
        if not p.is_file():
            raise HTTPException(404, "CA-certifikat saknas")
        return FileResponse(p, media_type="application/x-x509-ca-cert", filename="korjournal-ca.crt")

    # ------------------------------------------------------------------ PWA
    static = Path(cfg.static_dir)
    if static.is_dir():
        @app.get("/sw.js", include_in_schema=False)
        def sw():
            # Service workern får aldrig cachas av webbläsaren, annars uppdateras appen inte.
            return FileResponse(static / "sw.js", media_type="text/javascript",
                                headers={"Cache-Control": "no-cache"})

        app.mount("/", StaticFiles(directory=static, html=True), name="app")

    return app
