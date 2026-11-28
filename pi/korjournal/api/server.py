"""Startar API-servern (uvicorn) med TLS om certifikat finns."""

from __future__ import annotations

import argparse
import logging
import sys
from pathlib import Path

import uvicorn

from ..config import load_config
from .app import create_app


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="Körjournal – API och app")
    ap.add_argument("--config")
    ap.add_argument("--host")
    ap.add_argument("--port", type=int)
    ap.add_argument("--no-tls", action="store_true", help="kör utan TLS (endast utveckling)")
    args = ap.parse_args(argv)
    logging.basicConfig(level=logging.INFO)
    cfg = load_config(args.config)
    app = create_app(cfg)
    tls = not args.no_tls and Path(cfg.tls_cert).is_file() and Path(cfg.tls_key).is_file()
    if not tls and not args.no_tls:
        logging.warning("TLS-certifikat saknas (%s) – kör utan TLS. PWA-installation kräver HTTPS.", cfg.tls_cert)
    uvicorn.run(
        app,
        host=args.host or cfg.api_host,
        port=args.port or (cfg.api_port if tls else 8080),
        ssl_certfile=cfg.tls_cert if tls else None,
        ssl_keyfile=cfg.tls_key if tls else None,
        log_level="info",
        proxy_headers=False,
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
