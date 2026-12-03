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
    sub.add_parser("bt-status", help="felsök internet via Bluetooth (internetdelning från telefonen)")
    spp = sub.add_parser("server-pair", help="koppla bilenheten till servern (huvudlager, t.ex. Proxmox)")
    spp.add_argument("url", help="serverns adress, t.ex. https://korjournal.example.ts.net")
    spp.add_argument("--password", help="serverns lösenord (frågas annars)")
    sub.add_parser("server-status", help="visa synk med servern")
    sub.add_parser("rtc-setup", help="aktivera klockmodul DS3231 (snabbare GPS-fix på Pi 4)")
    sub.add_parser("gps-status", help="felsök GPS-mottagaren (USB, gpsd, fix)")
    sub.add_parser("fingerprint", help="visa säkerhetskoden (CA-certifikatets fingeravtryck) för parkoppling av appen")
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
        print(f"Lösenord sparat i {cfg_path}. Starta om API-tjänsten: systemctl restart korjournal-api")
        return 0
    if args.cmd == "demo":
        return _demo(cfg, args)
    if args.cmd == "fingerprint":
        return _fingerprint(cfg)
    if args.cmd == "ble-status":
        return _ble_status(cfg)
    if args.cmd == "bt-status":
        return _bt_status(cfg)
    if args.cmd == "server-pair":
        return _server_pair(cfg, cfg_path, args)
    if args.cmd == "server-status":
        return _server_status(cfg)
    if args.cmd == "rtc-setup":
        return _rtc_setup()
    if args.cmd == "gps-status":
        return _gps_status(cfg)
    conn = open_db(cfg.db_path)
    if args.cmd == "init-db":
        print(f"Databas klar: {cfg.db_path}")
    elif args.cmd == "revoke-tokens":
        print(f"{revoke_all(conn)} enhet(er) utloggade")
    elif args.cmd == "rebuild-routes":
        from .routes_rebuild import STATE_KEY, rebuild_routes
        n = rebuild_routes(conn, cfg.trip.route_simplify_m)
        conn.execute("INSERT OR REPLACE INTO uplink_state (k, v) VALUES (?, ?)", (STATE_KEY, str(cfg.trip.route_simplify_m)))
        print(f"{n} resor fick ny rutt (tolerans {cfg.trip.route_simplify_m:g} m)")
    elif args.cmd == "set-vehicle":
        from .journal import Journal
        changes = {k: v for k, v in {"registration": args.registration, "description": args.description,
                                     "default_driver": args.driver, "company": args.company}.items() if v}
        Journal(conn).update_vehicle(changes, reason="admin")
        print("Fordon uppdaterat")
    return 0


def _run(cmd: list[str], timeout: float = 10) -> str:
    import shutil
    import subprocess
    if not shutil.which(cmd[0]):
        return ""
    try:
        return subprocess.run(cmd, capture_output=True, text=True, timeout=timeout).stdout.strip()
    except Exception:  # noqa: BLE001
        return ""


def _gps_sample(host: str, port: int, seconds: float = 10.0) -> dict:
    """Läser från gpsd en stund: enheter, antal TPV, bästa läge och satelliter."""
    import json
    import socket
    import time

    out = {"reachable": False, "devices": [], "tpv": 0, "best_mode": 0, "sats": None, "error": None}
    try:
        with socket.create_connection((host, port), timeout=3) as sock:
            out["reachable"] = True
            sock.sendall(b'?WATCH={"enable":true,"json":true};\n')
            sock.settimeout(1)
            buf = b""
            end = time.monotonic() + seconds
            while time.monotonic() < end:
                try:
                    chunk = sock.recv(65536)
                except socket.timeout:
                    continue
                if not chunk:
                    break
                buf += chunk
                while b"\n" in buf:
                    line, buf = buf.split(b"\n", 1)
                    try:
                        m = json.loads(line)
                    except ValueError:
                        continue
                    if m.get("class") == "DEVICES":
                        out["devices"] = [d.get("path") for d in m.get("devices", [])]
                    elif m.get("class") == "DEVICE" and m.get("path") and m["path"] not in out["devices"]:
                        out["devices"].append(m["path"])
                    elif m.get("class") == "TPV":
                        out["tpv"] += 1
                        out["best_mode"] = max(out["best_mode"], int(m.get("mode", 0)))
                    elif m.get("class") == "SKY" and m.get("uSat") is not None:
                        out["sats"] = m["uSat"]
                if out["best_mode"] >= 2 and out["tpv"] >= 3:
                    break
    except OSError as exc:
        out["error"] = str(exc)
    return out


