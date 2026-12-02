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
curl -fsSL https://raw.githubusercontent.com/Lajnus15/bil/main/deploy/server/install-lxc.sh | bash
```

Skriptet hämtar senaste versionen och frågar efter ett **lösenord**. Det används i appen och i webbläsaren. Servern
lyssnar på `127.0.0.1:8080` och gör en säkerhetskopia varje natt i `/var/lib/korjournal/backups`. Lägg gärna även
till containern i Proxmox schemalagda backup.

Uppdatera senare med:

```bash
bash install-lxc.sh --update
```

<details>
<summary>Docker i stället för LXC</summary>

```bash
git clone https://github.com/Lajnus15/bil && cd bil/deploy/server
KORJOURNAL_PASSWORD='ditt lösenord' docker compose up -d --build
```

Data och konfiguration ligger i volymen `korjournal-data`, servern på `127.0.0.1:8080`.
</details>

## 2. Nå servern utifrån med HTTPS

Appen och bilenheten behöver en **HTTPS-adress** med ett giltigt certifikat.

**Tailscale Funnel** (rekommenderas) kräver ingen portöppning i routern och ingen VPN-app i telefonen. TLS avslutas
i din container, så datan lagras bara hos dig.

```bash
curl -fsSL https://tailscale.com/install.sh | sh
```

```bash
tailscale up
```

```bash
tailscale funnel --bg 8080
```

Adressen visas av `tailscale funnel status`, t.ex. `https://korjournal.tail1234.ts.net`. Funnel måste vara
tillåtet för containern i Tailscales administrationspanel. För en LXC krävs också `/dev/net/tun`: i Proxmox väljer
du *Options → Features → TUN* eller motsvarande rader i containerns konfiguration.

**Alternativ:** en Cloudflare Tunnel eller en egen domän med omvänd proxy (Nginx Proxy Manager, Caddy, Traefik)
som pekar på `http://<containerns-ip>:8080`. Installera då med `--lan` så att servern lyssnar på alla adresser.

Servern spärrar inloggning efter 10 felaktiga försök per adress, eller 50 totalt, under en kvart.

## 3. Koppla bilenheten till servern

På bilenheten, när den har internet:

```bash
sudo korjournal-admin server-pair https://korjournal.tail1234.ts.net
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

## 4. Koppla appen

Gå till **Mer → Server**, skriv adress och lösenord och tryck **Anslut**. Anslutningsrutan uppe till höger visar
**Server** när appen synkar via servern. Nås servern inte faller appen automatiskt tillbaka på bilenheten via
surfzon eller Bluetooth.

Funktioner som gäller själva bilenheten fungerar bara när appen har kontakt med den: uppdateringar,
Bluetooth-inställningar och GPS-frekvens.

## Webbgränssnitt

Öppna serverns adress i webbläsaren på datorn och logga in med samma lösenord. Hela körjournalen finns där:
resor, karta, mätare, rapporter och platser.

## Felsökning

| Problem | Gör så här |
|---|---|
| `server-pair` når inte servern | Har bilenheten internet? Testa `curl https://<adress>/api/health` |
| Appen visar inte **Server** | Kontrollera adressen under *Mer → Server* och att Funnel är på (`tailscale funnel status`) |
| Ändring avvisad (`server-status`) | Någon ändrade samma uppgift via servern. Serverns värde gäller, ändra igen i appen om det behövs |
| Loggar | Servern: `journalctl -u korjournal-server`. Bilenheten: `journalctl -u korjournal-uplink` |
