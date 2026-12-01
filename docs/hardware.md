# Hårdvara

## Inköpslista

| Del | Rekommendation | Kommentar |
|---|---|---|
| Dator | **Raspberry Pi 4 eller 5** | Har inbyggt Wi-Fi och Bluetooth. Zero 2 W fungerar också och drar mindre ström |
| Lagring | **High endurance-microSD** eller USB-SSD | Tål många skrivningar och strömavbrott bättre än vanliga kort |
| GPS | **USB-GPS med u-blox-chip**, t.ex. VK-162 (u-blox 7/8) | Fungerar direkt. Andra USB-GPS med NMEA fungerar också |
| Strömförsörjning | **Tändningsstyrd 12 V** → **DC-DC 12→5 V** | Minst 3 A för Pi 4 och 5 A för Pi 5. Brett ingångsområde (8–36 V) och skydd mot spänningstransienter |
| Uttag i säkringsdosan | **"Add-a-fuse"**, säkringshållare för tändningsstyrd säkring | Ger 12 V bara när tändningen är på |
| *Valfritt:* UPS | UPS- eller supercap-modul som håller Pi:n igång i minst 20 s | För kontrollerad avstängning. Se [tändningssignal](#valfritt-tändningssignal-och-ups) |
| *Valfritt:* klockmodul | **DS3231** (I2C, med knappcellsbatteri), ca 50–100 kr | Pi 4: snabbare GPS-fix även utan telefonen. Pi 5 har inbyggd klocka – köp bara batteriet. Se [Snabbare GPS-fix](#snabbare-gps-fix) |

```mermaid
flowchart LR
    F["Säkringsdosa<br/>(tändningsstyrd)"] -- "12 V" --> DC["DC-DC<br/>12 → 5 V"]
    DC -- "5 V USB-C" --> PI["Raspberry Pi"]
    GPS["USB-GPS"] -- "USB<br/>(gärna förlängning)" --> PI
    F -. "valfritt: tändningssignal<br/>via optokopplare" .-> PI
```

## Strömförsörjning

Pi:n får ström när tändningen slås på och startar automatiskt. När tändningen slås av försvinner strömmen, och
det är **inget problem**. Systemet är byggt för att klara plötsliga strömavbrott:

- Databasen skriver varje ändring säkert (SQLite med WAL och `synchronous=FULL`). GPS-punkter sparas var 5:e
  sekund.
- Vid start kontrolleras databasen. Är den skadad återställs den senaste giltiga säkerhetskopian automatiskt.
- En resa som pågick när strömmen bröts fortsätter om bilen startas igen inom 5 minuter, till exempel efter en
  tankning. Annars avslutas den vid sista kända position.
- Systemloggar skrivs till RAM för att spara på minneskortet.

### Valfritt: tändningssignal och UPS

Med en UPS-modul och en tändningssignal stängs Pi:n av kontrollerat, vilket ger minneskortet längst livslängd.

1. Koppla tändningsplus via en **optokopplare** (t.ex. PC817 med seriemotstånd på ca 2,2 kΩ), så att GPIO-ingången
   dras till jord när tändningen är på.

   > [!WARNING]
   > Koppla aldrig 12 V direkt till en GPIO-pinne. Den tål bara 3,3 V.

2. Ange ingången i `/etc/korjournal/config.toml`:
   ```toml
   ignition_gpio = 17          # BCM-nummer
   ignition_active_low = true  # optokopplaren drar ingången till jord
   ignition_off_delay_s = 5
   ```
3. Starta om tjänsten:
   ```bash
   sudo systemctl restart korjournal-power
   ```

När tändningen varit av i 5 sekunder sparas allt, en säkerhetskopia tas om den senaste är äldre än en timme, och
Pi:n stängs av. UPS-modulen bryter sedan strömmen.

## GPS

- Placera GPS:en med **fri sikt mot himlen**, under vindrutan eller bakrutan och inte under metalltak.
- Använd gärna en **kort USB-förlängningskabel**, så att GPS:en sitter en bit från Pi:n. Vissa GPS:er störs av Pi:ns
  radio.
- Första gången en ny GPS används kan det ta upp till 15 minuter innan den har position. Sedan tar det oftast under
  en minut.
- Kör bilen iväg innan GPS:en har fått position räknas resan ändå från parkeringsplatsen, eftersom sista kända
  position används som startpunkt.
- Klockan tas från GPS:en, eftersom Pi:n saknar batteriklocka och internet i bilen.
- Använd en **svart USB 2-port** på Pi 4. De blå USB 3-portarna stör GPS-frekvensen (1,5 GHz).
- Många bilar har en **metallbelagd vindruta** (värmereflekterande) som dämpar GPS-signalen. Ofta finns ett obelagt
  fält vid backspegeln (prickat område) – placera GPS:en där, eller på hatthyllan.

### Snabbare GPS-fix

GPS:er utan batteri (t.ex. VK-162) glömmer tid, position och satellitbanor varje gång bilen stängs av, så varje start
blir en kallstart som kan ta flera minuter. Bilenheten hjälper därför mottagaren vid start (*GPS-hjälp*):

- Under körning sparas satellitdata från mottagaren var 20:e minut.
- Vid start skickas den tillbaka tillsammans med senaste position och aktuell tid. Har bilen stått mindre än cirka
  4 timmar brukar fixen komma inom sekunder; annars blir sökningen ändå kortare.
- **Tiden** kommer från telefonen: appen skickar sin klocka varje gång den når bilenheten, även bakgrundssynken som
  startar när du sätter dig i bilen. Med en **klockmodul** behövs inte telefonen:

  1. Koppla DS3231 till Pi:ns stiftlist: VCC → stift 1 (3,3 V), SDA → stift 3, SCL → stift 5, GND → stift 9.
  2. Kör `sudo korjournal-admin rtc-setup` och starta om.
  3. `sudo korjournal-admin gps-status` visar *Klockmodul (RTC): ja*.

**Mer → Bilenheten → Tid till GPS-fix** visar hur lång tid senaste starten tog och om GPS-hjälpen användes.

GPS:en får alltid det fasta namnet `/dev/gps0`, oavsett USB-port och hur många gånger den kopplas ur och i.
Hittas den inte, se [Felsökning → GPS](felsokning.md#gps-mottagaren-hittas-inte).
