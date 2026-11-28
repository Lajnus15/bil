"""Administrationskommandon: lösenord, initiering, utloggning av alla enheter."""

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
    sp = sub.add_parser("set-password", help="sätt lösenord för appen")
    sp.add_argument("--password", help="(annars frågas interaktivt)")
    sub.add_parser("init-db", help="skapa/migrera databasen")
    sub.add_parser("revoke-tokens", help="logga ut alla enheter")
    sub.add_parser("ble-status", help="visa Bluetooth-status och parkopplade appar")
    sub.add_parser("fingerprint", help="visa säkerhetskoden (CA-certifikatets fingeravtryck) för parkoppling av appen")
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
        print(f"Lösenord sparat i {cfg_path}. Starta om API-tjänsten: systemctl restart korjournal-api")
        return 0
    if args.cmd == "demo":
        return _demo(cfg, args)
    if args.cmd == "fingerprint":
        return _fingerprint(cfg)
    if args.cmd == "ble-status":
        return _ble_status(cfg)
    conn = open_db(cfg.db_path)
    if args.cmd == "init-db":
        print(f"Databas klar: {cfg.db_path}")
    elif args.cmd == "revoke-tokens":
        print(f"{revoke_all(conn)} enhet(er) utloggade")
    elif args.cmd == "set-vehicle":
        from .journal import Journal
        changes = {k: v for k, v in {"registration": args.registration, "description": args.description,
                                     "default_driver": args.driver, "company": args.company}.items() if v}
        Journal(conn).update_vehicle(changes, reason="admin")
        print("Fordon uppdaterat")
    return 0


def _ble_status(cfg) -> int:
    import shutil
    import subprocess

    from .ble.codec import SERVICE_UUID

    print(f"Tjänst (UUID): {SERVICE_UUID}")
    if shutil.which("systemctl"):
        for unit in ("bluetooth", "korjournal-ble"):
            r = subprocess.run(["systemctl", "is-active", unit], capture_output=True, text=True)
            print(f"{unit}: {r.stdout.strip() or r.stderr.strip()}")
    if shutil.which("bluetoothctl"):
        r = subprocess.run(["bluetoothctl", "show"], capture_output=True, text=True, timeout=10)
        for line in r.stdout.splitlines():
            if any(k in line for k in ("Controller", "Powered", "Alias", "Discoverable", "ActiveInstances")):
                print(line.strip())
    conn = open_db(cfg.db_path)
    rows = conn.execute("SELECT client_id, label, created_at, last_seen_at FROM ble_clients ORDER BY created_at").fetchall()
    print(f"Parkopplade appar: {len(rows)}")
    for r in rows:
        print(f"  {r['client_id']}  {r['label'] or ''}  skapad {r['created_at'][:16]}  senast {(r['last_seen_at'] or '–')[:16]}")
    return 0


def _fingerprint(cfg) -> int:
    import hashlib
    import ssl

    ca = Path(cfg.tls_cert).parent / "ca.crt"
    if not ca.is_file():
        print(f"Hittar inte {ca}", file=sys.stderr)
        return 1
    der = ssl.PEM_cert_to_DER_cert(ca.read_text())
    fp = hashlib.sha256(der).hexdigest().upper()
    short = " ".join(fp[i:i + 4] for i in range(0, 16, 4))
    print(f"Säkerhetskod (jämför med appen): {short}")
    print(f"Fullständigt SHA-256-fingeravtryck: {':'.join(fp[i:i + 2] for i in range(0, len(fp), 2))}")
    return 0


def _demo(cfg, args) -> int:
    import json
    import tempfile
    from datetime import datetime, timezone

    from .journal import Journal
    from .logger.gps_reader import FileSource
    from .logger.service import LoggerService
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
    sessions = demo_sessions(args.days)
    cfg.commit_interval_s = 0
    with tempfile.TemporaryDirectory() as d:
        for i, fixes in enumerate(sessions + [[]]):
            path = f"{d}/s{i}.jsonl"
            with open(path, "w") as fh:
                if not fixes:   # sista: Pi:n startar "nu" hemma och stänger gårdagens resa
                    from .sim import DEMO_PLACES, Track
                    tr = Track(DEMO_PLACES["Hem"][0], DEMO_PLACES["Hem"][1], datetime.now(timezone.utc)).stand(20)
                    fixes = tr.fixes
                for f in fixes:
                    fh.write(json.dumps({"class": "TPV", "mode": 3, "time": f.ts.isoformat().replace("+00:00", "Z"),
                                         "lat": f.lat, "lon": f.lon, "speed": f.speed, "hdop": f.hdop}) + "\n")
                if i < len(sessions):
                    fh.write('{"class": "_POWER_CUT"}\n')
            svc = LoggerService(cfg, FileSource(path))
            svc.run()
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
