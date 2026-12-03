"""Administrationskommandon på servern: lösenord, databas, utloggning, rutter och demodata."""

from __future__ import annotations

import argparse
import getpass
import re
import sys
from pathlib import Path

from .auth import hash_password, revoke_all
from .config import DEFAULT_CONFIG_PATH, load_config
from .db import open_db


def _set_config_value(path: Path, key: str, value: str) -> None:
    text = path.read_text() if path.exists() else ""
    line = f'{key} = "{value}"'
    pattern = re.compile(rf"^{re.escape(key)}\s*=.*$", re.M)
    if pattern.search(text):
        text = pattern.sub(line, text, count=1)
    else:
        # Före första tabellen ([trip]) så att nyckeln hamnar på toppnivå.
        m = re.search(r"^\[", text, re.M)
        text = (text[:m.start()] + line + "\n\n" + text[m.start():]) if m else (text.rstrip() + "\n" + line + "\n").lstrip()
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text)


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="Körjournal – administration")
    ap.add_argument("--config", default=None)
    sub = ap.add_subparsers(dest="cmd", required=True)
    sp = sub.add_parser("set-password", help="sätt lösenord för appen och webbgränssnittet")
    sp.add_argument("--password", help="(annars frågas interaktivt)")
    sub.add_parser("init-db", help="skapa/migrera databasen")
    sub.add_parser("revoke-tokens", help="logga ut alla enheter")
    sub.add_parser("rebuild-routes", help="räkna om resornas kartrutter från GPS-punkterna (mjukare kurvor)")
    dp = sub.add_parser("demo", help="fyll en (ny) databas med simulerade resor – endast för test")
    dp.add_argument("--days", type=int, default=30)
    dp.add_argument("--classify", action="store_true", help="klassificera en del av resorna")
    vp = sub.add_parser("set-vehicle", help="sätt registreringsnummer m.m.")
    vp.add_argument("--registration")
    vp.add_argument("--description")
    vp.add_argument("--driver")
    vp.add_argument("--company")
    args = ap.parse_args(argv)

    import os
    cfg_path = Path(args.config or os.environ.get("KORJOURNAL_CONFIG", DEFAULT_CONFIG_PATH))
    cfg = load_config(str(cfg_path))

    if args.cmd == "set-password":
        pw = args.password or getpass.getpass("Nytt lösenord: ")
        if not args.password and pw != getpass.getpass("Upprepa: "):
            print("Lösenorden matchar inte", file=sys.stderr)
            return 1
        if len(pw) < 6:
            print("Lösenordet måste vara minst 6 tecken", file=sys.stderr)
            return 1
        _set_config_value(cfg_path, "password_hash", hash_password(pw))
        print(f"Lösenord sparat i {cfg_path}. Starta om servern: systemctl restart korjournal-server")
        return 0
    if args.cmd == "demo":
        return _demo(cfg, args)
    conn = open_db(cfg.db_path)
    if args.cmd == "init-db":
        print(f"Databas klar: {cfg.db_path}")
    elif args.cmd == "revoke-tokens":
        print(f"{revoke_all(conn)} enhet(er) utloggade")
    elif args.cmd == "rebuild-routes":
        from .routes_rebuild import mark_rebuilt, rebuild_routes
        n = rebuild_routes(conn, cfg.trip.route_simplify_m)
        mark_rebuilt(conn, cfg.trip.route_simplify_m)
        print(f"{n} resor fick ny rutt (tolerans {cfg.trip.route_simplify_m:g} m)")
    elif args.cmd == "set-vehicle":
        from .journal import Journal
        changes = {k: v for k, v in {"registration": args.registration, "description": args.description,
                                     "default_driver": args.driver, "company": args.company}.items() if v}
        Journal(conn).update_vehicle(changes, reason="admin")
        print("Fordon uppdaterat")
    return 0


def _demo(cfg, args) -> int:
    from datetime import datetime

    from .journal import Journal
    from .sim import demo_places, demo_sessions

    conn = open_db(cfg.db_path)
    if conn.execute("SELECT COUNT(*) FROM trips").fetchone()[0]:
        print("Databasen innehåller redan resor – demo körs bara på en tom databas", file=sys.stderr)
        return 1
    j = Journal(conn, cfg.timezone)
    j.update_vehicle({"registration": "ABC 123", "description": "Volvo V60", "default_driver": "Kim Svensson",
                      "company": "Exempelbolaget AB"}, reason="demo")
    for p in demo_places():
        j.save_place(p)
    conn.close()
    # Resorna "loggas" av en simulerad telefon: varje resa är en session (beaconen syns).
    from datetime import timedelta
    from . import phone_ingest
    from .db import utcnow
    conn = open_db(cfg.db_path)
    for i, fixes in enumerate(demo_sessions(args.days)):
        pts = [[n, int(f.ts.timestamp() * 1000), f.lat, f.lon, f.speed, None, None, 5.0] for n, f in enumerate(fixes)]
        phone_ingest.ingest(conn, cfg, {"device_id": "demo", "label": "Demotelefon",
                                        "sessions": [{"key": f"demo-{i}", "start": pts[0][1], "points": pts, "end": True}]})
    phone_ingest.close_stale_all(conn, cfg, now=utcnow() + timedelta(days=1))
    conn.close()
    conn = open_db(cfg.db_path)
    j = Journal(conn, cfg.timezone)
    trips = sorted(j.list_trips(limit=100000), key=lambda t: t["start_ts"])
    year = datetime.now().year
    j.set_odometer(year, "year_start", 48210, f"{year}-01-01", reason="demo")
    if args.classify:
        for t in trips[: max(0, len(trips) - 6)]:
            if t["end_place"] in ("Acme AB", "Nordbygg"):
                place = next(p for p in demo_places() if p["name"] == t["end_place"])
                j.update_trip(t["id"], {"classification": "business", "customer": place["default_customer"],
                                        "purpose": place["default_purpose"], "visit_address": place["address"]})
            elif t["end_place"] == "Kontoret" or t["start_place"] == "Kontoret":
                j.update_trip(t["id"], {"classification": "business", "purpose": "Resa till/från kontoret (ärende)"})
            else:
                j.update_trip(t["id"], {"classification": "private"})
    print(f"Demo klar: {len(trips)} resor i {cfg.db_path}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
