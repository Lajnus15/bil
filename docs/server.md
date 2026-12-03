# Server (huvudlager) på Proxmox

Med en egen server blir den **körjournalens huvudlager**:

- Appen synkar mot servern **varifrån som helst** via mobildata, t.ex. på kontoret.
- Allt finns kvar även om bilenheten eller dess minneskort går sönder.
- Du kan hantera resor och rapporter i **webbläsaren på datorn**.
- Bilenheten fortsätter att logga som vanligt och **buffrar allt** när den saknar nät. När den har internet, via
  surfzonen eller Bluetooth-internetdelningen, laddar den upp nya resor och hämtar dina ändringar.

```mermaid
flowchart LR
    PI["Bilenhet<br/>(loggar, buffrar)"] -- "rådata ↑<br/>uppgifter ↓" --> S[("Server<br/>huvudlager")]
    APP["App"] -- "mobildata<br/>(först)" --> S
    APP -. "Bluetooth / surfzon<br/>(om servern inte nås)" .-> PI
    WEB["Webbläsare"] --> S
```

## Vad som ligger var

| Data | Skapas på | Flyttas |
|---|---|---|
| GPS-punkter, resor, starter | Bilenheten | Upp till servern när bilenheten har nät (idempotent, inget dubbleras) |
| Klassning, syfte, platser, mätare, fordon, sammanslagningar | Appen | Till servern. En kopia hämtas till bilenheten, så att Bluetooth-synk och platsmatchning stämmer |
| Ändringar gjorda direkt mot bilenheten (ingen mobildata) | Bilenheten | Skickas vidare till servern med samma id och tillämpas en gång |
| Ändringslogg | Servern | Den gällande loggen |

Ändras samma uppgift både via servern och via bilenheten innan de hunnit synka **vinner servern**. Ändringen via
bilenheten syns då i `korjournal-admin server-status` som avvisad.

## 1. Installera servern

Skapa en **Debian 12-LXC** i Proxmox: 1 kärna, 512 MB RAM och 4–8 GB disk räcker. Kör sedan som root i
containern:

```bash
curl -fsSL https://raw.githubusercontent.com/Lajnus15/bil/main/deploy/server/install-lxc.sh | bash -s -- --lan
```

`--lan` gör att servern svarar i hemnätet, så att cloudflared i en annan container eller på Proxmox-värden når den
(se steg 2). Utan `--lan` svarar den bara inne i containern.

Skriptet hämtar senaste versionen och frågar efter ett **lösenord**. Det används i appen och i webbläsaren. Servern
lyssnar på port `8080` och gör en säkerhetskopia varje natt i `/var/lib/korjournal/backups`. Lägg gärna även
till containern i Proxmox schemalagda backup.

**Uppdatera** i webbläsaren: logga in, gå till **Mer → Uppdatering** och tryck **Uppdatera servern**. Servern
hämtar den nya versionen från GitHub och kontrollerar den, installerar den och startar om. Sidan laddas om när den
är klar, vilket tar någon minut. Samma sak från kommandoraden i containern:

```bash
bash /opt/korjournal/install-lxc.sh --update
```

Knappen finns från version 1.1.26. Kör kommandot ovan en gång om servern har en äldre version (med skriptet du
installerade med). I Docker finns ingen knapp; uppdatera med `docker compose pull && docker compose up -d`.

<details>
<summary>Docker i stället för LXC</summary>

```bash
git clone https://github.com/Lajnus15/bil && cd bil/deploy/server
KORJOURNAL_PASSWORD='ditt lösenord' docker compose up -d --build
```

Data och konfiguration ligger i volymen `korjournal-data`. Servern svarar på `127.0.0.1:8080`. Ändra till
`"8080:8080"` under `ports` i `docker-compose.yml` om cloudflared körs någon annanstans i hemnätet.
</details>

## 2. Nå servern utifrån med HTTPS

Appen och bilenheten behöver en **HTTPS-adress** med ett giltigt certifikat.

### Cloudflare Tunnel (cloudflared)

Om cloudflared redan körs på Proxmox, i en egen container eller på värden:

1. Servern ska lyssna i hemnätet (installerad med `--lan` enligt steg 1) och svara på
   `http://<containerns-ip>:8080`. Har du installerat utan `--lan`, ändra
   `api_host = "0.0.0.0"` i `/etc/korjournal/config.toml` och kör `systemctl restart korjournal-server`.
2. Lägg till ett **Public Hostname** för tunneln i Cloudflare Zero Trust (*Networks → Tunnels → din tunnel*):
   - **Subdomain/Domain:** t.ex. `korjournal.dindoman.se`
   - **Service:** `HTTP` → `<containerns-ip>:8080`

   Kör du cloudflared med en konfigurationsfil blir det motsvarande:

   ```yaml
   ingress:
     - hostname: korjournal.dindoman.se
       service: http://<containerns-ip>:8080
     - service: http_status:404
   ```

