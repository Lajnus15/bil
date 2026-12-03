# Servern på Proxmox

Servern är körjournalens lager. Telefonen skickar sina GPS-punkter hit, servern räknar ut resorna, och appen och
webbläsaren läser och ändrar körjournalen här.

- Appen synkar mot servern **varifrån som helst** via mobildata.
- Du kan hantera resor och rapporter i **webbläsaren på datorn**.
- Servern tar en säkerhetskopia varje natt.

```mermaid
flowchart LR
    TEL["Telefonen<br/>(loggar med beacon + GPS)"] -- "GPS-punkter" --> S[("Server")]
    APP["App"] <-- "resor, ändringar" --> S
    WEB["Webbläsare"] --> S
```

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

Appen behöver en **HTTPS-adress** med ett giltigt certifikat.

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
> - **Lägg inte Cloudflare Access (inloggningssidan i Zero Trust) framför adressen.** Appen kan inte logga in
>   där. Körjournalen har egen inloggning med lösenord och inloggningsspärr. Vill du ändå använda Access för
>   webbläsaren: lägg en *Bypass*-regel för sökvägen `/api/*`.
> - **Bot Fight Mode / "Super Bot Fight Mode"** kan stoppa telefonens uppladdning i bakgrunden. Stängs anrop av,
>   tillåt sökvägen `/api/*` i en WAF-regel eller stäng av bot-skyddet för hostnamnet.
> - Cloudflare cachar inte API-svaren. Lägg ändå gärna en *Cache Rule* med *Bypass cache* för hostnamnet om du har
>   egna cache-regler för hela domänen.

Servern spärrar inloggning efter 10 felaktiga försök per besökare, eller 50 totalt, under en kvart. Bakom Cloudflare
används besökarens riktiga adress (`CF-Connecting-IP`).

### Andra sätt

- **Tailscale Funnel:** kör `tailscale funnel --bg 8080` i containern. Ingen domän behövs.
- **Omvänd proxy** med egen domän (Nginx Proxy Manager, Caddy, Traefik) mot `http://<containerns-ip>:8080`, med
  `--lan`.

## 3. Logga in i appen och koppla beaconen

Installera appen från [Releases](https://github.com/Lajnus15/bil/releases/latest), skriv serverns adress och
lösenordet och tryck **Logga in**. Koppla sedan beaconen i bilen under **Mer → Beacon i bilen**, se
[telefon.md](telefon.md).

### Börja med en kopia av en tidigare körjournal

Har du en **Fullständig säkerhetskopia** (zip-fil) från en tidigare körjournal kan du fylla en tom server med den:
öppna serverns adress i webbläsaren och logga in. Under **Mer** finns kortet **Importera körjournal** så länge
servern är tom. Resor, platser, mätarställningar och ändringslogg följer med; inloggningar gör det inte. Via
Cloudflare får filen vara högst 100 MB, vilket räcker för flera år.

## Webbgränssnitt

Öppna serverns adress i webbläsaren på datorn och logga in med samma lösenord. Hela körjournalen finns där:
resor, karta, mätare, rapporter och platser.

## Felsökning

| Problem | Gör så här |
|---|---|
| Appen når inte servern | Kontrollera att `https://<adress>/api/health` svarar utifrån, t.ex. från telefonen utan wifi |
| Telefonens uppladdning får 403 från Cloudflare | Bot-skydd eller Access stoppar den – se rutan under *Cloudflare Tunnel* |
| Loggar | `journalctl -u korjournal-server` |
