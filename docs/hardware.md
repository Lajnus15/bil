# Hårdvara

| Del | Rekommendation |
|---|---|
| Dator | Raspberry Pi 4/5 (eller Zero 2 W för lägre förbrukning) |
| Lagring | USB-SSD eller high-endurance microSD (tål många skrivningar och strömavbrott bättre) |
| GPS | USB-GPS med u-blox-chip (t.ex. u-blox 7/8-baserad "VK-162"); fungerar direkt med gpsd |
| Matning | Tändningsstyrd 12 V (säkringsdosa, "add-a-fuse") → DC-DC 12→5 V, minst 3 A (Pi 4) / 5 A (Pi 5), med brett ingångsområde (8–36 V) och skydd mot spänningstransienter |
| Säker avstängning (valfritt) | UPS-/supercap-modul som håller Pi:n vid liv ≥ 20 s, plus tändningssignal till en GPIO |

## Strömförsörjning

Pi:n får ström när tändningen slås på och startar automatiskt. Systemet är byggt för att klara
**plötsliga strömavbrott utan UPS**:

* SQLite körs i WAL-läge med `synchronous=FULL` – varje commit är beständig. GPS-punkter skrivs var 5:e sekund.
* Rådata (`gps_points`) och avslutade resor skyddas av triggers mot ändring.
* Vid start kontrolleras databasens integritet; om den är skadad flyttas den undan och senaste giltiga backup återställs.
* En resa som var öppen när strömmen bröts återupptas (avbrott < 5 min, t.ex. tankning) eller avslutas vid sista kända position.
* journald loggar till RAM för att minska slitage.

### Med tändningssignal och UPS (rekommenderas för maximal livslängd på lagringen)

1. Koppla tändningsplus via **optokopplare** (t.ex. PC817 med seriemotstånd ~2,2 kΩ) så att GPIO dras till jord när tändningen är på.
   Koppla aldrig 12 V direkt till en GPIO.
2. Sätt i `/etc/korjournal/config.toml`:
   ```toml
   ignition_gpio = 17          # BCM-nummer
   ignition_active_low = true  # optokopplare drar ingången till jord
   ignition_off_delay_s = 5
   ```
3. `sudo systemctl restart korjournal-power`

När tändningen varit av i 5 s stoppas loggern (data skrivs), en backup tas om den senaste är äldre än en timme
och Pi:n stängs av. UPS-modulen ska bryta strömmen efter att Pi:n stängts av (de flesta moduler gör det automatiskt).

## GPS

* Placera antennen med fri sikt mot himlen (under vindrutan/bakrutan, inte under metalltak).
* Första fix efter kallstart kan ta 30–60 s. Resor där bilen kör iväg innan fix får sin startpunkt från sista kända parkeringsposition.
* Tiden tas från GPS:en (Pi:n saknar realtidsklocka och internet). chrony synkar systemklockan från gpsd.

## Felsökning: GPS:en hittas inte

Appen visar **"GPS-mottagare hittas inte"** när bilenheten inte får några data från GPS:en. Kör på Pi:n:

```bash
sudo korjournal-admin gps-status
```

Kommandot visar USB-enheter, serieportar, om gpsd och ModemManager körs, vad gpsd ser och om det finns fix –
och avslutar med vad som är fel och vad du ska göra.

Installationen gör följande för att GPS:en ska hittas varje gång (även efter ur- och isättning):

* udev-regeln `/etc/udev/rules.d/99-korjournal-gps.rules` ger mottagaren det fasta namnet `/dev/gps0`, hindrar
  ModemManager från att röra den och talar om för gpsd när den kopplas in.
* ModemManager stängs av (Pi:n har inget modem; den skickar annars AT-kommandon som låser GPS:en).
* `korjournal-gpswatch.timer` kontrollerar varje minut att gpsd läser från mottagaren och lägger annars till den
  igen.

Tips: vissa GPS-pucks störs av Pi:ns egen radio eller drar mycket ström – en kort USB-förlängningskabel (så att
GPS:en sitter en bit från Pi:n) hjälper ofta. Första fixen kan ta upp till 15 minuter med en ny mottagare.
