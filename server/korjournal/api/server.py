"""Startar servern (uvicorn): API och webbgränssnitt. HTTPS sköts framför servern (t.ex. Cloudflare Tunnel)."""

from __future__ import annotations

import argparse
import logging
import sys

import uvicorn

from ..config import load_config
from .app import create_app


def _rebuild_routes_once(cfg) -> None:
    """Räknar om rutterna i bakgrunden en gång när förenklingens tolerans ändrats."""
    import threading

    from ..db import connect
    from ..routes_rebuild import rebuild_if_needed

    def run():
        try:
            conn = connect(cfg.db_path)
            try:
                rebuild_if_needed(conn, cfg.trip.route_simplify_m)
            finally:
                conn.close()
        except Exception:  # noqa: BLE001
            logging.getLogger("korjournal.routes").exception("Kunde inte räkna om rutterna")

    threading.Thread(target=run, name="rebuild-routes", daemon=True).start()


def _start_phone_closer(cfg) -> None:
    """Stänger telefonresor som är öppna när telefonen slutat logga och räknar trängselskatt för
    avslutade resor (en gång i minuten)."""
    import threading

    from .. import phone_ingest, tolls
    from ..db import connect

    def loop():
        while True:
            try:
                conn = connect(cfg.db_path)
                try:
                    phone_ingest.close_stale_all(conn, cfg)
                    tolls.process_pending(conn, cfg.timezone, tolls.load_data(cfg.tolls_file))
                finally:
                    conn.close()
            except Exception:  # noqa: BLE001 – får aldrig stoppa servern
                logging.getLogger("korjournal.phone").exception("Kunde inte stänga telefonresor")
            stop.wait(60)

    stop = threading.Event()
    threading.Thread(target=loop, name="phone-closer", daemon=True).start()


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="Körjournal – API och app")
    ap.add_argument("--config")
    ap.add_argument("--host")
    ap.add_argument("--port", type=int)
    ap.add_argument("--no-tls", action="store_true", help=argparse.SUPPRESS)   # äldre tjänstefiler
    args = ap.parse_args(argv)
    logging.basicConfig(level=logging.INFO)
    cfg = load_config(args.config)
    app = create_app(cfg)
    _rebuild_routes_once(cfg)
    _start_phone_closer(cfg)
    uvicorn.run(app, host=args.host or cfg.api_host, port=args.port or cfg.api_port, log_level="info",
                proxy_headers=False)
    return 0


if __name__ == "__main__":
    sys.exit(main())
