# Teknik

För dig som vill förstå hur systemet fungerar eller bygga vidare på det.

- [Arkitektur](#arkitektur)
- [Tjänster på bilenheten](#tjänster-på-bilenheten)
- [Resedetektering](#resedetektering)
- [Data och spårbarhet](#data-och-spårbarhet)
- [Mätarställning](#mätarställning)
- [Synk och offline](#synk-och-offline)
- [Anslutning och säkerhet](#anslutning-och-säkerhet)
- [Bluetooth-protokollet](#bluetooth-protokollet)
- [Säkerhetskopior](#säkerhetskopior)
- [Uppdateringar och releaser](#uppdateringar-och-releaser)
- [Konfiguration](#konfiguration)

## Arkitektur

```mermaid
flowchart TB
    subgraph PI["Bilenhet (Raspberry Pi)"]
        GPSD["gpsd<br/>/dev/gps0"] --> LOG["korjournal-logger<br/>resedetektering"]
        LOG --> DB[("SQLite (WAL)<br/>rådata + kompletteringar")]
        DB --> API["korjournal-api<br/>FastAPI, HTTPS :443"]
        DB --> BLE["korjournal-ble<br/>GATT via BlueZ"]
        BLE -- "ASGI i processen" --> API
        API -. "begäran" .-> UPD["korjournal-update<br/>uppdaterar bilenheten"]
    end
    subgraph TEL["Telefon"]
        UI["App (Preact)<br/>IndexedDB + utkorg<br/>rapporter i telefonen"]
        NAT["PiPlugin (Java)<br/>pinning, mDNS, BLE"]
        BG["Bakgrundssynk<br/>CompanionDeviceManager"]
        UI <--> NAT
        BG --> NAT
    end
    NAT <-- "HTTPS (surfzon eller<br/>Bluetooth-internetdelning)" --> API
    NAT <-- "Bluetooth LE<br/>AES-256-GCM" --> BLE
```

| Del | Teknik |
|---|---|
| Bilenhet | Python 3.11, gpsd, SQLite, FastAPI/uvicorn, dbus-next (BlueZ), reportlab/openpyxl, systemd |
| App | Preact, Vite, Leaflet, IndexedDB (idb), jsPDF, egen XLSX-skrivare (fflate) |
| Android | Capacitor 8, egna plugin i Java: `PiPlugin`, `UpdaterPlugin`, `CarPresenceService`, `SyncService` |
| Bygge | GitHub Actions: pytest, JUnit, Gradle, release med APK, versionspaket för bilenheten och `version.json` |

## Server som huvudlager (valfritt)

Med en server (`role = "server"`, se [Server](server.md)) är den körjournalens huvudlager:

- `korjournal-uplink` på bilenheten laddar upp rådata (`gps_points`, `trips`, `boot_sessions`, `system_events`) i
  gzip-batchar till `POST /api/uplink/batch`, med markörer i `uplink_state` som sparas först när servern bekräftat.
  Servern sparar med bilenhetens id:n (`INSERT OR IGNORE`, öppna resor uppdateras tills de stängs) och gör
  platsmatchningen mot sina egna platser.
- Ändringar som appen gjort direkt mot bilenheten fångas av `ForwardRecorder` i `forward_queue` och skickas vidare
  med samma `op_id` (idempotent via `client_ops`). Sedan hämtas serverns manuella uppgifter
  (`GET /api/uplink/manual`) till bilenhetens kopia: servern vinner.
- Första gången mot en tom server följer bilenhetens manuella uppgifter och ändringslogg med, med samma id:n.
- Bilenheten autentiseras med en enhetsnyckel (`device_keys`, bara hash) från `korjournal-admin server-pair`.
- Appen synkar mot servern först (separata synkmarkörer per källa) och faller tillbaka på bilenheten. Med server är
  serverns ändringslogg den gällande.

## Tjänster på bilenheten

| Tjänst | Funktion |
|---|---|
| `korjournal-check` | Integritetskontroll vid start; återställer från säkerhetskopia vid korruption |
| `korjournal-logger` | Läser gpsd, detekterar resor och skriver till SQLite |
| `korjournal-api` | HTTPS-API och webbapp på port 443 |
| `korjournal-ble` | Bluetooth LE-tjänst för krypterad synk utan surfzon |
| `korjournal-backup.timer` | Säkerhetskopia 5 minuter efter start och därefter varannan körtimme |
| `korjournal-netwatch` | Ansluter till telefonens Bluetooth-internetdelning (PAN) och surfzonen, annars eget Wi-Fi (`Korjournal`, 10.42.0.1). Skriver `/run/korjournal/network.json` |
| `korjournal-gpswatch.timer` | Kontrollerar varje minut att gpsd läser från GPS:en |
| `korjournal-uplink` | Synk med servern (valfritt): rådata upp, manuella uppgifter ner, vidarebefordran av ändringar |
| `korjournal-gps-assist-save.timer` | Sparar mottagarens satellitdata (UBX-AID-EPH/ALM/HUI) var 20:e minut med fix |
| `korjournal-gps-assist-restore` | Vid inkoppling: skickar UBX-AID-INI (position + tid från RTC eller telefonen) och sparade satellitdata via gpsd:s kontrollsocket |
| `korjournal-gps-attach@` | Kopplar GPS:en till gpsd vid inkoppling (startas av udev) |
| `korjournal-update.path` | Startar `korjournal-update` när appen begär en uppdatering |
| `korjournal-power` | Valfri tändningssignal för kontrollerad avstängning |

Status och loggar:

```bash
cat /run/korjournal/status.json
```

```bash
journalctl -u korjournal-logger -f
```

## Resedetektering

Resedetekteringen är en ren tillståndsmaskin (`pi/korjournal/logger/trip_detector.py`) utan I/O, så den kan
testas fullt ut.

| Situation | Regel |
|---|---|
| **Start** | Hastighet över 7 km/h i 10 s, eller över 100 m från parkeringspositionen. Start = sista stillastående position |
| **Kort stopp** (motorn igång, under 5 min) | Samma resa |
| **Stopp över 5 min** med motorn igång | Resan avslutas vid tidpunkten då bilen stannade |
| **Tändning av** (strömmen bryts) | Vid nästa start: avbrott under 5 min och under 300 m bort ger samma resa (t.ex. tankning), annars avslutas resan vid sista position |
| **GPS-bortfall** (tunnel, garage) | Sträckan överbryggas om bortfallet är kort, om förflyttningen är rimlig för körning, eller om GPS:en tappades under körning utan att bilen stängdes av (t.ex. kö i tunnel), upp till 60 min. Sträckan räknas fågelvägen, markeras som "utan GPS-täckning" och ritas streckad på kartan |
| **Brus** | Dålig noggrannhet (HDOP över 6) och orimliga hopp kastas. GPS-drift när bilen står still ger ingen sträcka |

Trösklarna kan ändras under `[trip]` i `/etc/korjournal/config.toml`.

**Sammanslagna resor.** Användaren kan slå ihop en resa med nästa när stoppet var kort (högst 2 timmar). Resorna och
rådata ändras inte: tabellen `trip_merges` säger att resan visas som en del av huvudresan, och ändringen loggas
(`merged_into`/`merged_with`). Att dela upp igen sätter `removed_at`; inga rader tas bort. API: `POST
/api/trips/{id}/merge-next` och `/unmerge`.

## Data och spårbarhet

| Tabell | Innehåll | Kan ändras? |
|---|---|---|
| `gps_points` | Rådata: tid, position, hastighet, noggrannhet | Nej (triggers) |
| `trips` | Systemets registrerade resor | Nej, efter att resan avslutats |
| `trip_details` | Användarens kompletteringar: klassificering, syfte, kund, mätarställning, korrigeringar | Ja, med revision |
| `audit_log` | Varje manuell ändring: tid, fält, gammalt/nytt värde, orsak, enhet | Nej |
| `odometer_readings`, `vehicle`, `places` | Mätarställningar, fordon, sparade platser | Ja, loggas |
| `ble_clients` | En Bluetooth-nyckel per parkopplad app | Följer inte med i exporter |

En korrigerad körsträcka eller adress ersätter aldrig GPS-värdet. Båda finns kvar, och rapporten markerar
korrigeringar.

## Mätarställning

Mätarställningar anges manuellt: vid årets början och slut, per resa och som övriga avläsningar. Saknas
mätarställning för en resa beräknas den från senast kända värde plus körsträcka, och markeras med `*` i rapporten.
GPS-sträckan används aldrig som officiell mätarställning.

## Synk och offline

- Telefonen har en **komplett kopia** i IndexedDB: alla år, ändringslogg, mätarställningar, fordon och platser.
- `GET /api/sync?since=…&audit_after=…` ger bara det som ändrats sedan förra synken, med två minuters överlapp.
- Ändringar läggs i en **utkorg** och visas direkt. Varje ändring har ett unikt `op_id` (idempotent) och en
  basrevision. Ändringar i olika fält slås ihop automatiskt. Om samma fält ändrats på två ställen visas en
  konflikt där användaren väljer version.
- PDF och Excel skapas i telefonen från den lokala kopian, inklusive ändringar som inte hunnit synkas.
- Bakgrundssynken (Android 12+) lägger hämtade data i en inkorg som appen tar emot när den öppnas.

## Anslutning och säkerhet

- **Surfzon**: bilenheten annonserar `_korjournal._tcp` via mDNS och appen hittar den med `NsdManager`. TLS med
  bilenhetens egen CA. Vid **parkoppling** hämtar appen CA-certifikatet, användaren bekräftar säkerhetskoden, och
  därefter godtas bara kedjor som slutar i just den CA:n (pinning).
- **Bluetooth**: krypterat med AES-256-GCM. Nyckeln skapas av bilenheten och hämtas en gång över den pinnade
  HTTPS-förbindelsen. Ingen Bluetooth-parkoppling i Android behövs.
- **Inloggning**: lösenord (PBKDF2) ger en token. Samma token används via Bluetooth.
- **Bluetooth-internetdelning (PAN)**: telefonen kopplas ihop med bilenheten med klassisk Bluetooth under ett
  fönster på två minuter som appen öppnar. Fönstret öppnas med `POST /api/system/bt-pan/pair`, och BlueZ-agenten i
  `korjournal-ble` godkänner bara under fönstret. NetworkManager ansluter som PANU (`korjournal-btpan-<mac>`) med
  ruttmetrik 50, alltså före Wi-Fi. Appen lär sig bilenhetens adress i nätet (`bnep0`) från `/api/status` och
  använder samma pinnade HTTPS.
- **Transportval**: appen provar först de kända adresserna (surfzonen och Bluetooth-nätet, senast fungerande
  först) med kort timeout och annars Bluetooth LE. Bakgrundssynken gör likadant.

## Bluetooth-protokollet

"HTTP över BLE": varje anrop är ett JSON-meddelande som körs mot samma API i bilenhetens process (ASGI), så samma
regler och ändringslogg gäller.

```
meddelande = JSON  →  zlib  →  AES-256-GCM  →  kuvert  →  ramar
kuvert     = ver(1) | idLen(1) | klient-id | nonce(12) | chiffertext + tagg(16)    (huvudet är AAD)
ram        = msgId(u16) | seq(u16) | flaggor(u8, bit 0 = sista) | data             (efter MTU, upp till 512)
```

| GATT | UUID | Egenskap |
|---|---|---|
| Tjänst | `6f1d0001-5c2a-4b7e-9e3a-6b6f726a6f75` | |
| REQ | `6f1d0002-…` | write without response (app → bil) |
| RESP | `6f1d0003-…` | notify (bil → app) |
| INFO | `6f1d0004-…` | read (namn, version) |

Implementationer: `pi/korjournal/ble/codec.py` och `app/android/.../BleCodec.java`. Gemensamma testvektorer
(`pi/tests/ble_vectors.json`) testas av både pytest och JUnit.

## Säkerhetskopior

- `/var/lib/korjournal/backups/`: de 14 senaste plus en per månad i 24 månader. Valfri extra kopia till USB
  (`secondary_backup_dir`).
- Fullständig export, via appen eller `/api/backup/export`: databaskopia, alla tabeller som JSON och
  SHA-256-kontrollsummor.

```bash
sudo -u korjournal korjournal-backup backup
```

## Uppdateringar och releaser

Vid varje ändring i `app/`, `pi/` eller `deploy/` kör [`release.yml`](../.github/workflows/release.yml) tester och
bygger, och publicerar sedan till releasen `android-latest`:

| Fil | Innehåll |
|---|---|
| `korjournal.apk` | Signerad Android-app (`versionCode` = 1000 + körningsnummer) |
| `korjournal-pi.tar.gz` | Versionspaket för bilenheten: wheel, byggd webbapp, `deploy/`, `VERSION` |
| `version.json` | Version och SHA-256 för båda (laddas upp sist) |

- **Appen** (`UpdaterPlugin`) läser `version.json`, laddar ner APK:n, kontrollerar SHA-256 och startar Androids
  installation.
- **Bilenheten**: API:t skriver en begäran, `korjournal-update.path` startar `korjournal-update` (root), som
  laddar ner, kontrollerar och kör `deploy/install.sh --update`. Föregående version sparas i `/opt/korjournal.prev`
  och återställs vid fel. Status finns i `/var/lib/korjournal/update/status.json`.

```bash
sudo korjournal-update --check
```

## Konfiguration

`/etc/korjournal/config.toml`, se [`deploy/config.example.toml`](../deploy/config.example.toml). Certifikatet för
`korjournal.local` gäller i 825 dagar. Förnya det med `deploy/scripts/gen-certs.sh` från repot eller ett uppackat
versionspaket. CA:n behålls, så appen behöver inte parkopplas om. Starta sedan om `korjournal-api`.
