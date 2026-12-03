"""Konfiguration. Läses från TOML (standard /etc/korjournal/config.toml).

Sökväg kan överstyras med miljövariabeln KORJOURNAL_CONFIG. Alla värden har
rimliga standardvärden så att systemet fungerar utan konfigurationsfil.
"""

from __future__ import annotations

import os
import tomllib
from dataclasses import dataclass, field, fields
from pathlib import Path

DEFAULT_CONFIG_PATH = "/etc/korjournal/config.toml"


@dataclass
class TripConfig:
    # Start av resa
    start_speed_kmh: float = 7.0          # hastighet som räknas som körning
    start_duration_s: float = 10.0        # så länge hastigheten måste hålla i sig
    start_distance_m: float = 100.0       # alternativt: så långt från ankarpunkten
    # Stopp
    stop_speed_kmh: float = 3.0           # under detta räknas bilen som stillastående
    stop_timeout_s: float = 300.0         # stillastående (motor igång) längre än detta avslutar resan
    # GPS-bortfall och strömavbrott
    gap_threshold_s: float = 15.0         # lucka längre än så räknas som bortfall
    merge_gap_s: float = 300.0            # bortfall/avbrott kortare än så → samma resa
    resume_radius_m: float = 300.0        # inom denna radie efter långt avbrott → bilen har stått still
    gap_min_avg_speed_kmh: float = 10.0   # långt bortfall + långt bort: fortsätt bara om snitthastigheten är rimlig för körning
    max_gap_continue_s: float = 3600.0    # aldrig överbrygga längre bortfall än så
    # Brusfilter
    max_hdop: float = 6.0
    max_speed_kmh: float = 250.0          # orimliga hopp kastas
    min_step_m: float = 8.0               # minsta förflyttning som adderas till sträckan vid låg fart
    # Loggning
    idle_record_interval_s: float = 15.0  # lagringsintervall när bilen står still
    min_trip_distance_m: float = 200.0    # kortare "resor" (t.ex. flytt på parkering) kasseras inte men flaggas
    anchor_max_distance_m: float = 2000.0 # sista kända position används som startpunkt om den är så här nära
    route_simplify_m: float = 3.0         # tolerans när rutten förenklas (lägre = mjukare kurvor, fler punkter)


@dataclass
class Config:
    db_path: str = "/var/lib/korjournal/korjournal.db"
    backup_dir: str = "/var/lib/korjournal/backups"
    backup_keep: int = 14
    backup_keep_monthly: int = 24
    secondary_backup_dir: str = ""        # t.ex. monterat USB-minne
    gpsd_host: str = "127.0.0.1"
    gpsd_port: int = 2947
    # Roll: "vehicle" (bilenheten i bilen) eller "server" (huvudlager, t.ex. LXC på Proxmox).
    role: str = "vehicle"
    # Bilenheten: serverns adress och enhetsnyckel (sätts av `korjournal-admin server-pair`).
    server_url: str = ""
    server_key: str = ""
    gps_rate_hz: float = 2.0              # mottagarens uppdateringsfrekvens (1, 2 eller 5 Hz); kan ändras i appen
    commit_interval_s: float = 5.0
    heartbeat_interval_s: float = 30.0
    status_path: str = "/run/korjournal/status.json"
    timezone: str = "Europe/Stockholm"
    update_url: str = "https://github.com/Lajnus15/bil/releases/download/android-latest/version.json"
    # API
    api_host: str = "0.0.0.0"
    api_port: int = 443
    tls_cert: str = "/etc/korjournal/tls/server.crt"
    tls_key: str = "/etc/korjournal/tls/server.key"
    password_hash: str = ""               # skapas med `korjournal-admin set-password`
    static_dir: str = "/opt/korjournal/app"
    # Ström
    ignition_gpio: int = -1               # -1 = ingen tändningssignal ansluten
    ignition_active_low: bool = False
    ignition_off_delay_s: float = 5.0
    trip: TripConfig = field(default_factory=TripConfig)


def gps_rate_file(cfg: "Config") -> str:
    """Appens val av GPS-frekvens (skrivs av API:t, läses av loggtjänsten)."""
    return str(Path(cfg.db_path).parent / "gps.json")


def _apply(obj, data: dict) -> None:
    known = {f.name: f for f in fields(obj)}
    for key, value in data.items():
        if key not in known:
            continue
        current = getattr(obj, key)
        if isinstance(current, TripConfig) and isinstance(value, dict):
            _apply(current, value)
        else:
            setattr(obj, key, type(current)(value) if current is not None else value)


def load_config(path: str | None = None) -> Config:
    cfg = Config()
    path = path or os.environ.get("KORJOURNAL_CONFIG", DEFAULT_CONFIG_PATH)
    p = Path(path)
    if p.is_file():
        with p.open("rb") as fh:
            _apply(cfg, tomllib.load(fh))
    # Miljövariabler för de vanligaste sökvägarna (praktiskt vid utveckling/test).
    if os.environ.get("KORJOURNAL_DB"):
        cfg.db_path = os.environ["KORJOURNAL_DB"]
    if os.environ.get("KORJOURNAL_BACKUP_DIR"):
        cfg.backup_dir = os.environ["KORJOURNAL_BACKUP_DIR"]
    if os.environ.get("KORJOURNAL_STATUS"):
        cfg.status_path = os.environ["KORJOURNAL_STATUS"]
    if os.environ.get("KORJOURNAL_STATIC"):
        cfg.static_dir = os.environ["KORJOURNAL_STATIC"]
    return cfg
