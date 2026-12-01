# Felsökning

Kommandona körs på bilenheten (Raspberry Pi) via SSH.

| Symptom | Gå till |
|---|---|
| "GPS-mottagare hittas inte" eller "Söker satelliter" länge | [GPS-mottagaren hittas inte](#gps-mottagaren-hittas-inte) |
| Inga resor registreras fast GPS:en fungerar | [Inga resor registreras](#inga-resor-registreras) |
| Appen hittar inte bilenheten | [Appen hittar inte bilenheten](#appen-hittar-inte-bilenheten) |
| "Bilenhetens certifikat har ändrats" | [Certifikatet har ändrats](#certifikatet-har-ändrats) |
| Bluetooth fungerar inte eller ingen bakgrundssynk | [Bluetooth](#bluetooth) |
| Uppdateringar eller Bluetooth saknas i appen | [Fel version av appen](#fel-version-av-appen) |
| Uppdateringen av bilenheten misslyckas | [Uppdatering misslyckas](#uppdatering-misslyckas) |
| "Fel lösenord" eller du vill byta lösenord | [Lösenord](#lösenord) |

---

## GPS-mottagaren hittas inte

Kör felsökningen. Den kontrollerar USB, serieportar, gpsd och ModemManager och om det finns position, och skriver
vad som är fel:

```bash
sudo korjournal-admin gps-status
```

| Slutsats | Gör så här |
|---|---|
| *Pi:n hittar ingen USB-GPS* | Kontrollera kabeln, prova en annan USB-port eller en USB-förlängning |
| *ModemManager är igång* | `sudo systemctl disable --now ModemManager && sudo systemctl mask ModemManager`, dra sedan ur och sätt i GPS:en |
| *gpsd läser inte mottagaren* | `sudo gpsdctl add /dev/gps0`, eller uppdatera bilenheten från appen |
| *Fungerar men har ingen position* | Placera GPS:en med fri sikt mot himlen. Första gången kan ta upp till 15 minuter |

Installationen ser själv till att GPS:en hittas efter ur- och isättning. En udev-regel ger den det fasta namnet
`/dev/gps0` och håller ModemManager borta, och `korjournal-gpswatch` kontrollerar varje minut att gpsd läser från
den. Kör du en äldre installation: uppdatera bilenheten (**Mer → Uppdateringar**).

## GPS:en tar lång tid på sig

**Mer → Bilenheten → Tid till GPS-fix** visar senaste starten. `sudo korjournal-admin gps-status` visar de fem
senaste, och om GPS-hjälpen användes.

| Problem | Gör så här |
|---|---|
| Flera minuter varje gång | Placera GPS:en med fri sikt (obelagt fält i vindrutan vid backspegeln eller hatthyllan). Använd en svart USB 2-port, inte de blå USB 3-portarna |
| Aldrig *med GPS-hjälp* | Hjälpen kräver pålitlig tid: öppna appen (eller låt bakgrundssynken via Bluetooth vara på) när du startar bilen, eller montera en klockmodul ([Hårdvara](hardware.md#snabbare-gps-fix)) |
| *Sparad GPS-hjälp: ingen ännu* | Sparas under körning med fix; kör en stund och kontrollera igen |

Loggar: `journalctl -u korjournal-gps-assist-restore -u korjournal-gps-assist-save`

## Inga resor registreras

En resa **börjar** när bilen kört över 7 km/h i 10 sekunder eller flyttat sig mer än 100 m. Den **slutar** när bilen
stått still i 5 minuter med motorn igång, eller när strömmen bryts och bilen sedan står still längre än 5 minuter.
Resan syns alltså i appen först efter att den avslutats.

Följ loggningen medan du kör:

```bash
journalctl -u korjournal-logger -f
```

Under *Mer → Bilenhet* ska *GPS-punkter* öka när bilen är igång.

## Appen hittar inte bilenheten

- Är **surfzonen på** och **bilen igång**? Bilenheten behöver 30–60 sekunder efter start.
- Syns `korjournal` bland **anslutna enheter** i surfzonen? Om inte: kontrollera surfzonens namn och lösenord på Pi:n:
  ```bash
  sudo nmcli -g 802-11-wireless.ssid connection show korjournal-hotspot
  ```
  Rätta vid behov enligt [Installation](installation.md#1-bilenheten).
- Välj **2,4 GHz** för surfzonen. Alla Pi-modeller ser inte 5 GHz-nät.
- Ange adressen manuellt i appen, *Ange adress manuellt*. Den står bland anslutna enheter i surfzonen.
- Hittar bilenheten inte surfzonen inom 90 sekunder startar den ett eget Wi-Fi, **Korjournal**, med adressen
  `10.42.0.1`. Lösenordet finns i `/etc/korjournal/ap-password.txt`.
- Med Bluetooth-synk aktiverad används Bluetooth automatiskt när surfzonen inte når fram.

## Certifikatet har ändrats

Appen litar bara på den bilenhet den parkopplats med. Har Pi:n installerats om med nya certifikat säger appen till:
tryck **Parkoppla igen**. Jämför gärna säkerhetskoden med:

```bash
sudo korjournal-admin fingerprint
```

## Bluetooth

Öppna **Mer → Bluetooth** och tryck **Testa**.

| Problem | Gör så här |
|---|---|
| "Bluetooth-behörighet nekades" | Android-inställningar → Appar → Körjournal → Behörigheter → *Enheter i närheten* → Tillåt |
| Testet misslyckas | Bilen igång och Bluetooth på i telefonen? Kontrollera bilenheten med `sudo korjournal-admin ble-status` |
| Ingen bakgrundssynk eller notis | Kräver Android 12+. *Automatisk synk i bakgrunden* ska vara *På*, annars tryck *Koppla för bakgrundssynk*. Tillåt notiser för Körjournal |
| Allt annat | Tryck *Stäng av* och aktivera igen med surfzonen på |

Loggar på bilenheten:

```bash
journalctl -u korjournal-ble -f
```

## Internet via Bluetooth

Kontrollera på bilenheten:

```bash
sudo korjournal-admin bt-status
```

| Problem | Gör så här |
|---|---|
| "Korjournal" syns inte bland Bluetooth-enheter | Tryck *Koppla ihop* i appen igen, bilenheten är bara synlig i två minuter. Uppdatera listan i telefonen |
| Ihopkopplad men bilenheten får inget internet | Slå på *Bluetooth-internetdelning* i telefonen, den stängs ofta av vid omstart. Bilenheten försöker ansluta var 30:e sekund |
| Fungerade förut men inte nu | Glöm telefonen i appen (papperskorgen), ta bort "Korjournal" under Bluetooth i telefonen och koppla ihop igen |
| `bt-status` visar ingen nätstatus | `systemctl status korjournal-netwatch` – tjänsten måste vara igång (installeras utan `--no-net`) |

Loggar:

```bash
journalctl -u korjournal-netwatch -u korjournal-ble -f
```

## Fel version av appen

Längst ner på inloggningssidan och under **Mer → Om appen** står appens version, till exempel `1.1.4 (7640b76) ·
Android-app`. Är den äldre än [senaste versionen](https://github.com/Lajnus15/bil/releases/latest) kör telefonen
fortfarande den gamla appen, ofta för att Chrome sparade den nya filen som `korjournal (1).apk`:

1. Öppna **Filer → Nedladdningar** och ta bort alla `korjournal*.apk`.
2. Ladda ner `korjournal.apk` igen och öppna den.
3. Kontrollera versionen igen.

## Uppdatering misslyckas

- Bilenheten hämtar uppdateringen via **telefonens surfzon**. Kontrollera att telefonen har mobildata.
- Står det att bilenheten inte når GitHub, eller är telefonen ansluten till Pi:ns egna Wi-Fi: tryck **Skicka
  uppdateringen från telefonen**.
- Misslyckas installationen återställs föregående version automatiskt. Detaljer:
  ```bash
  cat /var/lib/korjournal/update/status.json
  ```
- Uppdatera manuellt:
  ```bash
  sudo korjournal-update
  ```

## Lösenord

Byt lösenord till appen och starta om API-tjänsten:

```bash
sudo korjournal-admin set-password
```

```bash
sudo systemctl restart korjournal-api
```

Logga ut alla telefoner:

```bash
sudo -u korjournal korjournal-admin revoke-tokens
```
