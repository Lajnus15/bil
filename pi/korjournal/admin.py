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


if __name__ == "__main__":
    sys.exit(main())
