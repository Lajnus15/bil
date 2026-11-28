"""Säkerhetskopiering och skydd mot korruption.

* ``create_backup`` – konsistent kopia via SQLites online-backup-API (säkert medan
  loggern skriver), kontrolleras med ``PRAGMA integrity_check``.
* Rotation: de ``keep`` senaste + en per månad i ``keep_monthly`` månader.
* ``check_and_recover`` – körs före tjänsterna vid uppstart. Om databasen är
  korrupt flyttas den undan och senaste giltiga backup återställs.
* ``export_zip`` – fullständig export (databas + JSON + kontrollsummor) för arkivering.
"""

from __future__ import annotations

import argparse
import hashlib
import io
import json
import logging
import os
import shutil
import sqlite3
import sys
import zipfile
from datetime import datetime
from pathlib import Path

from .config import Config, load_config
from .db import connect, iso, log_event, migrate, utcnow

log = logging.getLogger("korjournal.backup")
PREFIX = "korjournal-"


def integrity_ok(path: str | Path) -> bool:
    try:
        conn = sqlite3.connect(f"file:{path}?mode=ro", uri=True, timeout=30)
        try:
            res = conn.execute("PRAGMA integrity_check").fetchone()[0]
            return res == "ok"
        finally:
            conn.close()
    except sqlite3.DatabaseError:
        return False


def backup_to(src_path: str, dest: Path) -> Path:
    dest.parent.mkdir(parents=True, exist_ok=True)
    tmp = dest.with_suffix(".tmp")
    if tmp.exists():
        tmp.unlink()
    src = sqlite3.connect(f"file:{src_path}", uri=True, timeout=30)
    dst = sqlite3.connect(str(tmp))
    try:
        src.backup(dst, pages=256)
    finally:
        dst.close()
        src.close()
    with open(tmp, "rb+") as fh:
        os.fsync(fh.fileno())
    if not integrity_ok(tmp):
        tmp.unlink(missing_ok=True)
        raise RuntimeError("backupen klarade inte integritetskontrollen")
    tmp.replace(dest)
    _fsync_dir(dest.parent)
    return dest


def _fsync_dir(path: Path) -> None:
    try:
        fd = os.open(path, os.O_RDONLY)
        try:
            os.fsync(fd)
        finally:
            os.close(fd)
    except OSError:
        pass


def create_backup(cfg: Config, now: datetime | None = None) -> Path:
    now = now or utcnow()
    name = f"{PREFIX}{now.strftime('%Y%m%d-%H%M%S')}.db"
    dest = backup_to(cfg.db_path, Path(cfg.backup_dir) / name)
    if cfg.secondary_backup_dir and Path(cfg.secondary_backup_dir).is_dir():
        try:
            shutil.copy2(dest, Path(cfg.secondary_backup_dir) / name)
        except OSError as exc:
            log.warning("Kunde inte kopiera till sekundär backupplats: %s", exc)
    rotate(Path(cfg.backup_dir), cfg.backup_keep, cfg.backup_keep_monthly)
    try:
        conn = connect(cfg.db_path)
        log_event(conn, "backup", dest.name)
        conn.close()
    except sqlite3.DatabaseError:
        pass
    return dest


def list_backups(backup_dir: str | Path) -> list[Path]:
    d = Path(backup_dir)
    if not d.is_dir():
        return []
    return sorted(d.glob(f"{PREFIX}*.db"))


def rotate(backup_dir: Path, keep: int, keep_monthly: int) -> list[Path]:
    files = list_backups(backup_dir)
    keep_set = set(files[-keep:]) if keep > 0 else set()
    monthly: dict[str, Path] = {}
    for f in files:
        month = f.name[len(PREFIX):len(PREFIX) + 6]
        monthly.setdefault(month, f)           # äldsta i varje månad
    for month in sorted(monthly)[-keep_monthly:]:
        keep_set.add(monthly[month])
    removed = []
    for f in files:
        if f not in keep_set:
            f.unlink(missing_ok=True)
            removed.append(f)
    return removed


def check_and_recover(cfg: Config) -> str:
    db = Path(cfg.db_path)
    if not db.exists():
        return "missing"
    if integrity_ok(db):
        return "ok"
    log.error("Databasen är korrupt – försöker återställa från backup")
    stamp = utcnow().strftime("%Y%m%d-%H%M%S")
    corrupt_dir = db.parent / "corrupt"
    corrupt_dir.mkdir(exist_ok=True)
    for suffix in ("", "-wal", "-shm"):
        p = Path(str(db) + suffix)
        if p.exists():
            p.replace(corrupt_dir / f"{db.name}{suffix}.{stamp}")
    for candidate in reversed(list_backups(cfg.backup_dir)):
        if integrity_ok(candidate):
            shutil.copy2(candidate, db)
            conn = connect(str(db))
            log_event(conn, "restored", f"databasen återställd från {candidate.name} (korrupt kopia sparad i {corrupt_dir})")
            conn.close()
            return f"restored:{candidate.name}"
    return "unrecoverable"


def _sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def export_zip(cfg: Config) -> bytes:
    """Zip med databaskopia, JSON-export av alla tabeller och SHA-256-summor."""
    tmpdir = Path(cfg.backup_dir) / ".export"
    tmpdir.mkdir(parents=True, exist_ok=True)
    snap = backup_to(cfg.db_path, tmpdir / "korjournal.db")
    conn = sqlite3.connect(str(snap))
    conn.row_factory = sqlite3.Row
    tables = [r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")]
    files: dict[str, bytes] = {"korjournal.db": snap.read_bytes()}
    for t in tables:
        if t in ("api_tokens", "ble_clients"):   # hemligheter följer inte med
            continue
        rows = [dict(r) for r in conn.execute(f"SELECT * FROM {t}")]
        files[f"json/{t}.json"] = json.dumps(rows, ensure_ascii=False, indent=1).encode()
    conn.close()
    meta = {"created": iso(utcnow()), "schema_version": 1, "files": {k: _sha256(v) for k, v in files.items()}}
    files["manifest.json"] = json.dumps(meta, indent=2).encode()
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
        for name, data in files.items():
            zf.writestr(name, data)
    snap.unlink(missing_ok=True)
    return buf.getvalue()


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="Körjournal – säkerhetskopiering")
    ap.add_argument("command", choices=["backup", "check", "list"], nargs="?", default="backup")
    ap.add_argument("--config")
    args = ap.parse_args(argv)
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s")
    cfg = load_config(args.config)
    if args.command == "check":
        res = check_and_recover(cfg)
        if res == "missing":
            conn = connect(cfg.db_path)
            migrate(conn)
            conn.close()
        print(res)
        return 0 if res != "unrecoverable" else 1
    if args.command == "list":
        for f in list_backups(cfg.backup_dir):
            print(f.name, f.stat().st_size)
        return 0
    if not Path(cfg.db_path).exists():
        print("ingen databas ännu")
        return 0
    print(create_backup(cfg))
    return 0


if __name__ == "__main__":
    sys.exit(main())
