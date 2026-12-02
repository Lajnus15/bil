# Användning

I vardagen behöver du inte göra något när du kör. Bilenheten registrerar varje resa automatiskt. Det enda du gör
är att **klassificera resorna**, komplettera tjänsteresor och ibland ange **mätarställning**.

- [Översikt](#översikt)
- [Klassificera resor](#klassificera-resor)
- [Slå ihop resor](#slå-ihop-resor)
- [Karta över resor](#karta-över-resor)
- [Sparade platser](#sparade-platser)
- [Mätarställning](#mätarställning)
- [Rapporter](#rapporter)
- [Utan anslutning till bilen](#utan-anslutning-till-bilen)
- [Internet via Bluetooth](#internet-via-bluetooth)
- [Server](#server)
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

## Slå ihop resor

Bilenheten delar en resa när bilen stått still i mer än 5 minuter. Var det bara ett snabbt stopp, till exempel
tankning, kan du slå ihop resorna:

1. Öppna den första resan. Startade nästa resa inom 2 timmar visas kortet **Snabbt stopp?**.
2. Tryck **Slå ihop med nästa resa**. Upprepa för fler stopp.

Den sammanslagna resan visar total sträcka och körtid, och stoppen listas och syns på kartan. Klassning och syfte
gäller hela resan. **Dela upp igen** återställer resorna med sina egna uppgifter. Båda ändringarna syns i
ändringshistoriken. Det fungerar även utan kontakt med bilenheten, till exempel på kontoret: ändringen syns direkt i
telefonen och skickas till bilenheten vid nästa synk.

**Tunnlar och GPS-tapp.** Tappar GPS:en kontakten under körning, till exempel i en tunnel eller ett garage, fortsätter
resan. Sträckan utan GPS räknas fågelvägen och ritas streckad på kartan.

## Karta över resor

Överst på **Resor** väljer du **Lista** eller **Karta**. Välj period med **Idag**, **7 dagar**, **Månad**, **År**
eller **Eget** (två datum). Filtret *Alla / Att göra / Tjänst / Privat* gäller båda vyerna.

Kartan visar alla resor i perioden i sina färger: blått för tjänst, grönt för privat och orange för oklassificerat.
Tryck på en linje för att se resan och öppna den. Sparade platser visas som små prickar. Rutterna sparas i
telefonen, så kartan fungerar utan kontakt med bilenheten. Kartbilderna kräver mobildata första gången. Utan nät
visar resekorten en tecknad rutt i stället för kartbilden.

## Sparade platser

<img src="images/platser.png" width="260" align="right" alt="Platser">

Hem, kontor och kunder sparas som platser. Resor som börjar eller slutar inom en plats radie får platsens adress
automatiskt, även utan internet. Väljer du *Tjänst* för en resa dit fylls kund, syfte och kontaktperson i åt dig.

Öppna **Mer → Sparade platser**:

- **Sök** på namn, adress eller kund och **filtrera** på Kunder, Kontor, Hem eller Övrigt.
- Varje plats visar **hur många resor** som gått dit och när du senast var där.
- **Föreslagna platser** är ställen du kör till ofta men inte har sparat. Tryck **Spara** så fylls läget i.
- **Ny plats** öppnar en karta. Placera nålen genom att **söka en adress**, använda **Min position**, välja
  **Från en resa** eller trycka på kartan. Dra nålen för att finjustera och ställ in **radien** (50–500 m).
- När du sparar kan **tidigare resor** inom radien få platsens adress. Resorna och rådata ändras inte, bara
  adressen som visas.
- Tryck på en plats för att ändra den, se resorna dit eller ta bort den.

Du kan också öppna en resa och trycka **Spara slutpunkten som plats**.

<br clear="right">

## Mätarställning

Fliken **Mätare**:

- Ange mätarställningen **1 januari** och **31 december** varje år.
- Lägg gärna in avläsningar under året, till exempel vid service.
- Sidan jämför körsträckan enligt mätaren med den registrerade sträckan.
- Har du skrivit fel trycker du på **papperskorgen** bredvid avläsningen. Borttagningen går att ångra och
  sparas i ändringsloggen.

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

## GPS-frekvens

Under **Mer → Bilenheten → Uppdateringsfrekvens** väljer du hur många positioner per sekund GPS:en ger under
körning: **1 Hz**, **2 Hz** (standard) eller **5 Hz**. 2 Hz ger mjukare rutter och en mer exakt högsta hastighet;
sträckan och körjournalen blir i praktiken desamma. Bilenheten ställer in mottagaren varje gång den kopplas in
(t.ex. VK-162, som glömmer inställningen utan ström). Raden *GPS-mottagare* visar den frekvens som faktiskt används.

## Utan anslutning till bilen

Telefonen har en komplett kopia av körjournalen, alla år. Utan kontakt med bilen kan du ändå:

- titta på resor, sammanställningar och ändringshistorik,
- klassificera och komplettera resor, slå ihop och dela upp resor och ange mätarställning,
- lägga till och ändra sparade platser,
- skapa PDF- och Excel-rapporter.

Ändringarna skickas automatiskt nästa gång appen har kontakt med bilen, via Bluetooth eller surfzonen.
Översikten visar när datan senast synkades. Nya resor kräver förstås kontakt med bilen, och kartbakgrunden
hämtas via mobildata.

## Internet via Bluetooth

Telefonen kan dela sin mobildata till bilenheten via Bluetooth, i stället för via surfzonen. Då kan bilenheten
uppdatera sig, och appen synkar snabbare än med vanlig Bluetooth-synk. Det drar mindre batteri än surfzonen.

Ställ in det en gång under **Mer → Internet via Bluetooth**:

1. Tryck **Koppla ihop**. Bilenheten blir synlig i två minuter och telefonens Bluetooth-inställningar öppnas.
   Tryck på **Korjournal** under *Tillgängliga enheter* och bekräfta koden.
2. Slå på **Bluetooth-internetdelning** i telefonen. Appen öppnar rätt inställning. På Samsung finns den under
   *Anslutningar → Mobil hotspot och Internetdelning*. Bilenheten ansluter inom en halv minut.

Översikten visar sedan **Bilenhetens internet: Bluetooth**. Surfzonen används fortfarande om den är på,
men Bluetooth går före.

Många telefoner stänger av Bluetooth-internetdelningen när de startas om. Slå då på den igen. Tryck på
papperskorgen vid telefonen för att sluta använda internetdelningen.

## Server

Har du en egen server (se [Server](server.md)) kopplar du appen under **Mer → Server**. Appen synkar då mot servern
varifrån som helst via mobildata, och mot bilenheten när servern inte nås. Anslutningsrutan visar **Server** eller
**Bluetooth/Ansluten** beroende på vägen, och panelen som öppnas där visar vad som väntar.

## Uppdateringar

**Mer → Uppdateringar** visar om det finns nya versioner:

- **Uppdatera appen** laddar ner och installerar den nya appen. Första gången frågar Android om Körjournal får
  installera appar: välj **Tillåt**.
- **Uppdatera bilenheten** gör att bilenheten hämtar den nya versionen via telefonens surfzon eller
  Bluetooth-internetdelning, installerar och
  startar om. Låt bilen vara igång någon minut. Misslyckas det återställs den gamla versionen automatiskt.

En banderoll på översikten visar när en ny version finns. Saknar bilenheten internet, till exempel när telefonen
är ansluten till bilenhetens eget Wi-Fi, visas **Skicka uppdateringen från telefonen**.

## Säkerhetskopia

Bilenheten tar säkerhetskopior automatiskt. Under **Mer → Bilenhet → Fullständig säkerhetskopia** laddar du ner
en komplett kopia, med databas, alla data som JSON och kontrollsummor.

> [!IMPORTANT]
> Spara en säkerhetskopia **utanför bilen** regelbundet, till exempel en gång i månaden och alltid vid
> årsskiftet. Körjournalen ska kunna visas upp i efterhand.
