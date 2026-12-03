# Körjournal

**Automatisk körjournal för företagsbilen – utan molntjänst.**
En Raspberry Pi i bilen registrerar varje resa med GPS. I mobilappen klassificerar du resorna som tjänst eller
privat med ett tryck och tar fram en körjournal enligt Skatteverkets krav.

[**Ladda ner appen**](https://github.com/Lajnus15/bil/releases/latest) ·
[Installation](docs/installation.md) ·
[Användning](docs/anvandning.md) ·
[Telefonen som loggare](docs/telefon.md) ·
[Felsökning](docs/felsokning.md)

<p align="center">
  <img src="docs/images/oversikt.png" width="240" alt="Översikt med månadens körning och resor att klassificera">
  &nbsp;
  <img src="docs/images/resor.png" width="240" alt="Reselista med snabbklassificering">
  &nbsp;
  <img src="docs/images/resa.png" width="240" alt="En resa med rutt, statistik och klassificering">
</p>

## Funktioner

- **Helt automatisk registrering.** Bilenheten startar med tändningen, loggar GPS-positionen och känner av när en
  resa börjar och slutar. Korta stopp, GPS-bortfall i tunnlar och strömavbrott hanteras.
- **Klassificera med ett tryck.** Tryck *Tjänst* eller *Privat*, eller svep resekortet åt höger eller vänster.
  Sparade platser fyller i kund, adress och syfte automatiskt.
- **Körjournal för Skatteverket.** PDF och Excel per månad eller år, med mätarställningar, adresser, ärenden,
  sammanställning och ändringslogg.
- **Fungerar utan anslutning.** Telefonen har en komplett kopia av körjournalen. Allt går att titta på, ändra och
  skapa rapporter av även när du inte är i bilen.
- **Synk via Bluetooth.** Nya resor hämtas automatiskt när du sätter dig i bilen, även när appen är stängd, och du
  får en notis om resor att klassificera.
- **Uppdatering med en knapp**, både för appen och för bilenheten.
- **Inga konton eller moln.** All data lagras i bilen och i din telefon.
- **Eller helt utan bilenhet:** lägg en Bluetooth-beacon (t.ex. Minew MBM02) i bilen, så loggar telefonen
  körningen med sin egen GPS och skickar den till din server. Se [telefonen som loggare](docs/telefon.md).

## Så fungerar det

```mermaid
flowchart LR
    subgraph Bilen
        T["Tändning 12 V"] --> PI
        GPS["USB-GPS"] --> PI
        PI["Bilenhet (Raspberry Pi)<br/>registrerar resor<br/>lagrar allt lokalt"]
    end
    subgraph Telefonen
        APP["Körjournal-appen<br/>klassificera, rapporter<br/>fungerar offline"]
    end
    PI <-- "Bluetooth (automatiskt)" --> APP
    PI <-- "Surfzon (Wi-Fi)" --> APP
    APP -. "mobildata: karta, adresser,<br/>uppdateringar" .-> NET(("Internet"))
```

Bilenheten får ström när tändningen slås på och startar själv. Du behöver inte göra något när du kör.
Appen synkar via Bluetooth eller telefonens surfzon. Allt du ändrar sparas först i telefonen och skickas till
bilen nästa gång de har kontakt.

## Kom igång

1. **Bygg bilenheten** – Raspberry Pi 4/5, USB-GPS och 12→5 V-omvandlare. Se [hårdvara](docs/hardware.md).
2. **Installera programvaran** på Pi:n med ett kommando, medan den har internet:
   ```bash
   curl -fsSL https://raw.githubusercontent.com/Lajnus15/bil/main/deploy/bootstrap.sh | sudo bash -s -- --ssid "Telefonens surfzon" --psk "lösenord"
   ```
3. **Installera appen** från [Releases](https://github.com/Lajnus15/bil/releases/latest), parkoppla den med
   bilenheten och aktivera Bluetooth-synk.

Steg för steg med bilder: **[Installation](docs/installation.md)**.

## Dokumentation

| | |
|---|---|
| [Installation](docs/installation.md) | Bilenhet, app, parkoppling och Bluetooth – steg för steg |
| [Användning](docs/anvandning.md) | Klassificera resor, mätarställning, rapporter, uppdateringar |
| [Hårdvara](docs/hardware.md) | Inköpslista, strömförsörjning, GPS och valfri tändningssignal |
| [Server](docs/server.md) | Valfritt: egen server (t.ex. Proxmox) som huvudlager – nå körjournalen var som helst, webbgränssnitt |
| [Felsökning](docs/felsokning.md) | GPS, anslutning, Bluetooth, versioner och uppdateringar |
| [Teknik](docs/teknik.md) | Arkitektur, resedetektering, datamodell, synk, säkerhet |
| [Utveckling](docs/utveckling.md) | Bygga, testa och släppa nya versioner |

## Integritet och säkerhet

- Resorna lagras bara i bilenheten och i din telefon. Det finns inga konton och ingen server på internet.
- Trafiken mellan appen och bilen är krypterad. Via surfzonen används HTTPS och appen litar bara på den bilenhet
  den parkopplats med. Via Bluetooth används AES-256 med en nyckel per telefon.
- Ursprungliga GPS-data kan aldrig ändras. Varje manuell ändring loggas med tid, gammalt och nytt värde och
  orsak, så att körjournalen kan granskas.

## Projektstruktur

| Katalog | Innehåll |
|---|---|
| [`pi/`](pi) | Bilenhetens programvara (Python): GPS-loggning, resedetektering, API, rapporter, Bluetooth, uppdatering |
| [`app/`](app) | Appen (Preact + Vite), som webbapp och Android-app (Capacitor, [`app/android/`](app/android)) |
| [`deploy/`](deploy) | Installation (`bootstrap.sh`, `install.sh`), systemd-tjänster, udev, certifikat, nätverk |
| [`docs/`](docs) | Dokumentation |
| [`.github/workflows/release.yml`](.github/workflows/release.yml) | Testar, bygger och publicerar app och bilenhet vid varje ändring |