def _gps_status(cfg) -> int:
    import glob
    import os

    print("== USB-enheter")
    usb = _run(["lsusb"])
    print(usb or "(lsusb saknas)")
    print("\n== Serieportar")
    ttys = sorted(glob.glob("/dev/ttyACM*") + glob.glob("/dev/ttyUSB*"))
    by_id = sorted(glob.glob("/dev/serial/by-id/*"))
    print("Portar:", ", ".join(ttys) or "inga")
    for p in by_id:
        print(f"  {os.path.basename(p)} -> {os.path.realpath(p)}")
    gps0 = os.path.realpath("/dev/gps0") if os.path.exists("/dev/gps0") else None
    print("/dev/gps0:", gps0 or "saknas")
    print("\n== Tjänster")
    gpsd_active = _run(["systemctl", "is-active", "gpsd"]) or "okänt"
    mm_active = _run(["systemctl", "is-active", "ModemManager"]) or "inte installerad"
    print("gpsd:", gpsd_active)
    print("ModemManager:", mm_active)
    print("\n== gpsd (läser upp till 10 s)")
    s = _gps_sample(cfg.gpsd_host, cfg.gpsd_port)
    if not s["reachable"]:
        print("Ingen kontakt med gpsd:", s["error"])
    else:
        print("Enheter i gpsd:", ", ".join(s["devices"]) or "inga")
        print(f"Positionsmeddelanden: {s['tpv']}, bästa läge: {['ingen', 'ingen fix', '2D-fix', '3D-fix'][min(s['best_mode'], 3)]}"
              + (f", satelliter: {s['sats']}" if s["sats"] is not None else ""))
    # Uppdateringsfrekvens: önskad (appen/konfigurationen) och vad mottagaren faktiskt kör (loggtjänstens status).
    from .config import gps_rate_file
    from .logger.gps_reader import read_rate_setting
    want = read_rate_setting(gps_rate_file(cfg), cfg.gps_rate_hz)
    actual = None
    try:
        import json as _json
        dev = (_json.loads(Path(cfg.status_path).read_text()).get("device") or {})
        actual = dev.get("rate_hz")
    except (OSError, ValueError):
        pass
    print(f"Frekvens: önskad {want:g} Hz, mottagaren {f'{actual:g} Hz' if actual else 'okänt (loggtjänsten har inte rapporterat)'}")
    # Tid till fix och GPS-hjälp
    from . import gps_assist
    print(f"Klockmodul (RTC): {'ja – systemklockan sattes från den' if gps_assist.rtc_synced() else 'nej (tiden till GPS-hjälpen kommer från telefonen)'}")
    try:
        saved = _json.loads((gps_assist.state_dir(cfg) / "aid.json").read_text())
        print(f"Sparad GPS-hjälp: {len(saved.get('eph', []))} ephemeris, {len(saved.get('alm', []))} almanacka, sparad {saved.get('saved_at', '?')[:16]}")
    except (OSError, ValueError):
        print("Sparad GPS-hjälp: ingen ännu (sparas under körning)")
    try:
        conn = open_db(cfg.db_path)
        rows = conn.execute("SELECT ts, message FROM system_events WHERE kind = 'gps_fix' ORDER BY id DESC LIMIT 5").fetchall()
        if rows:
            print("Tid till fix (senaste starterna):")
            for r in rows:
                d = _json.loads(r["message"])
                extra = f" – med GPS-hjälp ({', '.join(d.get('assist') or [])}, tid från {d.get('time_source')})" if d.get("assisted") else ""
                print(f"  {r['ts'][:16]}  {d['s']:.0f} s{extra}")
    except Exception:  # noqa: BLE001
        pass

    print("\n== Slutsats")
    if not ttys and not by_id:
        print("Pi:n hittar ingen USB-GPS. Kontrollera kabeln, prova en annan USB-port och kör kommandot igen.\n"
              "Syns mottagaren under USB-enheter men inte som serieport saknas drivrutin – skicka utskriften ovan.")
        return 1
    if mm_active == "active":
        print("ModemManager är igång och kan låsa GPS:en. Kör:\n"
              "  sudo systemctl disable --now ModemManager && sudo systemctl mask ModemManager\n"
              "och dra sedan ur och sätt i GPS:en.")
        return 1
    if not s["reachable"]:
        print("gpsd körs inte. Kör:  sudo systemctl restart gpsd   (eller uppdatera bilenheten från appen)")
        return 1
    if not s["devices"]:
        dev = gps0 or ttys[0]
        print(f"gpsd läser inte mottagaren. Kör:  sudo gpsdctl add {dev}\n"
              "Uppdatera bilenheten från appen så sker det automatiskt i fortsättningen.")
        return 1
    if s["tpv"] == 0:
        print("gpsd har mottagaren men får inga data. Dra ur och sätt i GPS:en (gärna via en kort USB-förlängning).")
        return 1
    if s["best_mode"] < 2:
        print("GPS:en fungerar men har ingen fix ännu. Placera den med fri sikt mot himlen (inte inomhus).\n"
              "Första gången kan det ta upp till 15 minuter; därefter brukar det ta under en minut.")
        return 0
    print("Allt fungerar – GPS:en har fix.")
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


