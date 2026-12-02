"""korjournal-uplink: bilenheten ↔ servern (Proxmox), när bilenheten har internet.

Varje varv (var 15:e sekund när servern nås):

1. **Vidarebefordra** ändringar som appen gjort direkt mot bilenheten (``forward_queue``) med samma
   op_id – servern tillämpar dem en gång.
2. **Ladda upp** rådata i batchar (gzip) med markörer som sparas först när servern bekräftat, samt
   bilenhetens status (position, GPS, resa) som servern visar som live-läge. Första gången mot en tom
   server laddas även de manuella uppgifterna och ändringsloggen upp.
3. **Hämta** serverns manuella uppgifter till bilenhetens kopia (efter steg 1, så inget skrivs över
   innan servern fått det), så att appen ser samma sak via Bluetooth och platsmatchningen stämmer.

Utan nät händer inget – allt ligger kvar i databasen och skickas nästa gång.
"""

from __future__ import annotations

import argparse
import gzip
import json
import logging
import signal
import ssl
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

from . import replication as rep
from .db import connect, iso, migrate, transaction, utcnow

log = logging.getLogger("korjournal.uplink")

INTERVAL_S = 15
USER_AGENT = "Korjournal-bilenhet/1 (+https://github.com/Lajnus15/bil)"
MAX_BATCHES_PER_RUN = 20


class Offline(Exception):
    """Servern nås inte just nu."""


class Http:
    """Minimal HTTPS-klient mot servern (standardbiblioteket). Byts ut mot en testklient i tester."""

    def __init__(self, base: str, key: str, timeout: float = 20.0):
        self.base, self.key, self.timeout = base.rstrip("/"), key, timeout
        self.ctx = ssl.create_default_context()

    def request(self, method: str, path: str, body=None, *, compress: bool = False) -> tuple[int, object]:
        data = None
        # Egen användaragent: Cloudflares bot-/webbläsarkontroll kan stoppa "Python-urllib".
        headers = {"X-Device-Key": self.key, "Accept": "application/json", "User-Agent": USER_AGENT}
        if body is not None:
            data = json.dumps(body).encode()
            headers["Content-Type"] = "application/json"
            if compress:
                data = gzip.compress(data, 6)
                headers["Content-Encoding"] = "gzip"
        req = urllib.request.Request(self.base + path, data=data, method=method, headers=headers)
        try:
            with urllib.request.urlopen(req, timeout=self.timeout, context=self.ctx) as r:
                return r.status, json.loads(r.read() or b"null")
        except urllib.error.HTTPError as e:
            try:
                payload = json.loads(e.read() or b"null")
            except ValueError:
                payload = None
            return e.code, payload
        except (urllib.error.URLError, OSError, TimeoutError) as e:
            raise Offline(str(e)) from None


def _read_json(p: Path) -> dict | None:
    try:
        return json.loads(p.read_text())
    except (OSError, ValueError):
        return None


def forward(conn, http: Http) -> int:
    """Skickar väntande ändringar i ordning. Konflikter/valideringsfel noteras och hoppas över."""
    sent = 0
    for row in conn.execute("SELECT * FROM forward_queue WHERE forwarded_at IS NULL ORDER BY id").fetchall():
        try:
            body = json.loads(row["body"]) if row["body"] else None
        except ValueError:
            body = None
        status, payload = http.request(row["method"], row["path"], body)
        if status >= 500:
            raise Offline(f"servern svarade {status}")
        result = "ok" if status < 300 else f"{status}: {json.dumps(payload, ensure_ascii=False)[:300]}"
        if status >= 300:
            log.warning("Ändringen %s %s tillämpades inte på servern (%s)", row["method"], row["path"], result)
        with transaction(conn):
            conn.execute("UPDATE forward_queue SET forwarded_at = ?, result = ? WHERE id = ?",
                         (iso(utcnow()), result, row["id"]))
        sent += 1
    return sent


