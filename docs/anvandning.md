# Användning

I vardagen behöver du inte göra något när du kör. Bilenheten registrerar varje resa automatiskt. Det enda du gör
är att **klassificera resorna**, komplettera tjänsteresor och ibland ange **mätarställning**.

- [Översikt](#översikt)
- [Klassificera resor](#klassificera-resor)
- [Sparade platser](#sparade-platser)
- [Mätarställning](#mätarställning)
- [Rapporter](#rapporter)
- [Utan anslutning till bilen](#utan-anslutning-till-bilen)
- [Uppdateringar](#uppdateringar)
- [Säkerhetskopia](#säkerhetskopia)

## Översikt

<img src="images/oversikt.png" width="260" align="right" alt="Översikt">

Översikten visar månadens körning med fördelningen tjänst och privat, resor som behöver klassificeras, ett
diagram över året och bilenhetens status: loggning, GPS och backup.

Uppe till höger syns anslutningen:

| | |
|---|---|
| **Ansluten** | Kontakt med bilenheten via surfzonen |
| **Bluetooth** | Kontakt via Bluetooth |
| **Offline** | Ingen kontakt. Appen visar data från senaste synken |
| **3 väntar** | Ändringar som skickas nästa gång appen har kontakt med bilen |

Appen finns i ljust och mörkt läge och följer telefonens inställning.

<br clear="right">

## Klassificera resor

<img src="images/resor.png" width="260" align="right" alt="Resor">

Nya resor är **Ej klassificerade**. Under *Resor → Att göra*, eller direkt på översikten, gör du så här:

- **Privatresa:** tryck **Privat**, eller svep kortet åt **vänster**. Klart.
- **Tjänsteresa:** tryck **Tjänst**, eller svep åt **höger**. Resan öppnas så att du kan fylla i
  **syfte/ärende** (krävs av Skatteverket), **kund/företag**, **besöksadress** och eventuell **kontaktperson**.

Råkade du välja fel? Tryck **Ångra** i rutan som visas längst ner.

Resans sida visar rutten på karta, tid, sträcka och hastighet. Under *Mätarställning och korrigeringar* kan du
ange mätarställning för resan, rätta adresser, korrigera körsträckan och byta förare.

> [!NOTE]
> Alla ändringar loggas och syns under *Ändringshistorik*. Den ursprungliga GPS-registreringen ändras aldrig. En
> korrigerad sträcka visas bredvid GPS-sträckan och markeras i rapporten.

<br clear="right">

## Sparade platser

Under **Mer → Sparade platser** lägger du in hem, kontor och kunder, med radie och gärna standardkund och
standardsyfte. Resor som börjar eller slutar där får adressen automatiskt, även utan internet. När du väljer
*Tjänst* fylls kund, syfte och adress i åt dig.

Snabbast är att öppna en resa och trycka **Spara slutpunkten som plats**.

## Mätarställning

Fliken **Mätare**:

- Ange mätarställningen **1 januari** och **31 december** varje år.
- Lägg gärna in avläsningar under året, till exempel vid service.
- Sidan jämför körsträckan enligt mätaren med den registrerade sträckan.

GPS-sträckan används aldrig som officiell mätarställning. Saknas mätarställning för en resa räknar appen fram den
från senast kända värde och körd sträcka. Sådana värden markeras med `*` i rapporten.

## Rapporter

<img src="images/rapporter.png" width="260" align="right" alt="Rapporter">

Fliken **Rapporter**:

1. Välj månad, eller tryck **År** för hela året.
2. Tryck **PDF** (för utskrift och arkiv) eller **Excel** (för bokföring).
3. Spara filen eller dela den direkt via mejl eller Drive.

Rapporten innehåller allt Skatteverket rekommenderar: registreringsnummer, mätarställning vid årets början och
slut, varje resa med datum, mätarställning, sträcka, adresser, ärende, kund och förare, en sammanställning per
månad och en ändringslogg. Den skapas i telefonen och fungerar alltså även utan anslutning till bilen.

> [!TIP]
> Kontrollera att alla resor är klassificerade innan du tar fram årsrapporten. Rapportsidan varnar annars.

<br clear="right">

## Utan anslutning till bilen

Telefonen har en komplett kopia av körjournalen, alla år. Utan kontakt med bilen kan du ändå:

- titta på resor, sammanställningar och ändringshistorik,
- klassificera och komplettera resor och ange mätarställning,
- skapa PDF- och Excel-rapporter.

Ändringarna skickas automatiskt nästa gång appen har kontakt med bilen, via Bluetooth eller surfzonen.
Översikten visar när datan senast synkades. Nya resor kräver förstås kontakt med bilen, och kartbakgrunden
hämtas via mobildata.

## Uppdateringar

**Mer → Uppdateringar** visar om det finns nya versioner:

- **Uppdatera appen** laddar ner och installerar den nya appen. Första gången frågar Android om Körjournal får
  installera appar: välj **Tillåt**.
- **Uppdatera bilenheten** gör att bilenheten hämtar den nya versionen via telefonens surfzon, installerar och
  startar om. Låt bilen vara igång någon minut. Misslyckas det återställs den gamla versionen automatiskt.

En banderoll på översikten visar när en ny version finns. Saknar bilenheten internet, till exempel när telefonen
är ansluten till Pi:ns egen Wi-Fi, visas **Skicka uppdateringen från telefonen**.

## Säkerhetskopia

Bilenheten tar säkerhetskopior automatiskt. Under **Mer → Bilenhet → Fullständig säkerhetskopia** laddar du ner
en komplett kopia, med databas, alla data som JSON och kontrollsummor.

> [!IMPORTANT]
> Spara en säkerhetskopia **utanför bilen** regelbundet, till exempel en gång i månaden och alltid vid
> årsskiftet. Körjournalen ska kunna visas upp i efterhand.
