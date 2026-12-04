# Körjournal

**Automatisk körjournal för företagsbilen – på din egen server.**
Telefonen känner av en liten beacon i bilen och loggar varje resa med sin GPS. I appen klassificerar du resorna som
tjänst eller privat med ett tryck och tar fram en körjournal enligt Skatteverkets krav.

[**Ladda ner appen**](https://github.com/Lajnus15/bil/releases/latest) ·
[Kom igång](docs/telefon.md) ·
[Server](docs/server.md) ·
[Användning](docs/anvandning.md) ·
[Felsökning](docs/felsokning.md)

<p align="center">
  <img src="docs/images/oversikt.png" width="240" alt="Översikt med månadens körning och resor att klassificera">
  &nbsp;
  <img src="docs/images/resor.png" width="240" alt="Reselista med snabbklassificering">
  &nbsp;
  <img src="docs/images/resa.png" width="240" alt="En resa med rutt, statistik och klassificering">
</p>

## Funktioner

- **Helt automatisk registrering.** En batteridriven beacon (t.ex. Minew MBM02) ligger i bilen. När telefonen är
  nära den och bilen börjar rulla loggar appen körningen med telefonens GPS, även när appen är stängd. Korta stopp,
  GPS-bortfall i tunnlar och promenader från bilen hanteras.
- **Klassificera med ett tryck.** Tryck *Tjänst* eller *Privat*, eller svep resekortet åt höger eller vänster.
  Sparade platser fyller i kund, adress och syfte automatiskt.
- **Körjournal för Skatteverket.** PDF och Excel per månad eller år, med mätarställningar, adresser, ärenden,
  sammanställning och ändringslogg.
- **Trängselskatt räknas automatiskt.** Passager av betalstationerna i Stockholm och Göteborg hittas i rutten och
  prissätts efter klockslag, säsong, skattefria dagar, flerpassageregeln och dagsmax – per resa och i rapporterna.
- **Fungerar utan nät.** Telefonen har en komplett kopia av körjournalen och buffrar körningar utan täckning.
- **Webbgränssnitt** på servern för datorn.
- **Uppdatering med en knapp**, både för appen och för servern.
- **Inga konton eller moln.** All data lagras på din server (t.ex. Proxmox) och i din telefon.

## Så fungerar det

```mermaid
flowchart LR
    B["Beacon i bilen"] -. "Bluetooth: nära bilen" .-> APP
    APP["Telefonen<br/>GPS under körning<br/>klassificera, rapporter"] -- "GPS-punkter, ändringar" --> S[("Din server<br/>räknar ut resorna")]
    S -- "resor" --> APP
    WEB["Webbläsare"] --> S
```

## Kom igång

1. **Installera servern** i en Debian 12-LXC på Proxmox, se [server.md](docs/server.md):
   ```bash
   curl -fsSL https://raw.githubusercontent.com/Lajnus15/bil/main/deploy/server/install-lxc.sh | bash -s -- --lan
   ```
2. **Gör servern nåbar med HTTPS**, t.ex. med Cloudflare Tunnel.
3. **Installera appen** från [Releases](https://github.com/Lajnus15/bil/releases/latest), logga in och koppla
   beaconen. Se [kom igång](docs/telefon.md).

## Dokumentation

| | |
|---|---|
| [Kom igång](docs/telefon.md) | Appen, beaconen och behörigheter – steg för steg |
| [Server](docs/server.md) | Installation på Proxmox eller Docker, HTTPS, uppdatering, import |
| [Användning](docs/anvandning.md) | Klassificera resor, mätarställning, rapporter, uppdateringar |
| [Felsökning](docs/felsokning.md) | Loggning, anslutning, versioner och uppdateringar |
| [Teknik](docs/teknik.md) | Arkitektur, resedetektering, datamodell, synk, säkerhet |
| [Utveckling](docs/utveckling.md) | Bygga, testa och släppa nya versioner |

## Integritet och säkerhet

- Resorna lagras bara på din server och i din telefon. Det finns inga konton hos någon annan.
- All trafik går över HTTPS och kräver inloggning med lösenord.
- Ursprungliga GPS-data kan aldrig ändras. Varje manuell ändring loggas med tid, gammalt och nytt värde och
  orsak, så att körjournalen kan granskas.

## Projektstruktur

| Katalog | Innehåll |
|---|---|
| [`server/`](server) | Servern (Python): mottagning av telefonens GPS-punkter, resedetektering, API, rapporter |
| [`app/`](app) | Appen (Preact + Vite), som webbgränssnitt och Android-app (Capacitor, [`app/android/`](app/android)) |
| [`deploy/server/`](deploy/server) | Installation på Proxmox (`install-lxc.sh`), systemd-tjänster och Docker |
| [`docs/`](docs) | Dokumentation |
| [`.github/workflows/release.yml`](.github/workflows/release.yml) | Testar, bygger och publicerar appen och servern vid varje ändring |
