"""korjournal-update: uppdaterar bilenheten till senaste versionen från GitHub Releases.

Flöde (körs som root av korjournal-update.service, som startas av korjournal-update.path när
appen begär en uppdatering via API:t):

1. Läs begäran (update/request.json): hämta från GitHub, eller använd ett paket som appen laddat upp.
2. Hämta version.json och paketet (via telefonens surfzon), kontrollera SHA-256.
3. Packa upp och kör paketets ``deploy/install.sh --update`` (programvara, app och tjänster).
4. Misslyckas installationen återställs föregående Python-miljö och app.

Status skrivs löpande till update/status.json som API:t visar i appen.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import logging
import os
import shutil
import subprocess
import sys
import tarfile
import tempfile
import urllib.request
from pathlib import Path

from .db import iso, utcnow
from .version import installed_version, parse_version

log = logging.getLogger("korjournal.update")

DEFAULT_URL = "https://github.com/Lajnus15/bil/releases/download/android-latest/version.json"
STATE_DIR = Path(os.environ.get("KORJOURNAL_UPDATE_DIR", "/var/lib/korjournal/update"))
PREFIX = Path(os.environ.get("KORJOURNAL_PREFIX", "/opt/korjournal"))


class UpdateError(RuntimeError):
    pass


def status_path() -> Path:
    return STATE_DIR / "status.json"


def request_path() -> Path:
    return STATE_DIR / "request.json"


def write_status(state: str, **extra) -> dict:
    st = {"state": state, "ts": iso(utcnow()), "installed": installed_version(), **extra}
    STATE_DIR.mkdir(parents=True, exist_ok=True)
    tmp = status_path().with_suffix(".tmp")
    tmp.write_text(json.dumps(st, ensure_ascii=False))
    os.chmod(tmp, 0o644)
    tmp.replace(status_path())
    log.info("Status: %s %s", state, extra.get("message", ""))
    return st


def read_status() -> dict | None:
    try:
        return json.loads(status_path().read_text())
    except (OSError, ValueError):
        return None


def fetch_manifest(url: str = DEFAULT_URL, timeout: float = 10) -> dict:
    req = urllib.request.Request(url, headers={"User-Agent": "korjournal-updater"})
    with urllib.request.urlopen(req, timeout=timeout) as r:  # noqa: S310 – fast https-adress
        return json.loads(r.read().decode("utf-8"))


def is_newer(latest: str | None, current: str | None) -> bool:
    if not latest:
        return False
    if not current or current.startswith("dev"):
        return True
    return parse_version(latest) > parse_version(current)


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as fh:
        for chunk in iter(lambda: fh.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def download(url: str, dest: Path, timeout: float = 60) -> None:
    req = urllib.request.Request(url, headers={"User-Agent": "korjournal-updater"})
    with urllib.request.urlopen(req, timeout=timeout) as r, open(dest, "wb") as fh:  # noqa: S310
        shutil.copyfileobj(r, fh)


def extract(bundle: Path, dest: Path) -> Path:
    with tarfile.open(bundle, "r:gz") as tf:
        try:
            tf.extractall(dest, filter="data")
        except TypeError:
            # Python < 3.11.4 saknar filter – kontrollera sökvägarna själv.
            root = dest.resolve()
            for m in tf.getmembers():
                target = (dest / m.name).resolve()
                if not str(target).startswith(str(root)) or m.issym() or m.islnk() or m.isdev():
                    raise UpdateError(f"otillåten fil i paketet: {m.name}")
            tf.extractall(dest)  # noqa: S202 – kontrollerat ovan
    if not (dest / "deploy" / "install.sh").is_file() or not (dest / "wheels").is_dir():
        raise UpdateError("paketet saknar install.sh eller wheels")
    return dest


def _snapshot(prefix: Path) -> Path:
    snap = prefix.parent / (prefix.name + ".prev")
    if snap.exists():
        shutil.rmtree(snap)
    snap.mkdir(parents=True)
    for name in ("venv", "app", "VERSION"):
        src = prefix / name
        if src.is_dir():
            shutil.copytree(src, snap / name, symlinks=True)
        elif src.is_file():
            shutil.copy2(src, snap / name)
    return snap


def _restore(prefix: Path, snap: Path) -> None:
    for name in ("venv", "app", "VERSION"):
        src, dst = snap / name, prefix / name
        if not src.exists():
            continue
        if dst.is_dir():
            shutil.rmtree(dst)
        elif dst.exists():
            dst.unlink()
        if src.is_dir():
            shutil.copytree(src, dst, symlinks=True)
        else:
            shutil.copy2(src, dst)


def install_bundle(bundle: Path, expected_sha: str | None, version: str | None,
                   runner=None, prefix: Path | None = None) -> None:
    """Kontrollerar, packar upp och installerar ett versionspaket. Återställer vid fel."""
    prefix = prefix or PREFIX
    runner = runner or (lambda script: subprocess.run(["bash", str(script), "--update"], check=True,
                                                      capture_output=True, text=True, timeout=1200))
    if expected_sha and sha256_file(bundle) != expected_sha.lower():
        raise UpdateError("kontrollsumman stämmer inte – paketet är skadat eller fel fil")
    with tempfile.TemporaryDirectory(prefix="korjournal-update-") as tmp:
        pkg = extract(bundle, Path(tmp))
        write_status("installing", target=version or (pkg / "VERSION").read_text().strip())
        snap = _snapshot(prefix)
        try:
            runner(pkg / "deploy" / "install.sh")
        except subprocess.CalledProcessError as exc:
            _restore(prefix, snap)
            tail = (exc.stdout or "")[-600:] + (exc.stderr or "")[-600:]
            raise UpdateError(f"installationen misslyckades och föregående version återställdes: {tail.strip()}") from exc
        except Exception:
            _restore(prefix, snap)
            raise


def run_update(req: dict, url: str = DEFAULT_URL) -> dict:
    current = installed_version()
    with tempfile.TemporaryDirectory(prefix="korjournal-dl-") as tmp:
        if req.get("source") == "file":
            bundle = Path(req["file"])
            if not bundle.is_file():
                raise UpdateError("uppladdat paket saknas")
            install_bundle(bundle, req.get("sha256"), req.get("version"))
            target = req.get("version")
        else:
            write_status("checking")
            try:
                m = fetch_manifest(url)
            except Exception as exc:  # noqa: BLE001
                raise UpdateError(f"bilenheten når inte GitHub ({exc}). Uppdatera via appen i stället – "
                                  "den skickar paketet till bilenheten.") from exc
            target = m.get("version")
            if not req.get("force") and not is_newer(target, current):
                return write_status("up_to_date", latest=target)
            write_status("downloading", target=target)
            bundle = Path(tmp) / "pi.tar.gz"
            download(m["pi"]["url"], bundle)
            install_bundle(bundle, m["pi"]["sha256"], target)
    return write_status("done", previous=current, target=target)


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="Körjournal – uppdatera bilenheten")
    ap.add_argument("--check", action="store_true", help="visa installerad och senaste version")
    ap.add_argument("--from-request", action="store_true", help="kör begäran från appen (systemd)")
    ap.add_argument("--from-file", help="installera ett nedladdat versionspaket (korjournal-pi.tar.gz)")
    ap.add_argument("--force", action="store_true", help="installera även om versionen inte är nyare")
    ap.add_argument("--url", default=DEFAULT_URL)
    args = ap.parse_args(argv)
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s")

    if args.check:
        current = installed_version()
        try:
            latest = fetch_manifest(args.url).get("version")
        except Exception as exc:  # noqa: BLE001
            print(f"Installerad: {current or 'okänd'}. Kunde inte hämta senaste version: {exc}")
            return 1
        print(f"Installerad: {current or 'okänd'}. Senaste: {latest}."
              + (" Uppdatering finns." if is_newer(latest, current) else " Redan senaste."))
        return 0

    if args.from_request:
        rp = request_path()
        try:
            req = json.loads(rp.read_text())
        except (OSError, ValueError):
            req = {"source": "github"}
        rp.unlink(missing_ok=True)   # så att .path-enheten inte startar om oss
    elif args.from_file:
        req = {"source": "file", "file": args.from_file}
    else:
        req = {"source": "github"}
    if args.force:
        req["force"] = True
    try:
        st = run_update(req, args.url)
    except Exception as exc:  # noqa: BLE001
        write_status("failed", message=str(exc))
        print(f"Uppdateringen misslyckades: {exc}", file=sys.stderr)
        return 1
    print("Redan senaste versionen." if st["state"] == "up_to_date" else f"Uppdaterad till {st.get('target')}.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