def _bt_status(cfg) -> int:
    import shutil
    import subprocess

    from . import btpan

    st = btpan.status(cfg)
    print(f"Kopplade telefoner ({btpan.pan_file(cfg)}): {len(st['paired'])}")
    for d in st["paired"]:
        print(f"  {d['address']}  {d['name']}  kopplad {(d.get('paired_at') or '–')[:16]}")
    print(f"Ihopkoppling öppen: {'ja, ' + str(st['window_left_s']) + ' s kvar' if st['window_open'] else 'nej'}")
    if st.get("error"):
        print(f"Fel vid ihopkoppling: {st['error']}")
    net = st["network"]
    if net is None:
        print("Nätstatus saknas – körs korjournal-netwatch? (systemctl status korjournal-netwatch)")
    else:
        names = {"bluetooth": "Bluetooth-internetdelning", "wifi": "surfzon", "ap": "egen åtkomstpunkt", "none": "ingen"}
        print(f"Internet via: {names[net['via']]}{' (inaktuell status)' if net['stale'] else ''}")
        print(f"Internet nås: {'ja' if net['internet'] else 'nej' if net['internet'] is False else 'okänt'}")
        for a in net["addresses"]:
            print(f"  {a['iface']}: {a['ip']}")
    if shutil.which("nmcli"):
        r = subprocess.run(["nmcli", "-t", "-f", "NAME,TYPE,DEVICE,STATE", "connection", "show"],
                           capture_output=True, text=True, timeout=10)
        rows = [line for line in r.stdout.splitlines() if line.startswith("korjournal-btpan")]
        print("NetworkManager:" if rows else "NetworkManager: ingen anslutning för internetdelning ännu")
        for line in rows:
            print(f"  {line}")
    if st["paired"] and net and not net["bt_connected"]:
        print("Tips: slå på Bluetooth-internetdelning i telefonen (stängs ofta av när telefonen startas om).")
    return 0


