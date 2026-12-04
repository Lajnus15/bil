# Kom igång: telefonen och beaconen i bilen

**Telefonen** loggar körningarna. Du lägger en liten batteridriven Bluetooth-beacon i bilen, t.ex. **Minew MBM02**.
När telefonen är nära beaconen startar appen loggningen automatiskt, även när appen är stängd, och använder
telefonens GPS. Resorna räknas ut på **servern**, med stopp, GPS-bortfall, platser och sammanslagning.

```mermaid
flowchart LR
    B["Beacon i bilen<br/>(Minew MBM02)"] -. "Bluetooth: nära bilen" .-> APP
    APP["Telefonen<br/>GPS under körning<br/>buffrar utan nät"] -- "GPS-punkter (mobildata)" --> S[("Server<br/>räknar ut resorna")]
    S -- "resor" --> APP
    WEB["Webbläsare"] --> S
```

**Krav:**

- Android 12 eller senare.
- En [server](server.md), t.ex. på Proxmox, som nås via HTTPS.
- En BLE-beacon som sänder iBeacon eller Eddystone. Minew MBM02 fungerar och håller i flera år på batteriet.

## Så avgör telefonen när den ska logga

Beaconen sänder hela tiden, även när bilen står parkerad. Att telefonen ser den betyder bara att du är **nära
bilen**. Därför avgör **farten** när loggningen börjar:

| Läge | När | GPS |
|---|---|---|
| Väntar | Beaconen syns inte | Av |
| Nära bilen | Beaconen syns | Var 5:e sekund, för att se om bilen börjar rulla. Punkterna skickas inte |
| Resa pågår | Över 7 km/h med beaconen i närheten | Så ofta telefonen klarar, normalt 1 Hz och upp till 5 Hz på nyare telefoner |
| Vilar | Nära bilen men stilla i 10 minuter, t.ex. när bilen står på uppfarten | Av tills telefonen rör sig igen |

- **Resan slutar** när bilen stått still i 5 minuter.
- **Kortare stopp blir en resa.** Stannar du kortare tid, t.ex. vid en bensinmack, fortsätter samma resa.
- **När du går från bilen** slutar telefonen skicka punkter. Promenaden blir alltså aldrig en del av resan.
- **Utan täckning** sparas punkterna i telefonen och skickas när den får nät igen.

## Kom igång

