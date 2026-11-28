# Drift och funktion

## Tjänster

| Tjänst | Funktion |
|---|---|
| `korjournal-check` | Integritetskontroll vid start; återställer från backup vid korruption |
| `korjournal-logger` | Läser gpsd, detekterar resor, skriver till SQLite |
| `korjournal-api` | HTTPS-API och app på port 443 |
| `korjournal-backup.timer` | Backup 5 min efter start och sedan varannan körtimme |
| `korjournal-power` | Tändningsövervakning (endast om `ignition_gpio` är satt) |
| `korjournal-netwatch` | Surfzon, annars egen åtkomstpunkt |

Loggar: `journalctl -u korjournal-logger -f`. Status: `cat /run/korjournal/status.json`.

## Resedetektering

* **Start**: hastighet > 7 km/h i 10 s, eller förflyttning > 100 m från parkeringspositionen. Starttid och
  startpunkt = sista stillastående position.
* **Kort stopp** (motorn igång, < 5 min): samma resa.
* **Stopp > 5 min** med motorn igång: resan avslutas vid tidpunkten då bilen stannade.
* **Tändning av** (Pi:n strömlös): resan avslutas vid nästa start om bilen stått still längre än 5 min, annars fortsätter den.
* **GPS-bortfall** (tunnel, garage): sträckan överbryggas (markeras som "utan GPS-täckning") om bortfallet är kort,
  eller om bilen förflyttat sig med rimlig hastighet.
* **Brus**: fixar med dålig noggrannhet (HDOP > 6) och orimliga hopp kastas; GPS-drift när bilen står still ger ingen sträcka.

Trösklarna kan ändras under `[trip]` i `/etc/korjournal/config.toml`.

## Data och spårbarhet

* `gps_points` – rådata (tid, position, hastighet, noggrannhet). Kan aldrig ändras eller tas bort.
* `trips` – systemets registrerade resor. Låses när de avslutas.
* `trip_details` – användarens kompletteringar (klassificering, syfte, kund, mätarställning, korrigeringar).
* `audit_log` – varje manuell ändring: tid, fält, gammalt/nytt värde, orsak, enhet. Kan inte ändras.
* Korrigerad körsträcka eller adress ersätter aldrig GPS-värdet – båda visas och rapporten markerar korrigeringar.

## Mätarställning

Anges manuellt (årets början/slut, per resa, övriga avläsningar). Saknas mätarställning för en resa beräknas
den från senast kända värde + körsträcka och markeras med `*` i rapporten. GPS-sträckan används aldrig som
officiell mätarställning; *Mätare*-sidan jämför de två.

## Synkronisering

Appen lagrar resor och ändringar i telefonens IndexedDB. Varje ändring har ett unikt id (idempotent) och en
basrevision. Ändras samma fält på två ställen markeras konflikten i appen (*Inställningar → Behöver åtgärdas*)
där användaren väljer vilken version som gäller. Ändringar i olika fält slås ihop automatiskt.

## Säkerhetskopior

* `/var/lib/korjournal/backups/` – 14 senaste + en per månad i 24 månader. Valfri extra kopia till USB (`secondary_backup_dir`).
* Fullständig export (databas + JSON + SHA-256-kontrollsummor): appen → *Inställningar* → *Ladda ner fullständig säkerhetskopia*.
  Spara exporten regelbundet utanför bilen (t.ex. en gång i månaden och vid årsskiftet).
* Manuellt: `sudo -u korjournal korjournal-backup backup`, lista: `korjournal-backup list`.

## Administration

```bash
sudo korjournal-admin set-password      # byt lösenord (starta om korjournal-api efteråt)
```

```bash
sudo -u korjournal korjournal-admin revoke-tokens   # logga ut alla telefoner
```

Certifikatet för `korjournal.local` gäller i 825 dagar. Förnya med
`sudo ./deploy/scripts/gen-certs.sh` (CA:n behålls, telefonen behöver inte uppdateras) och starta om `korjournal-api`.