3. Kontrollera från en dator utanför hemnätet att `https://korjournal.dindoman.se/api/health` svarar med
   `"role":"server"`.

> [!IMPORTANT]
> - **Lägg inte Cloudflare Access (inloggningssidan i Zero Trust) framför adressen.** Appen och bilenheten kan inte
>   logga in där. Körjournalen har egen inloggning med lösenord och inloggningsspärr. Vill du ändå använda Access för
>   webbläsaren: lägg en *Bypass*-regel för sökvägen `/api/*`.
> - **Bot Fight Mode / "Super Bot Fight Mode"** kan stoppa bilenheten. Den skickar användaragenten
>   `Korjournal-bilenhet`. Stängs anrop av, tillåt den i en WAF-regel eller stäng av bot-skyddet för hostnamnet.
> - Cloudflare cachar inte API-svaren. Lägg ändå gärna en *Cache Rule* med *Bypass cache* för hostnamnet om du har
>   egna cache-regler för hela domänen.

Servern spärrar inloggning efter 10 felaktiga försök per besökare, eller 50 totalt, under en kvart. Bakom Cloudflare
används besökarens riktiga adress (`CF-Connecting-IP`).

### Andra sätt

- **Tailscale Funnel:** kör `tailscale funnel --bg 8080` i containern. Ingen domän behövs.
- **Omvänd proxy** med egen domän (Nginx Proxy Manager, Caddy, Traefik) mot `http://<containerns-ip>:8080`, med
  `--lan`.

## 3. Koppla bilenheten till servern

På bilenheten, när den har internet:

```bash
sudo korjournal-admin server-pair https://korjournal.dindoman.se
```

```bash
sudo systemctl restart korjournal-api korjournal-uplink
```

Första gången laddas **hela körjournalen** upp till den tomma servern: resor, GPS-punkter, uppgifter och
ändringsloggen. Det tar några minuter. Sedan synkar bilenheten var 15:e sekund när den har nät. Kontrollera
med:

```bash
sudo korjournal-admin server-status
```

**Gör steg 3 innan du kopplar appen** (steg 4). Annars är servern tom en stund, och appen visar då inga platser,
mätarställningar eller ändringslogg tills bilenheten laddat upp. Ingen data försvinner, men det kan se ut så.

### Alternativ: börja med en kopia (utan bilenheten)

Når bilenheten inte internet än kan du fylla servern från en säkerhetskopia:

1. I appen, när telefonen har kontakt med bilen: gå till **Mer → Bilenheten → Fullständig säkerhetskopia** och
   spara zip-filen. Kopian kommer från bilenheten, så telefonens egen kopia räcker inte, eftersom GPS-punkterna
   saknas där.
2. Öppna serverns adress i webbläsaren och logga in. Under **Mer** finns kortet **Importera körjournal** så
   länge servern är tom. Välj zip-filen där.
3. Koppla appen (steg 4) och bilenheten (steg 3) när det passar.

Allt behåller sina id:n. När bilenheten kopplas senare laddar den därför bara upp det som tillkommit sedan
kopian togs, utan dubbletter. Inloggningar och Bluetooth-nycklar följer inte med kopian. Via Cloudflare får
filen vara högst 100 MB. Det räcker för flera år; en körjournal med 1 200 resor ger cirka 40 MB.

## 4. Koppla appen

Gå till **Mer → Server**, skriv adress och lösenord och tryck **Anslut**. Anslutningsrutan uppe till höger visar
**Server** när appen synkar via servern. Nås servern inte faller appen automatiskt tillbaka på bilenheten via
surfzon eller Bluetooth.

Funktioner som gäller själva bilenheten fungerar bara när appen har kontakt med den: uppdateringar,
Bluetooth-inställningar och GPS-frekvens.

## Utan bilenhet: telefonen loggar

Servern kan även ta emot körningar direkt från telefonen. Då ligger en Bluetooth-beacon i bilen, och telefonen
använder sin egen GPS. Servern räknar ut resorna med samma logik som bilenheten. Läs mer i
[telefonen som loggare](telefon.md).

## Webbgränssnitt

Öppna serverns adress i webbläsaren på datorn och logga in med samma lösenord. Hela körjournalen finns där:
resor, karta, mätare, rapporter och platser.

## Felsökning

| Problem | Gör så här |
|---|---|
| `server-pair` når inte servern | Har bilenheten internet? Testa `curl https://<adress>/api/health` |
| Appen visar inte **Server** | Kontrollera adressen under *Mer → Server* och att `https://<adress>/api/health` svarar utifrån |
| Bilenheten får 403 från Cloudflare | Bot-skydd eller Access stoppar den – se rutan under *Cloudflare Tunnel* |
| Ändring avvisad (`server-status`) | Någon ändrade samma uppgift via servern. Serverns värde gäller, ändra igen i appen om det behövs |
| Loggar | Servern: `journalctl -u korjournal-server`. Bilenheten: `journalctl -u korjournal-uplink` |
