# Körjournal – Raspberry Pi + mobilapp

Automatisk digital körjournal för en företagsbil. En Raspberry Pi med USB-GPS registrerar
alla resor och lagrar dem lokalt i SQLite. Användaren klassificerar och kompletterar resorna i en
mobilapp (PWA) via telefonens surfzon. Ingen molntjänst, ingen extern databas, ingen permanent
internetanslutning.

```
 Bilens 12 V (tändning) ─► DC-DC 5 V ─► Raspberry Pi ◄── USB-GPS
                                           │  gpsd → korjournal-logger → SQLite (WAL)
                                           │  korjournal-api (HTTPS :443) + PWA
                                           ▼
                            Telefonens surfzon (Wi-Fi)  ◄──►  Android-telefon (PWA)
                                                              • offline-cache + utkorg
                                                              • kartor/adresser via mobildata
```

## Innehåll

| Katalog | Innehåll |
|---|---|
| `pi/korjournal/logger/` | GPS-läsning (gpsd), resedetektering (tillståndsmaskin), lagring |
| `pi/korjournal/journal.py` | Klassificering, ändringslogg, mätarställning, sammanställningar |
| `pi/korjournal/api/` | REST-API (FastAPI) som även serverar appen |
| `pi/korjournal/reports/` | Körjournal som PDF och Excel (Skatteverkets uppgifter) |
| `pi/korjournal/backup.py` | Säkerhetskopior, rotation, korruptionsskydd, export |
| `pi/korjournal/power.py` | Valfri tändningssignal → säker avstängning |
| `app/` | PWA (Preact + Vite, Leaflet, IndexedDB) |
| `deploy/` | `install.sh`, systemd-enheter, certifikat- och nätverksskript |
| `docs/` | [Hårdvara](docs/hardware.md), [Android-installation](docs/android.md), [Drift och funktion](docs/drift.md) |

## Snabbstart (Raspberry Pi)

1. Flasha Raspberry Pi OS Lite (64-bit, Bookworm eller senare) och koppla in hårdvaran ([docs/hardware.md](docs/hardware.md)).
2. Klona repot på Pi:n och kör:
   ```bash
   sudo ./deploy/install.sh --ssid "Telefonens surfzon" --psk "surfzonslösenord"
   ```
   Skriptet installerar gpsd, chrony (tid från GPS), avahi (`korjournal.local`), skapar TLS-certifikat,
   NetworkManager-profiler, systemd-tjänster och frågar efter ett lösenord till appen.
3. Installera CA-certifikatet och appen på telefonen enligt [docs/android.md](docs/android.md).

## Utveckling

```bash
python3 -m venv .venv && .venv/bin/pip install -e 'pi[test]'
.venv/bin/pytest pi
```

Demodata och lokal körning utan Pi:

```bash
export KORJOURNAL_CONFIG=$PWD/dev/config.toml KORJOURNAL_DB=$PWD/dev/k.db KORJOURNAL_BACKUP_DIR=$PWD/dev/backups KORJOURNAL_STATUS=$PWD/dev/status.json KORJOURNAL_STATIC=$PWD/app/dist
```

```bash
.venv/bin/korjournal-admin demo --days 30 --classify
```

```bash
.venv/bin/korjournal-admin set-password --password demo123
```

```bash
(cd app && npm install && npm run build)
```

```bash
.venv/bin/korjournal-api --no-tls --port 8080
```

Öppna http://localhost:8080. GPS kan även spelas upp från fil: `korjournal-logger --replay spår.jsonl`
(gpsd-JSON, en TPV per rad).