def _server_pair(cfg, cfg_path: Path, args) -> int:
    """Parkopplar bilenheten med servern: hämtar en enhetsnyckel och sparar adressen."""
    import json as _json
    import ssl
    import urllib.error
    import urllib.request

    from . import replication
    from .db import connect, migrate, transaction

    url = args.url.rstrip("/")
    if not url.startswith(("https://", "http://")):
        url = "https://" + url
    pw = args.password or getpass.getpass("Serverns lösenord: ")
    req = urllib.request.Request(url + "/api/uplink/pair", method="POST",
                                 data=_json.dumps({"password": pw, "label": "bilenhet"}).encode(),
                                 headers={"Content-Type": "application/json",
                                          "User-Agent": "Korjournal-bilenhet/1 (+https://github.com/Lajnus15/bil)"})
    try:
        with urllib.request.urlopen(req, timeout=20, context=ssl.create_default_context()) as r:
            res = _json.loads(r.read())
    except urllib.error.HTTPError as e:
        print(f"Servern svarade {e.code}: {e.read().decode(errors='replace')[:200]}", file=sys.stderr)
        return 1
    except (urllib.error.URLError, OSError) as e:
        print(f"Kunde inte nå servern: {e}", file=sys.stderr)
        return 1
    _set_config_value(cfg_path, "server_url", url)
    _set_config_value(cfg_path, "server_key", res["key"])
    conn = connect(cfg.db_path)
    migrate(conn)
    with transaction(conn):
        replication.state_set(conn, "manual_upload_pending", bool(res.get("fresh")))
    conn.close()
    print(f"Kopplad till {url}.")
    if res.get("fresh"):
        print("Servern är tom: hela körjournalen (resor, uppgifter och ändringslogg) laddas upp vid första synken.")
    else:
        print("Servern har redan en körjournal – bilenheten laddar upp nya resor och hämtar serverns uppgifter.")
    print("Starta om tjänsterna:  sudo systemctl restart korjournal-api korjournal-uplink")
    return 0


def _server_status(cfg) -> int:
    from . import replication
    from .db import connect

    if not cfg.server_url:
        print("Ingen server parkopplad. Kör:  sudo korjournal-admin server-pair https://…")
        return 0
    conn = connect(cfg.db_path)
    st = lambda k, d=None: replication.state_get(conn, k, d)  # noqa: E731
    print(f"Server: {cfg.server_url}")
    print(f"Senaste uppladdning: {st('last_upload') or 'aldrig'}")
    print(f"Senaste hämtning:    {st('last_pull') or 'aldrig'}")
    max_pt = conn.execute("SELECT COALESCE(MAX(id), 0) FROM gps_points").fetchone()[0]
    print(f"GPS-punkter kvar att ladda upp: {max(0, max_pt - st('points', 0))}")
    pend = conn.execute("SELECT COUNT(*) FROM forward_queue WHERE forwarded_at IS NULL").fetchone()[0]
    failed = conn.execute("SELECT COUNT(*) FROM forward_queue WHERE result IS NOT NULL AND result <> 'ok'").fetchone()[0]
    print(f"Ändringar att skicka vidare: {pend}" + (f" ({failed} avvisades av servern)" if failed else ""))
    if st("manual_upload_pending", False):
        print("Första uppladdningen av körjournalens historik väntar (sker när bilenheten har internet).")
    return 0


def _rtc_setup(boot: Path | None = None, chrony: Path = Path("/etc/chrony/chrony.conf")) -> int:
    """Aktiverar en DS3231-klockmodul (I2C). Kräver omstart. Klockan ställs sedan från GPS:en via chrony."""
    boot = boot or next((p for p in (Path("/boot/firmware/config.txt"), Path("/boot/config.txt")) if p.exists()), None)
    if boot is None:
        print("Hittar inte config.txt (/boot/firmware eller /boot) – är detta en Raspberry Pi?", file=sys.stderr)
        return 1
    text = boot.read_text()
    add = [line for line in ("dtparam=i2c_arm=on", "dtoverlay=i2c-rtc,ds3231") if line not in text]
    if add:
        boot.write_text(text.rstrip() + "\n\n# Körjournal: klockmodul (snabbare GPS-fix)\n" + "\n".join(add) + "\n")
    if chrony.exists() and "rtcsync" not in chrony.read_text():
        with chrony.open("a") as fh:
            fh.write("\n# Körjournal: håll klockmodulen ställd från GPS-tiden\nrtcsync\n")
    if add:
        print(f"Klockmodulen är aktiverad i {boot}. Starta om bilenheten: sudo reboot")
    else:
        print("Klockmodulen var redan aktiverad.")
    print("Efter omstart visar  sudo korjournal-admin gps-status  om klockan används.")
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
