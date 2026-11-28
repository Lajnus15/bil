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
2. Anslut Pi:n till internet (t.ex. hemmets Wi-Fi) och kör ett enda kommando:
   ```bash
   curl -fsSL https://raw.githubusercontent.com/Lajnus15/bil/main/deploy/bootstrap.sh | sudo bash -s -- --ssid "Telefonens surfzon" --psk "surfzonslösenord"
   ```
   Det laddar ner senaste färdiga version och installerar gpsd, chrony (tid från GPS), avahi, Bluetooth-tjänsten,
   TLS-certifikat, nätverksprofiler och systemd-tjänster, och frågar efter ett lösenord till appen.
3. Installera Android-appen från [Releases](https://github.com/Lajnus15/bil/releases/latest) och parkoppla
   den med bilenheten enligt [docs/android.md](docs/android.md).

Därefter uppdateras både appen och bilenheten med en knapp i appen (*Inställningar → Uppdateringar*).

## Android-appen

`app/` byggs både som webbapp och som Android-app (Capacitor, `app/android/`). GitHub Actions
(`.github/workflows/android.yml`) bygger en signerad APK vid varje ändring i `app/` och publicerar den under
Releases tillsammans med bilenhetens versionspaket (`korjournal-pi.tar.gz`) och `version.json`.
Appen kommunicerar med Pi:n via ett eget plugin (`PiPlugin.java`): via surfzonen (HTTPS, hittar bilenheten med
mDNS och litar bara på den parkopplade enhetens certifikat) eller via Bluetooth LE ("HTTP över BLE", AES-256-GCM,
se `pi/korjournal/ble/codec.py` och `BleCodec.java`). Med Android 12+ väcker `CompanionDeviceManager` appen när
bilenheten kommer inom räckvidd och nya resor hämtas i bakgrunden.

APK:n signeras med `app/android/korjournal-sideload.keystore` (incheckad, så att uppdateringar kan installeras
ovanpå varandra). Vill du använda en egen, hemlig nyckel: lägg in hemligheterna `ANDROID_KEYSTORE_BASE64`,
`ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS` och `ANDROID_KEY_PASSWORD` i repots inställningar. Observera att
appen då måste avinstalleras en gång innan versionen med ny nyckel kan installeras.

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
