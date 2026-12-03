# Telefonen som loggare (beacon i bilen, utan bilenhet)

I stället för en Raspberry Pi i bilen kan **telefonen** logga körningarna. Du lägger en liten batteridriven
Bluetooth-beacon i bilen, t.ex. **Minew MBM02**. När telefonen är nära beaconen startar appen loggningen
automatiskt, även när appen är stängd, och använder telefonens GPS. Resorna räknas ut på **servern** med samma
logik som bilenheten använder, med stopp, GPS-bortfall, platser och sammanslagning.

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

- **Resan slutar** när bilen stått still i 5 minuter, precis som med bilenheten.
- **Kortare stopp blir en resa.** Stannar du kortare tid, t.ex. vid en bensinmack, fortsätter samma resa.
- **När du går från bilen** slutar telefonen skicka punkter. Promenaden blir alltså aldrig en del av resan.
- **Utan täckning** sparas punkterna i telefonen och skickas när den får nät igen.

## Kom igång

1. **Installera servern** och anslut appen. Se [server.md](server.md).
   - Har du ingen bilenhet: tryck **Ingen bilenhet? Anslut till servern** på appens startsida och skriv
     serverns adress och lösenord.
   - Har du redan en bilenhet: gå till **Mer → Server**.
2. Gå till **Mer → Beacon i bilen** och gå igenom raderna uppifrån:
   1. **Plats.** Tillåt.
   2. **Plats när appen är stängd.** Välj **Tillåt alltid**. Utan det kan loggningen inte starta automatiskt.
   3. **Notiser.** En diskret notis visas medan telefonen är nära bilen.
   4. **Batterioptimering.** Tryck och välj **Tillåt**, så att Android inte stoppar loggningen mitt i en resa.
   5. **Beacon.** Ha beaconen nära telefonen. Android visar en lista. Välj beaconen, t.ex. *MBM02* eller
      *MiniBeacon*.
3. Kör en kort tur. Raden **Beacon i bilen** på översikten visar *Resa pågår*. En stund efter att du parkerat syns
   resan i appen och på serverns webbsida.

## Ställ in beaconen (Minew MBM02)

Installera Minews app **BeaconSET+** på telefonen, anslut till beaconen och ändra:

| Inställning | Värde | Varför |
|---|---|---|
| Sändstyrka (Tx power) | −8 dBm eller lägre | Beaconen syns bara i och precis vid bilen, inte från huset |
| Sändintervall | 500–1000 ms | Telefonen märker snabbt att du satt dig i bilen; batteriet räcker ändå i flera år |
| Lösenord för anslutning | Byt från standardlösenordet | Så att ingen annan kan ändra beaconen |

Lägg beaconen där den inte flyttas, t.ex. i mittkonsolen eller handskfacket. Den behöver ingen ström från bilen.

## Om GPS-frekvens och mjuka rutter

Telefonen ber om positioner så ofta GPS:en kan leverera. De flesta telefoner ger 1 per sekund, och vissa nyare
ger fler. Servern sparar högst 5 per sekund. Rutten på kartan förenklas med 3 m tolerans, och kurvorna ritas som
bågar. Därför ser rondeller och kurvor mjuka ut. Sträckan beräknas alltid från alla punkter.

Äldre resor från bilenheten räknas om automatiskt med den nya toleransen första gången servern startar efter
uppdateringen. Det går också att göra manuellt:

```bash
korjournal-admin rebuild-routes
```

## Felsökning

| Problem | Gör så här |
|---|---|
| Ingen resa loggas | Kontrollera under **Mer → Beacon i bilen** att alla rader är gröna, särskilt *Plats när appen är stängd* och *Batterioptimering* |
| Beaconen syns inte i listan | Väck den: håll knappen intryckt någon sekund, eller byt batteri. Ha den nära telefonen |
| Samsung, Xiaomi, Huawei m.fl. stoppar appen | Tillverkarens egna batterisparlägen: sätt Körjournal som *Aldrig vilande* eller *Utan begränsningar* i telefonens batteriinställningar |
| *Punkter väntar på nät* | Telefonen har inte nått servern. De skickas automatiskt när den får nät; tryck på raden för att försöka direkt |
| *Inloggningen mot servern har gått ut* | Logga in igen under **Mer → Server** |
| Resan börjar för tidigt eller slutar för sent | Beaconen syns för långt bort. Sänk sändstyrkan, se ovan |
| Promenad efter parkering hamnar i resan | Samma orsak: beaconen syns långt från bilen. Sänk sändstyrkan |