1. **Installera servern**, se [server.md](server.md).
2. **Installera appen** från [Releases](https://github.com/Lajnus15/bil/releases/latest): ladda ner
   `korjournal.apk` på telefonen och öppna filen. Logga in med serverns adress och lösenordet.
3. Gå till **Mer → Beacon i bilen** och gå igenom raderna uppifrån:
   1. **Plats.** Tillåt.
   2. **Plats när appen är stängd.** Välj **Tillåt alltid**. Utan det kan loggningen inte starta automatiskt.
   3. **Notiser.** En diskret notis visas medan telefonen är nära bilen.
   4. **Batterioptimering.** Tryck och välj **Tillåt**, så att Android inte stoppar loggningen mitt i en resa.
   5. **Beacon.** Ha beaconen nära telefonen. Android visar en lista. Välj beaconen, t.ex. *MBM02* eller
      *MiniBeacon*.
4. Kör en kort tur. Raden **Beacon i bilen** på översikten visar *Resa pågår*. En stund efter att du parkerat syns
   resan i appen och på serverns webbsida.

## Ställ in beaconen (Minew MBM02)

Installera Minews app **BeaconSET+** på telefonen, anslut till beaconen och ändra:

| Inställning | Värde | Varför |
|---|---|---|
| Sändstyrka (Tx power) | −8 dBm eller lägre | Beaconen syns bara i och precis vid bilen, inte från huset |
| Sändintervall | 500–1000 ms | Telefonen märker snabbt att du satt dig i bilen; batteriet räcker ändå i flera år |
| Lösenord för anslutning | Byt från standardlösenordet | Så att ingen annan kan ändra beaconen |
| Info-ram (eller Eddystone-TLM) | På, i en av beaconens sändplatser (slots) | Så att appen kan läsa beaconens batterinivå |

**Batteriet.** Appen läser beaconens batterinivå när beaconen dyker upp, högst var sjätte timme. Den visas under
**Mer → Beacon i bilen → Beaconens batteri**, där du också kan läsa den direkt när du är vid bilen. Under 20 %
visas en varning, under 10 % även en notis. Appen behöver behörigheten *Enheter i närheten* för att läsa
batteriet. Beaconen måste också sända Minews info-ram eller en Eddystone-TLM-ram. iBeacon-ramen innehåller ingen
batteriuppgift.

Lägg beaconen där den inte flyttas, t.ex. i mittkonsolen eller handskfacket. Den behöver ingen ström från bilen.

## Om GPS-frekvens och mjuka rutter

Telefonen ber om positioner så ofta GPS:en kan leverera. De flesta telefoner ger 1 per sekund, och vissa nyare
ger fler. Servern sparar högst 5 per sekund. Rutten på kartan förenklas med 3 m tolerans, och kurvorna ritas som
bågar. Därför ser rondeller och kurvor mjuka ut. Sträckan beräknas alltid från alla punkter.

Äldre resor räknas om automatiskt när toleransen ändras. Det går också att göra manuellt på servern:

```bash
korjournal-admin rebuild-routes
```

## Kontroll av loggningen

Android kan tyst stoppa loggningen: en behörighet tas bort när appen inte öppnats på ett tag, Bluetooth eller
platstjänster stängs av, eller inloggningen mot servern går ut. Appen kontrollerar därför loggningen:

- **Översikten** visar *Loggningen kan ha stannat* med en knapp per problem som öppnar rätt inställning.
- **Mer → Beacon i bilen → Kontroll av loggningen** visar även mindre allvarliga saker, t.ex. att Android kan
  pausa appen när den inte används (stäng av *Pausa appaktivitet om den inte används*) eller att beaconen inte
  setts på en vecka (batteriet kan vara slut).
- Två gånger per dygn kontrolleras samma sak i bakgrunden. Hindrar något loggningen kommer en notis, högst en gång
  per dygn för samma problem.

Kontrollen varnar bland annat när beaconen har synts men inget kommit fram till servern sedan dess, när punkter
väntat på uppladdning i flera timmar, när kopplingen till beaconen försvunnit och när beaconens batteri börjar ta slut.

## Felsökning

| Problem | Gör så här |
|---|---|
| Ingen resa loggas | Kontrollera under **Mer → Beacon i bilen** att alla rader är gröna, särskilt *Plats när appen är stängd* och *Batterioptimering*, och åtgärda det som står under *Kontroll av loggningen* |
| Ingen notis efter resan | Notiser måste vara tillåtna, och *Notis efter resan* påslaget. Notisen kommer när servern avslutat resan, några minuter efter att bilen stannat |
| Beaconen syns inte i listan | Väck den: håll knappen intryckt någon sekund, eller byt batteri. Ha den nära telefonen |
| Samsung, Xiaomi, Huawei m.fl. stoppar appen | Tillverkarens egna batterisparlägen: sätt Körjournal som *Aldrig vilande* eller *Utan begränsningar* i telefonens batteriinställningar |
| *Punkter väntar på nät* | Telefonen har inte nått servern. De skickas automatiskt när den får nät; tryck på raden för att försöka direkt |
| *Inloggningen mot servern har gått ut* | Logga ut under **Mer** och logga in igen |
| Resan börjar för tidigt eller slutar för sent | Beaconen syns för långt bort. Sänk sändstyrkan, se ovan |
| Promenad efter parkering hamnar i resan | Samma orsak: beaconen syns långt från bilen. Sänk sändstyrkan |

## Android Auto (test)

Körjournalen syns på bilens skärm i Android Auto som en testvy, **Körjournal – bilens data**. Den visar vad bilen
delar: mätarställning, hastighet, bränsle och räckvidd, modell och drivmedel. Det senast lästa syns också i appen
under *Mer → Beacon i bilen → Bilens data via Android Auto*. Raden "Bilen delar inte detta" betyder att bilen inte
skickar uppgiften till Android Auto.

Appen finns inte på Google Play, så Android Auto visar den bara med *Okända källor* påslaget:

1. Android Auto-inställningarna i telefonen → tryck tio gånger på *Version* → bekräfta utvecklarläget.
2. Menyn (⋮) → *Utvecklarinställningar* → slå på *Okända källor*.
3. Koppla in telefonen i bilen och öppna **Körjournal** bland apparna på bilens skärm.
4. Tryck **Tillåt** (bara när bilen står still) och godkänn på telefonen.
