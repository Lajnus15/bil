"""Strömhantering: övervakar tändningssignal (valfritt) och stänger av säkert.

Används med en UPS/supercap-modul som håller Pi:n vid liv några sekunder efter
att tändningen slagits av, och en GPIO-ingång kopplad (via optokopplare eller
spänningsdelare!) till tändningsplus. När signalen försvunnit i
``ignition_off_delay_s`` sekunder:

1. loggtjänsten stoppas (skriver buffrad data, markerar sessionen som korrekt avslutad),
2. en backup tas om den senaste är äldre än en timme,
3. systemet stängs av (``systemctl poweroff``).

Utan tändningssignal (``ignition_gpio = -1``) gör tjänsten ingenting – systemet
klarar ändå plötsliga strömavbrott tack vare WAL och återhämtning vid start.
"""

from __future__ import annotations

import argparse
import logging
import subprocess
import sys
import time

from .backup import create_backup, list_backups
from .config import load_config

log = logging.getLogger("korjournal.power")


def _read_pin_factory(pin: int, active_low: bool):
    try:
        from gpiozero import DigitalInputDevice  # type: ignore
    except ImportError:
        log.error("gpiozero saknas – installera python3-gpiozero")
        return None
    # pull_up=True: ingången är aktiv när den dras till jord (t.ex. optokopplare) –
    # gpiozero inverterar då värdet så att value == 1 betyder "tändning på".
    dev = DigitalInputDevice(pin, pull_up=active_low)
    return lambda: bool(dev.value)


def safe_shutdown(cfg, dry_run: bool = False) -> None:
    log.warning("Tändning av – kontrollerad avstängning")
    cmds = [["systemctl", "stop", "korjournal-logger.service"]]
    for c in cmds:
        if dry_run:
            log.info("(test) %s", " ".join(c))
        else:
            subprocess.run(c, timeout=20, check=False)
    try:
        backups = list_backups(cfg.backup_dir)
        if not backups or time.time() - backups[-1].stat().st_mtime > 3600:
            create_backup(cfg)
    except Exception as exc:  # noqa: BLE001 – avstängningen får aldrig stoppas
        log.error("Backup vid avstängning misslyckades: %s", exc)
    if dry_run:
        log.info("(test) systemctl poweroff")
    else:
        subprocess.run(["sync"], check=False)
        subprocess.run(["systemctl", "poweroff"], check=False)


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="Körjournal – tändningsövervakning")
    ap.add_argument("--config")
    ap.add_argument("--dry-run", action="store_true")
    args = ap.parse_args(argv)
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s")
    cfg = load_config(args.config)
    if cfg.ignition_gpio < 0:
        log.info("Ingen tändningssignal konfigurerad – avslutar")
        return 0
    read = _read_pin_factory(cfg.ignition_gpio, cfg.ignition_active_low)
    if read is None:
        return 1
    off_since = None
    while True:
        on = read()
        if on:
            off_since = None
        else:
            off_since = off_since or time.monotonic()
            if time.monotonic() - off_since >= cfg.ignition_off_delay_s:
                safe_shutdown(cfg, args.dry_run)
                return 0
        time.sleep(0.5)


if __name__ == "__main__":
    sys.exit(main())
