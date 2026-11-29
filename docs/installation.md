# Installation

Den här guiden tar dig från en tom Raspberry Pi till en färdig körjournal i telefonen. Räkna med ungefär en
timme, varav det mesta är väntan.

**Översikt**

1. [Bygg och installera bilenheten](#1-bilenheten)
2. [Anslut bilenheten till telefonens surfzon](#2-surfzonen)
3. [Installera appen](#3-appen)
4. [Parkoppla appen med bilenheten](#4-parkoppling)
5. [Aktivera Bluetooth-synk](#5-bluetooth-synk)
6. [Kontrollera att allt fungerar](#6-kontroll)

---

## 1. Bilenheten

Du behöver en Raspberry Pi 4 eller 5, ett minneskort eller en USB-SSD, en USB-GPS och en 12→5 V-omvandlare.
Se [hårdvara](hardware.md).

1. Flasha **Raspberry Pi OS Lite (64-bit)** med [Raspberry Pi Imager](https://www.raspberrypi.com/software/).
   Under *Inställningar* i Imager: aktivera SSH, välj användarnamn och lösenord och lägg in ditt Wi-Fi hemma.
2. Starta Pi:n (gärna hemma vid skrivbordet första gången), koppla in GPS:en och logga in med SSH.
3. Installera allt med ett kommando. Använd **namnet och lösenordet på telefonens surfzon**:

   ```bash
   curl -fsSL https://raw.githubusercontent.com/Lajnus15/bil/main/deploy/bootstrap.sh | sudo bash -s -- --ssid "Telefonens surfzon" --psk "lösenord"
   ```

   Kommandot hämtar den senaste färdiga versionen och installerar och startar allt. På slutet ber det om ett
   **lösenord till appen**. Välj något du kommer ihåg.

> [!TIP]
> Surfzonens namn och lösenord hittar du på Android under *Inställningar → Nätverk och internet → Surfzon och
> internetdelning → Wi-Fi-surfzon*. Namnet måste stavas exakt likadant, med stora och små bokstäver.

Skrev du fel namn eller lösenord kan du rätta det utan att installera om:

```bash
sudo nmcli connection modify korjournal-hotspot 802-11-wireless.ssid "RÄTT_NAMN" wifi-sec.psk "RÄTT_LÖSENORD"
```

## 2. Surfzonen

- Slå på **Surfzon** på telefonen.
- Välj **2,4 GHz** om telefonen har det valet, och stäng av "Stäng av surfzon automatiskt".
- Starta bilen. Efter 30–60 sekunder syns `korjournal` bland de anslutna enheterna i surfzonen.

> [!NOTE]
> Surfzonen behövs första gången, för att parkoppla. Efter att Bluetooth-synk är aktiverad (steg 5) behöver den
> inte vara på i vardagen.

## 3. Appen

1. Öppna **[github.com/Lajnus15/bil/releases/latest](https://github.com/Lajnus15/bil/releases/latest)** i telefonen.
2. Tryck på **korjournal.apk** under *Assets* och öppna filen när den laddats ner.
3. Android frågar om installation från okänd källa: välj **Inställningar → Tillåt från den här källan**, gå
   tillbaka och tryck **Installera**.
4. Om Play Protect varnar trycker du **Mer information → Installera ändå**. Appen finns inte i Play Butik, därav
   varningen.

Senare uppdateringar görs inifrån appen. Se [Användning → Uppdateringar](anvandning.md#uppdateringar).

## 4. Parkoppling

Med surfzonen på och bilen igång:

1. Öppna appen. Den söker efter bilenheten och visar en **säkerhetskod**, till exempel `D22A E3F2 6C69 27F3`.
2. Vill du kontrollera att det är din bilenhet kör du det här på Pi:n. De första tecknen ska vara samma:
   ```bash
   sudo korjournal-admin fingerprint
   ```
3. Tryck **Lita på den här bilenheten** och logga in med lösenordet från steg 1.

Appen litar därefter bara på just din bilenhet. Inget certifikat behöver installeras i telefonen.

> [!TIP]
> Hittar appen inte bilenheten: vänta en minut efter start och tryck *Sök igen*. Du kan också ange Pi:ns adress
> under *Ange adress manuellt*. Den står bland anslutna enheter i surfzonen.

## 5. Bluetooth-synk

Direkt efter inloggningen erbjuder appen **Synka via Bluetooth**:

1. Tryck **Aktivera Bluetooth-synk** och tillåt *Enheter i närheten* och *Notiser*.
2. Appen hämtar en krypteringsnyckel från bilenheten och testar Bluetooth-förbindelsen.
3. Android frågar **"Låt Körjournal hantera Korjournal?"**. Välj bilenheten och tryck **Tillåt**.

Från och med nu känner telefonen av bilenheten när du sätter dig i bilen, även om appen är stängd. Den hämtar
nya resor och skickar en notis. Kräver Android 12 eller senare. Med äldre Android synkar appen via Bluetooth när
du öppnar den.

Du kan hoppa över steget och göra det senare under **Mer → Bluetooth**. Där kan du också stänga av
**Notis om nya resor** om du inte vill ha notisen. Synken fortsätter ändå.

## 6. Kontroll

Öppna **Mer** i appen:

| Ska visa | Var |
|---|---|
| Uppdateringar: *Version 1.1.x – senaste* | Mer → Uppdateringar |
| Bluetooth: *Aktiv, synkar automatiskt* | Mer → Bluetooth |
| Loggning *Aktiv*, GPS *N satelliter*, GPS-mottagare `/dev/gps0` | Mer → Bilenhet |
| Appens version, t.ex. *1.1.4 · Android-app* | Mer → Om appen |

<p align="center"><img src="images/mer.png" width="270" alt="Mer: uppdateringar och Bluetooth"></p>

Kör en kort tur. Efter att bilen stått still i 5 minuter eller stängts av syns resan under **Resor**.
Gå sedan till **Mer → Fordon och förare** och fyll i registreringsnummer, fordon och förare.

Fungerar något inte: se **[Felsökning](felsokning.md)**.
