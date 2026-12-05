# Teknik

För dig som vill förstå hur systemet fungerar eller bygga vidare på det.

- [Arkitektur](#arkitektur)
- [Telefonen som loggare](#telefonen-som-loggare)
- [Resedetektering](#resedetektering)
- [Data och spårbarhet](#data-och-spårbarhet)
- [Mätarställning](#mätarställning)
- [Synk och offline](#synk-och-offline)
- [Säkerhet](#säkerhet)
- [Säkerhetskopior](#säkerhetskopior)
- [Uppdateringar och releaser](#uppdateringar-och-releaser)

## Arkitektur

```mermaid
flowchart TB
    B["Beacon i bilen"] -. "BLE (CompanionDeviceManager)" .-> DS
    subgraph TEL["Telefon (Android)"]
        DS["DriveService<br/>GPS, buffert i SQLite"]
        UI["App (Preact)<br/>IndexedDB + utkorg<br/>rapporter i telefonen"]
    end
    subgraph SRV["Server (Proxmox-LXC eller Docker)"]
        API["korjournal-api<br/>FastAPI :8080"]
        ING["phone_ingest<br/>resedetektering"]
        DB[("SQLite (WAL)<br/>rådata + kompletteringar")]
        API --> ING --> DB
        API --> DB
    end
    DS -- "POST /api/phone/points (HTTPS, gzip)" --> API
    UI -- "/api/sync, ändringar" --> API
    WEB["Webbläsare"] --> API
```

| Katalog | Innehåll |
|---|---|
| `server/korjournal/trips/` | Resedetekteringen (`detector.py`) och lagringen av resor (`store.py`) |
| `server/korjournal/phone_ingest.py` | Tar emot telefonens punkter, en detektor per telefon |
| `server/korjournal/api/` | API och webbserver (även webbgränssnittet) |
| `server/korjournal/journal.py` | Kompletteringar, ändringslogg, sammanslagning, mätarställning |
| `server/korjournal/reports/` | PDF och Excel på servern |
| `app/src/` | Appen och webbgränssnittet |
| `app/android/` | Android-delen: `DriveService`, `BeaconPlugin`, `NetPlugin`, `UpdaterPlugin` |

## Telefonen som loggare

- Beaconen kopplas med Androids **CompanionDeviceManager**. Android väcker `CarPresenceService` när beaconen syns
  eller försvinner, även när appen är stängd.
- `DriveLogic` (ren Java, enhetstestad) väljer läge: *av*, *nära bilen* (GPS var 5:e sekund), *resa* (GPS så ofta
  telefonen kan) och *vila* (rörelsesensorn väcker). Se tabellen i [telefon.md](telefon.md).
- Androids bevakning märker ibland inte (eller mycket sent) att beaconen försvunnit. Därför kontrollerar
  `DriveService` själv med en kort Bluetooth-skanning (8 s, filter på adressen): varje minut nära bilen, var 3:e
  minut i vila, och under körning var 20–30:e sekund när bilen stått still i 20 s (för att se när föraren går från bilen). Två missar i rad = beaconen är borta. Då
  startas Androids bevakning om, så att den säger till nästa gång beaconen dyker upp.
- **Körningen slutar** när bilen inte haft bilfart (över 7 km/h) på 5 minuter – även om telefonen bärs omkring i
  gångfart eller inte får några GPS-punkter inomhus. Telefonen skickar då `drive_end` med sessionen, och servern
  avslutar resan direkt i stället för att vänta på att sessionen tar slut. Signalen skickas först när stoppet är
  5 minuter, så att korta stopp fortfarande blir en resa.
- En **session** är en period då beaconen syns. Det finns bara en åt gången: en session som blev kvar öppen
  (appen startades om mitt i) avslutas när nästa börjar, både i telefonen och på servern. Telefonen avslutar
  också kvarglömda sessioner när appen öppnas och vid uppladdning, om loggningen inte körs. Servern stänger en
  öppen resa när telefonen hört av sig mer än 65 minuter efter resans sista punkt utan något nytt.
- Punkterna får löpnummer per session, sparas i en SQLite-buffert och
  laddas upp i omgångar (`UploadJob` försöker igen när nätet kommer tillbaka).
- Servern tar emot punkterna **idempotent**: redan mottagna löpnummer hoppas över, så omsändningar dubblerar inget.
  Högst en punkt per 0,2 s sparas. En bakgrundstråd stänger resor när telefonen varit tyst en stund.
- **Notis efter resan:** när bilen stannat eller beaconen försvunnit schemalägger telefonen `TripCheckJob`, som
  frågar `GET /api/phone/trips?device_id=…&after_id=…` (försöker igen var 5:e minut så länge resan är öppen).
  Knapparna i notisen hanteras av `TripActionReceiver`, som skickar `PATCH /api/trips/{id}` med eget `op_id` och
  resans revision.
- **Kontroll av loggningen:** `HealthCheck` samlar problem (behörigheter, Bluetooth, platstjänster, koppling till
  beaconen, uppladdning, auto-återkallning av behörigheter). De visas i appen via `Beacon.status()` och av
  `HealthJob` (två gånger per dygn) som notis.
- **Påminnelser:** `HealthJob` hämtar också `GET /api/reminders` (oklassade resor i avslutade månader, saknad
  mätarställning vid årsskiftet) och visar notiser via `Reminders`, högst var tredje dag för samma påminnelse.
- **Beaconens batteri:** `BeaconScanner` lyssnar upp till 20 s på beaconens sändningar (filter på adressen) när den
  dyker upp, högst var 6:e timme. `BeaconBattery` tolkar Minews ramar (tjänstedata 0xFFE1, `A1 <typ> <batteri %>`)
  och Eddystone-TLM (0xFEAA, spänning i mV).

## Förslag på klassificering

`server/korjournal/suggest.py` jämför en oklassad resa med klassade resor de senaste två åren. En resa är liknande
om start och slut är samma sparade plats eller ligger inom 250 m, åt samma håll (vikt 1) eller omvänt (0,7).
Vikten halveras var 90:e dag och halveras igen om veckodagstypen (vardag/helg) skiljer. Förslaget kräver minst två
liknande resor och 75 % av vikten. Syfte, kund och besöksadress tas från den vanligaste kombinationen bland
tjänsteresorna åt samma håll. Förslagen ingår i `/api/trips` och, kompletta, i `/api/sync` (`suggestions`).

## Trängselskatt

`server/korjournal/tolls.py` söker igenom varje avslutad resa (serverns bakgrundstråd, en gång i minuten) efter
passager av betalstationer i Stockholm och Göteborg. Stationerna (`tolls_data.json`) kommer från OpenStreetMap
(`highway=toll_gantry`) med vägens riktning vid stationen. En passage räknas när ett GPS-segment går inom 30 m från
stationen (60 m över ett GPS-bortfall, t.ex. i tunnel) i ungefär vägens riktning (högst 50° avvikelse), så att en
gata som korsar under en motorväg med betalstation inte räknas. Träffar i samma stad inom två minuter är en passage.

Beloppen följer Transportstyrelsens taxor (i datafilen):

* **Stockholm**: 11–45 kr beroende på klockslag, lägre i lågsäsong (1 dec–28 feb och midsommarafton–14 aug) och
  på Essingeleden. Högst 135 kr per dag (105 kr i lågsäsong). Ingen skatt i juli utom de fem första vardagarna.
* **Göteborg**: 9–22 kr. Flera passager inom 60 minuter beskattas en gång, med det högsta beloppet. Högst 60 kr per
  dag. Ingen skatt i juli. Backaundantaget: stationerna vid Backa beskattas bara vid genomfart.
* Båda: ingen skatt på helger, helgdagar och vissa dagar före helgdag (beräknas för varje år, se testerna).

Dagsmax fördelas på passagerna i tidsordning, även över flera resor samma dag; tabellen `toll_passages` har både
taxan (`amount`) och det som tas ut (`charged`). Resorna får `toll_sek` (i listor, synk och rapporter) och detaljvyn
`tolls` (passagerna). Ny stationsdata eller nya taxor får en ny `version` i datafilen; då söks alla resor igenom igen.
Stationerna uppdateras med `python -m korjournal.tolls` (hämtar från Overpass). Egna taxor/stationer kan anges med `tolls_file` i konfigurationen. Beräkningen är en uppskattning – Transportstyrelsens
beslut gäller.

## Resedetektering

Resedetekteringen är en ren tillståndsmaskin (`server/korjournal/trips/detector.py`) utan I/O, så den kan testas
fullt ut.

| Situation | Regel |
|---|---|
| **Start** | Hastighet över 7 km/h i 10 s, eller över 100 m från parkeringspositionen efter ett GPS-bortfall. Start = sista stillastående position. Att gå därifrån med telefonen startar ingen resa |
| **Kort stopp** (under 5 min) | Samma resa |
| **Stopp över 5 min** | Resan avslutas vid tidpunkten då bilen stannade |
| **Promenad från bilen** | Telefonen loggar tills den märker att beaconen är borta, och följer under tiden med föraren. När bilen stått still i 20 s skannar telefonen efter beaconen var 20–30:e sekund; två missar i rad = föraren har gått, och telefonen skickar tiden för den första missen (`left_car`). Servern avslutar då resan vid det sista stoppet före den tiden, där föraren klev ur. Promenaden räknas inte i sträckan och ritas inte i rutten. Utan `left_car` kortas inget av, så en kö i gångfart (beaconen hörs hela tiden) räknas alltid som körning. Den bortklippta promenaden sparas i `trips.walk_m` och visas i resans detaljer |
| **Ny session** (beaconen var borta en stund) | Kort uppehåll och kort förflyttning ger samma resa (t.ex. tankning), annars avslutas resan vid sista position |
| **GPS-bortfall** (tunnel, garage) | Sträckan överbryggas om förflyttningen är rimlig för körning, upp till 60 min. Den räknas fågelvägen, markeras som "utan GPS-täckning" och ritas streckad på kartan |
| **Brus** | Dålig noggrannhet och orimliga hopp kastas. GPS-drift när bilen står still ger ingen sträcka |

Trösklarna kan ändras under `[trip]` i `/etc/korjournal/config.toml`. Rutten förenklas med `route_simplify_m`
(3 m); sträckan räknas alltid från alla punkter.

**Sammanslagna resor.** Användaren kan slå ihop en resa med nästa när stoppet var kort (högst 2 timmar). Resorna och
rådata ändras inte: tabellen `trip_merges` säger att resan visas som en del av huvudresan, och ändringen loggas.

## Data och spårbarhet

| Tabell | Innehåll | Kan ändras? |
|---|---|---|
| `gps_points` | Rådata: tid, position, hastighet, noggrannhet | Nej (triggers) |
| `trips` | Systemets registrerade resor | Nej, efter att resan avslutats (bara rutten kan räknas om) |
| `trip_details` | Användarens kompletteringar: klassificering, syfte, kund, mätarställning, korrigeringar | Ja, med revision |
| `audit_log` | Varje manuell ändring: tid, fält, gammalt/nytt värde, orsak, enhet | Nej |
| `odometer_readings`, `vehicle`, `places` | Mätarställningar, fordon, sparade platser | Ja, loggas |
| `phone_devices`, `phone_sessions` | Telefoner som loggar och deras sessioner | Internt |

Resor från telefonen får id från 1 000 000 000. Lägre id:n kommer från den tidigare bilenheten och finns kvar
oförändrade. En korrigerad körsträcka eller adress ersätter aldrig GPS-värdet; båda finns kvar och rapporten
markerar korrigeringar.

## Mätarställning

Mätarställningar anges manuellt: vid årets början och slut, per resa och som övriga avläsningar. Saknas
mätarställning för en resa beräknas den från senast kända värde plus körsträcka, och markeras med `*` i rapporten.

## Synk och offline

- Telefonen har en **komplett kopia** i IndexedDB: alla år, ändringslogg, mätarställningar, fordon och platser.
- `GET /api/sync?since=…&audit_after=…` ger bara det som ändrats sedan förra synken.
- Ändringar läggs i en **utkorg** och visas direkt. Varje ändring har ett unikt `op_id` (idempotent) och en
  basrevision. Ändringar i olika fält slås ihop automatiskt; ändras samma fält på två ställen visas en konflikt.
- PDF och Excel skapas i telefonen från den lokala kopian, inklusive ändringar som inte hunnit synkas.

## Säkerhet

- All trafik går över HTTPS (t.ex. Cloudflare Tunnel) med telefonens vanliga certifikatkontroll.
- Inloggning med lösenord (PBKDF2-hash i konfigurationen) ger en token per enhet. Inloggningen spärras efter 10
  felförsök per besökare eller 50 totalt under en kvart.
- `korjournal-admin revoke-tokens` loggar ut alla enheter.

## Säkerhetskopior

- `/var/lib/korjournal/backups/`: varje natt; de senaste plus en per månad. Valfri extra kopia
  (`secondary_backup_dir`).
- Fullständig export, via appen eller `/api/backup/export`: databaskopia, alla tabeller som JSON och
  SHA-256-kontrollsummor. En sådan kopia kan importeras till en tom server.

## Uppdateringar och releaser

Vid varje ändring i `app/`, `server/` eller `deploy/` kör [`release.yml`](../.github/workflows/release.yml) tester och
bygger, och publicerar sedan till releasen `android-latest`:

| Fil | Innehåll |
|---|---|
| `korjournal.apk` | Signerad Android-app (`versionCode` = 1000 + körningsnummer) |
| `korjournal-server.tar.gz` | Serverns versionspaket: wheel, byggd webbapp, `deploy/server/`, `VERSION` |
| `version.json` | Version och SHA-256 för båda (laddas upp sist) |

- **Appen** (`UpdaterPlugin`) läser `version.json`, laddar ner APK:n, kontrollerar SHA-256 och startar Androids
  installation.
- **Servern**: API:t skriver en begäran, `korjournal-server-update.path` startar `korjournal-server-update.sh`
  (root), som kör `install-lxc.sh --update`. Status finns i `/var/lib/korjournal/update/status.json`.
