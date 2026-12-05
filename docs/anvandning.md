# Användning

I vardagen behöver du inte göra något när du kör. Telefonen registrerar varje resa automatiskt när den är nära
beaconen i bilen (se [kom igång](telefon.md)). Det enda du gör
är att **klassificera resorna**, komplettera tjänsteresor och ibland ange **mätarställning**.

- [Översikt](#översikt)
- [Klassificera resor](#klassificera-resor)
- [Slå ihop resor](#slå-ihop-resor)
- [Karta över resor](#karta-över-resor)
- [Sparade platser](#sparade-platser)
- [Mätarställning](#mätarställning)
- [Rapporter](#rapporter)
- [Utan kontakt med servern](#utan-kontakt-med-servern)
- [Webbläsaren](#webbläsaren)
- [Uppdateringar](#uppdateringar)
- [Säkerhetskopia](#säkerhetskopia)

## Menyn

Tryck på menyknappen (☰) uppe till vänster för att byta mellan **Översikt**, **Resor**, **Mätare**,
**Rapporter** och **Mer**. Menyn fälls ut över sidan; tryck utanför den, på krysset eller bakåt för att stänga
den. Menyn ser likadan ut på datorn; där stänger även Esc den.

## Översikt

<img src="images/oversikt.png" width="260" align="right" alt="Översikt">

Översikten visar månadens körning med fördelningen tjänst och privat, resor som behöver klassificeras, ett
diagram över året och status för beaconen, servern och säkerhetskopian.

Tryck på en månad i diagrammet för att se dess siffror, och på **Visa resorna i …** för att gå till månadens resor.
Under körning visar översikten **Pågående resa** med sträcka och tid som räknas upp medan du kör.

På datorn är översikten en panel: nyckeltal för månaden (km, tjänst, privat, trängselskatt och resor att
klassificera), en karta över månadens resor, året som diagram, de vanligaste resmålen och kunderna i år samt status
för servern och säkerhetskopian. I telefonen är översikten enklare och visar det viktigaste.

Uppe till höger syns anslutningen:

| | |
|---|---|
| **Ansluten** | Kontakt med servern |
| **Offline** | Ingen kontakt. Appen visar data från senaste synken |
| **3 väntar** | Ändringar som skickas nästa gång appen har kontakt med servern |

Appen finns i ljust och mörkt läge och följer telefonens inställning.

<br clear="right">

## Klassificera resor

<img src="images/resor.png" width="260" align="right" alt="Resor">

Nya resor är **Ej klassificerade**. Under *Resor → Att göra*, eller direkt på översikten, gör du så här:

- **Privatresa:** tryck **Privat**, eller svep kortet åt **vänster**. Klart.
- **Tjänsteresa:** tryck **Tjänst**, eller svep åt **höger**. Resan öppnas så att du kan fylla i
  **syfte/ärende** och **kund/företag** (båda krävs), samt **besöksadress** och eventuell **kontaktperson**.
  Det går inte att spara en tjänsteresa utan syfte och kund.
  Tryck på pilen i fältet för att välja bland tidigare värden (vanligast först; har du valt kund visas det
  du brukar skriva för den kunden överst), eller skriv nytt – listan filtreras medan du skriver.
  Vill du bestämma vilka ärenden som finns i listan lägger du in dem under **Mer → Förvalda ärenden**
  (lägg till, ta bort, och dra i handtaget ⠿ till vänster för att ändra ordning – på datorn går det också med piltangenterna). Då visas bara de i listan.
  Skriver du ett nytt ärende på en resa kan du trycka **Lägg till … i listan**. Listan sparas på servern och är
  densamma i telefonen och på datorn.

  Är listan tom kan du trycka **Lägg in standardärenden** för att få en färdig lista: Installation, Service / felsökning,
  Kundbesök / arbetsmöte, Kontorsarbete, Materialhantering, Utbildning, Tjänsteresa / övrigt och Tillfälligt boende.
  Varje ärende har en kort beskrivning som syns i rullgardinen, och du kan söka på beskrivningen
  (t.ex. "hotell" hittar Tillfälligt boende).

  Ett ärende kan ha en **kund** och en **anteckning**. När du väljer ärendet på en resa fylls *Kund / företag*
  och *Anteckningar* i åt dig. Kunden skriver du fritt (t.ex. "Kunden AB"), eller så väljer du **Eget företag**
  i listan. Då används namnet under **Mer → Fordon och förare → Företag**. Från början har Kontorsarbete,
  Materialhantering, Utbildning och Tillfälligt boende eget företag som kund.
  Tryck på ett ärende i listan för att ändra namn, beskrivning, kund och anteckning. Kund och anteckning
  som du själv har skrivit på resan skrivs aldrig över.

  **Kund / företag krävs** för tjänsteresor, utom för ärenden där du slagit av valet *Kund / företag krävs*.
  Från början krävs ingen kund för Tillfälligt boende, Återresa till bostaden, Återresa efter tjänsteresa,
  Resa till kontoret och Kontorsarbete. Skriver du in ett av de namnen som nytt ärende får det rätt inställning
  och beskrivning direkt. Syfte krävs alltid.

Tjänsteresor som klassats med svep, knapp eller notis men saknar syfte eller kund markeras **Saknar syfte/kund**.
De ligger kvar under *Att göra* tills de är kompletta, och Rapporter varnar om dem. Skatteverket vill för varje
tjänsteresa veta vad resan gällde och vem du besökte. Datum, tider, adresser, sträcka och mätarställning fyller
appen i själv.

Råkade du välja fel? Tryck **Ångra** i rutan som visas längst ner.

Svepet fungerar på alla avslutade resor i listan, även klassade: svep en privatresa åt höger för att göra den till
tjänst, och tvärtom. Telefonen vibrerar kort när svepet är tillräckligt långt.

**Förslag.** När du har kört samma sträcka förut (mellan samma platser, åt något håll) föreslår appen hur resan
ska klassas: *Förslag: Tjänst · Acme AB – 5 av 5 liknande resor var tjänsteresor*. Tryck **Godkänn** så sparas
klassificeringen, och för tjänsteresor även syfte, kund och besöksadress från de tidigare resorna. Förslaget
kräver minst två liknande resor där minst 75 % klassats likadant. Nyare resor väger tyngre. Slutar resan vid en
sparad kundplats med förvald kund föreslås en tjänsteresa dit även utan tidigare resor. Förslaget sparar aldrig
något av sig självt.

**Notis efter resan.** Med telefonen som loggare kommer en notis några minuter efter att du parkerat:
*Ny resa 12,4 km · Kontoret → Acme AB*, med knapparna **Tjänst** och **Privat**, eller **✓ förslaget** när det
finns ett. Du klassar resan direkt i notisen utan att öppna appen. Notisen kan stängas av under
**Mer → Beacon i bilen → Notis efter resan**.

Resans sida visar rutten på karta, tid, sträcka och hastighet. Under *Mätarställning och korrigeringar* kan du
ange mätarställning för resan, rätta adresser, korrigera körsträckan och byta förare.

> [!NOTE]
> Alla ändringar loggas och syns under *Ändringshistorik*. Den ursprungliga GPS-registreringen ändras aldrig. En
> korrigerad sträcka visas bredvid GPS-sträckan och markeras i rapporten.

<br clear="right">

## Slå ihop resor

Servern delar en resa när bilen stått still i mer än 5 minuter. Var det bara ett snabbt stopp, till exempel
tankning, kan du slå ihop resorna:

1. Öppna den första resan. Startade nästa resa inom 2 timmar visas kortet **Snabbt stopp?**.
2. Tryck **Slå ihop med nästa resa**. Upprepa för fler stopp. Ångrar du dig, tryck **Ångra** i rutan längst ner.

Den sammanslagna resan visar total sträcka och körtid, och stoppen listas och syns på kartan. Klassning och syfte
gäller hela resan. **Dela upp igen** återställer resorna med sina egna uppgifter. Båda ändringarna syns i
ändringshistoriken. Det fungerar även utan nät: ändringen syns direkt i telefonen och skickas till servern vid nästa
synk.

**Tunnlar och GPS-tapp.** Tappar GPS:en kontakten under körning, till exempel i en tunnel eller ett garage, fortsätter
resan. Sträckan utan GPS räknas fågelvägen och ritas streckad på kartan.

**Promenaden från bilen.** Telefonen loggar en kort stund efter att du parkerat, och följer med om du går därifrån.
När telefonen märker att den inte hör beaconen längre slutar resan där bilen stod, och promenaden räknas inte.
Resans sida visar det: *Avslutad vid bilen – promenaden därifrån (142 m) räknas inte.*

## Karta över resor

Överst på **Resor** väljer du **Lista** eller **Karta**. Välj period med **Idag**, **7 dagar**, **Månad**, **År**
eller **Eget** (två datum). Filtret *Alla / Att göra / Tjänst / Privat* gäller båda vyerna.

Kartan visar alla resor i perioden i sina färger: blått för tjänst, grönt för privat och orange för oklassificerat.
Resorna listas i ett ark längst ner. Dra i handtaget (eller tryck på det) för att visa mer eller mindre av listan.
Tryck på en resa i listan så markeras den och kartan zoomar dit; tryck igen eller på **Öppna resan** för att öppna
den. Trycker du på en linje på kartan visas resan i listan. Sparade platser visas som små prickar. Rutterna sparas i
telefonen, så kartan fungerar utan kontakt med servern. Kartbilderna kräver mobildata första gången. Utan nät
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

Sidan **Mätare**:

- Ange mätarställningen **1 januari** och **31 december** varje år.
- Lägg gärna in avläsningar under året, till exempel vid service.
- Sidan jämför körsträckan enligt mätaren med den registrerade sträckan.
- Har du skrivit fel trycker du på **papperskorgen** bredvid avläsningen. Borttagningen går att ångra och
  sparas i ändringsloggen.
- På datorn visas dessutom ett diagram över mätarställningen under året. Linjen är årets början plus
  registrerade km, och prickarna är dina avläsningar. Ligger en prick långt från linjen saknas körning i
  journalen. Under diagrammet visas km per månad.

**Påminnelser.** De sista dagarna i december påminner appen dig om att läsa av mätaren. Saknas mätarställningen
vid årsskiftet visas en påminnelse på översikten i januari och februari. Med telefonen kommer dessutom en notis,
och en notis när en avslutad månad har oklassade resor (*"3 resor i november är inte klassade"*). Samma påminnelse
upprepas högst var tredje dag. Stäng av dem under **Mer → Beacon i bilen → Påminnelser**.

GPS-sträckan används aldrig som officiell mätarställning. Saknas mätarställning för en resa räknar appen fram den
från senast kända värde och körd sträcka. Sådana värden markeras med `*` i rapporten.

## Trängselskatt

Kör du genom en betalstation i Stockholm eller Göteborg räknar servern ut trängselskatten när resan är avslutad.
Resans sida visar kortet **Trängselskatt** med varje passage: station, tid och belopp. Stationerna syns också på
kartan med belopp. Beloppet följer
Transportstyrelsens taxor för klockslaget och säsongen. Skattefria dagar (helger, helgdagar, juli m.m.),
Göteborgs 60-minutersregel och dagens maxbelopp räknas in, även över flera resor samma dag. Översikten och
rapporterna visar summan, uppdelad på tjänst och privat.

> [!NOTE]
> Beloppet är en uppskattning från GPS-rutten. Det är Transportstyrelsens beslut som gäller.

## Rapporter

<img src="images/rapporter.png" width="260" align="right" alt="Rapporter">

Sidan **Rapporter**:

1. Välj månad, eller tryck **År** för hela året.
2. Tryck **PDF** (för utskrift och arkiv) eller **Excel** (för bokföring).
3. Spara filen eller dela den direkt via mejl eller Drive.

På datorn visas körjournalen för perioden som en tabell bredvid knapparna, med samma kolumner som i rapporten.
Där kan du granska den innan du laddar ner den. Klicka på en rad för att öppna resan.

Rapporten innehåller allt Skatteverket rekommenderar: registreringsnummer, mätarställning vid årets början och
slut, varje resa med datum, mätarställning, sträcka, adresser, ärende, kund och förare, en sammanställning per
månad och en ändringslogg. Den skapas i telefonen och fungerar alltså även utan nät.

> [!TIP]
> Kontrollera att alla resor är klassificerade innan du tar fram årsrapporten. Rapportsidan varnar annars.

<br clear="right">

## Utan kontakt med servern

Telefonen har en komplett kopia av körjournalen, alla år. Utan nät kan du ändå:

- titta på resor, sammanställningar och ändringshistorik,
- klassificera och komplettera resor, slå ihop och dela upp resor och ange mätarställning,
- lägga till och ändra sparade platser,
- skapa PDF- och Excel-rapporter.

Ändringarna skickas automatiskt nästa gång appen når servern. Körningar som loggas utan täckning sparas i telefonen
och skickas när den får nät; resan syns i appen först därefter.

## Webbläsaren

Öppna serverns adress i webbläsaren på datorn och logga in med samma lösenord. Hela körjournalen finns där: resor,
karta, mätare, rapporter och platser. Se [Server](server.md).

## Uppdateringar

**Mer → Uppdateringar** visar om det finns nya versioner:

- **Uppdatera appen** laddar ner och installerar den nya appen. Första gången frågar Android om Körjournal får
  installera appar: välj **Tillåt**.
- **Uppdatera servern** gör att servern hämtar den nya versionen från GitHub, installerar den och startar om. Det
  tar någon minut. (Körs servern i Docker uppdaterar du med `docker compose pull && docker compose up -d`.)

En banderoll på översikten visar när en ny version finns.

## Säkerhetskopia

Servern tar säkerhetskopior varje natt. Under **Mer → Data och säkerhetskopior → Fullständig säkerhetskopia** laddar du ner
en komplett kopia, med databas, alla data som JSON och kontrollsummor.

> [!IMPORTANT]
> Spara en säkerhetskopia **utanför servern** regelbundet, till exempel en gång i månaden och alltid vid
> årsskiftet. Körjournalen ska kunna visas upp i efterhand.
