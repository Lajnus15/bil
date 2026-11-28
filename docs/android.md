# Installera appen på Android

Appen är en PWA som serveras direkt av Pi:n via HTTPS. Eftersom Pi:n inte finns på internet används en
egen lokal certifikatutfärdare (CA), som installeras en gång på telefonen.

## 1. Anslut Pi:n till telefonens surfzon

* Slå på **Surfzon** (Inställningar → Nätverk → Surfzon och internetdelning). SSID och lösenord ska vara
  samma som angavs till `install.sh` (`--ssid`, `--psk`).
* Starta bilen. Efter ca 30–60 s syns enheten `korjournal` bland anslutna enheter.
* Tips: stäng av "Stäng av surfzon automatiskt" så att den inte slås av när ingen varit ansluten en stund.

## 2. Installera CA-certifikatet (en gång)

1. Hämta certifikatet: öppna `https://korjournal.local/api/ca.crt` i Chrome. Varningen om osäker anslutning är
   väntad just nu (certifikatet är inte installerat ännu) – välj *Avancerat → Fortsätt* och spara filen.
   Alternativt kopiera `/etc/korjournal/tls/ca.crt` från Pi:n till telefonen (USB, `scp` e.d.).
2. Inställningar → Säkerhet och integritet → Fler säkerhetsinställningar → **Kryptering och autentiseringsuppgifter →
   Installera ett certifikat → CA-certifikat** → välj `korjournal-ca.crt`. (Menyernas namn varierar mellan tillverkare;
   sök efter "CA-certifikat" i Inställningar.)
3. Stäng Chrome helt och öppna igen.

## 3. Installera appen

1. Öppna **https://korjournal.local** i Chrome. Hänglåset ska visas utan varning.
2. Logga in med lösenordet från installationen.
3. Chrome-menyn (⋮) → **Installera app** / **Lägg till på startskärmen**.

Appen startar sedan som en vanlig app, även utan anslutning till bilen (visar senast synkade data).

## Om `korjournal.local` inte går att nå

Android löser normalt `.local`-namn (mDNS) i nyare versioner, men inte alla tillverkare/versioner gör det.
Alternativ:

* **Pi:ns egen åtkomstpunkt** – om surfzonen inte hittas inom 90 s startar Pi:n Wi-Fi-nätet `Korjournal`
  (lösenord i `/etc/korjournal/ap-password.txt`). Anslut telefonen till det och öppna **https://10.42.0.1**.
  Android behåller mobildata för internet (kartor/adresser) när Wi-Fi-nätet saknar internet.
  Vill du alltid använda detta läge: sätt `network_mode = "ap"` i `/etc/korjournal/network.conf`.
* Observera att appen installerad från `korjournal.local` och från `10.42.0.1` är två olika appar (olika ursprung)
  med var sin lokal cache – välj ett av sätten och håll dig till det.

## Användning i vardagen

* Inget behöver göras när bilen startas eller under körning.
* Öppna appen när det passar (surfzonen på och bilen igång) – nya resor hämtas och visas under *Översikt*.
* Klassificera resor: **Privatresa** = ett tryck. **Tjänsteresa**: ange syfte, kund, besöksadress och ev. kontaktperson.
* Ändringar som görs utan anslutning sparas i telefonen och skickas automatiskt nästa gång.
* Ange mätarställning vid årets början och slut under *Mätare*.
* Rapporter (PDF/Excel) skapas i telefonen under *Rapporter* och kan sparas eller delas (mejl, Drive …).
  Säkerhetskopia av hela databasen under *Inställningar* (kräver anslutning).

## Utan anslutning till bilen

Telefonen har en komplett kopia av körjournalen – alla år, ändringshistorik, mätarställningar, fordon och
sparade platser. Allt i appen fungerar därför utan att bilen är igång: titta på resor och sammanställningar,
klassificera och komplettera, ange mätarställning och skapa PDF/Excel-rapporter. Översikten visar när datan
senast synkades. Det enda som kräver anslutning är att få in **nya** resor från bilen och den fullständiga
säkerhetskopian. Kartbakgrunden hämtas via mobildata (tidigare visade kartor sparas).

Ändringar gjorda utan anslutning skickas automatiskt nästa gång telefonen når bilen. Rapporter skapade innan
dess innehåller ändå ändringarna (det framgår i rapporten att de inte är synkade ännu).