def upload(conn, http: Http, status: dict | None = None, network: dict | None = None) -> dict:
    """Laddar upp rådata (och vid behov hela den manuella historiken första gången)."""
    totals = {"points": 0, "trips": 0, "events": 0, "batches": 0}
    for i in range(MAX_BATCHES_PER_RUN):
        batch = rep.export_raw(conn)
        body = {k: batch[k] for k in ("sessions", "points", "trips", "events")}
        if i == 0:
            body["status"], body["network"] = status, network
        if not batch["more"] and rep.state_get(conn, "manual_upload_pending", False):
            body["manual"] = rep.export_manual_full(conn)
        code, res = http.request("POST", "/api/uplink/batch", body, compress=True)
        if code == 401:
            raise Offline("servern känner inte igen bilenheten – kör korjournal-admin server-pair igen")
        if code >= 300:
            raise Offline(f"servern svarade {code}: {res}")
        rep.commit_cursors(conn, batch["cursors"])
        if "manual" in body:
            with transaction(conn):
                rep.state_set(conn, "manual_upload_pending", False)
            log.info("Manuella uppgifter uppladdade första gången: %s", (res or {}).get("manual"))
        for k in ("points", "trips", "events"):
            totals[k] += len(batch[k])
        totals["batches"] += 1
        if not batch["more"]:
            break
    with transaction(conn):
        rep.state_set(conn, "last_upload", iso(utcnow()))
    return totals


def pull_manual(conn, http: Http) -> dict | None:
    """Hämtar serverns manuella uppgifter. Görs inte innan bilenhetens egen historik laddats upp."""
    if rep.state_get(conn, "manual_upload_pending", False):
        return None
    since = rep.state_get(conn, "manual_since")
    code, res = http.request("GET", "/api/uplink/manual" + (f"?since={since}" if since else ""))
    if code >= 300 or not isinstance(res, dict):
        raise Offline(f"servern svarade {code}")
    n = rep.apply_manual(conn, res)
    with transaction(conn):
        rep.state_set(conn, "manual_since", res["cursor"])
        rep.state_set(conn, "last_pull", iso(utcnow()))
    return n


def run_once(cfg, conn, http: Http) -> dict:
    run = Path(cfg.status_path).parent
    out = {"forwarded": forward(conn, http)}
    out["uploaded"] = upload(conn, http, _read_json(Path(cfg.status_path)), _read_json(run / "network.json"))
    out["pulled"] = pull_manual(conn, http)
    return out


def main(argv: list[str] | None = None) -> int:
    from .config import load_config

    ap = argparse.ArgumentParser(description="Körjournal – synk med servern (huvudlager)")
    ap.add_argument("--config")
    ap.add_argument("--once", action="store_true", help="ett varv och avsluta")
    ap.add_argument("-v", "--verbose", action="store_true")
    args = ap.parse_args(argv)
    logging.basicConfig(level=logging.DEBUG if args.verbose else logging.INFO,
                        format="%(levelname)s %(name)s: %(message)s")
    cfg = load_config(args.config)
    if not cfg.server_url or not cfg.server_key:
        log.info("Ingen server parkopplad (korjournal-admin server-pair) – avslutar")
        return 0
    conn = connect(cfg.db_path)
    migrate(conn)
    http = Http(cfg.server_url, cfg.server_key)
    stop = {"v": False}
    signal.signal(signal.SIGTERM, lambda *_: stop.update(v=True))
    offline_logged = False
    while not stop["v"]:
        try:
            r = run_once(cfg, conn, http)
            if offline_logged or r["uploaded"]["points"] or r["forwarded"]:
                log.info("Synkat med servern: %s", r)
            offline_logged = False
            wait = INTERVAL_S
        except Offline as exc:
            if not offline_logged:
                log.info("Servern nås inte (%s) – försöker igen", exc)
                offline_logged = True
            wait = 60
        except Exception:  # noqa: BLE001 – tjänsten ska aldrig dö av ett enstaka fel
            log.exception("Fel vid synk med servern")
            wait = 60
        if args.once:
            break
        for _ in range(wait):
            if stop["v"]:
                break
            time.sleep(1)
    conn.close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
