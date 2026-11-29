# Installera appen på Android

Körjournalen är en vanlig Android-app (APK). Den byggs automatiskt av GitHub och laddas ner därifrån.
Appen pratar krypterat med bilenheten (Raspberry Pi) och "parkopplas" med den första gången, så att
inget certifikat behöver installeras i telefonen.

## 1. Anslut Pi:n till telefonens surfzon

* Slå på **Surfzon** (Inställningar → Nätverk och internet → Surfzon och internetdelning). Namn och lösenord
  ska vara samma som angavs till `install.sh` (`--ssid`, `--psk`).
* Starta bilen. Efter ca 30–60 s syns enheten `korjournal` bland anslutna enheter.
* Tips: stäng av "Stäng av surfzon automatiskt" och välj 2,4 GHz om telefonen har det valet.

## 2. Installera appen

1. Öppna **https://github.com/Lajnus15/bil/releases/latest** i telefonens webbläsare
   (logga in på GitHub om repot är privat).
2. Tryck på **korjournal.apk** under *Assets* och öppna filen när den laddats ner.
3. Android frågar om du vill tillåta installation från den här källan (Chrome eller Filer) – välj
   **Inställningar → Tillåt från den här källan**, gå tillbaka och tryck **Installera**.
4. Om Play Protect varnar för en okänd app: välj **Mer information → Installera ändå**. (Appen är inte
   publicerad i Play Butik, därför varningen.)

Framtida uppdateringar görs inifrån appen: *Inställningar → Uppdateringar → Uppdatera appen*. Första gången
frågar Android om Körjournal får installera appar – välj **Tillåt**. Data i appen finns kvar.

### Kontrollera versionen

Öppna appen och titta längst ner på inloggningssidan, eller under **Mer → Om appen**. Där står t.ex.
`1.1.3 (a1b2c3d) · Android-app`. Visas en äldre version eller ingen version alls kör telefonen fortfarande den
gamla appen. Vanligaste orsaken är att Chrome sparade den nya filen som `korjournal (1).apk` och att den gamla
filen öppnades. Gör så här:

1. Öppna **Filer → Nedladdningar** och ta bort alla `korjournal*.apk`.
2. Ladda ner `korjournal.apk` igen från Releases och öppna den.
3. Kontrollera versionen igen.

## 3. Parkoppla med bilenheten (en gång)

1. Se till att surfzonen är på och bilen igång, och öppna appen.
2. Appen söker efter bilenheten och visar en **säkerhetskod**, t.ex. `D22A E3F2 6C69 27F3`.
3. Vill du kontrollera att det är din bilenhet: kör `sudo korjournal-admin fingerprint` på Pi:n – koden
   ska vara densamma.
4. Tryck **Lita på den här bilenheten** och logga in med lösenordet från installationen.

Hittar appen inte bilenheten: vänta en minut efter att bilen startats och tryck *Sök igen*. Det går också
att ange Pi:ns IP-adress under *Ange adress manuellt* (syns i telefonens lista över anslutna enheter i
surfzonen), eller ansluta telefonen till Pi:ns egen Wi-Fi `Korjournal` och ange `10.42.0.1`.

Om Pi:n installeras om (nytt certifikat) säger appen till och du parkopplar igen. Parkopplingen kan också
tas bort under *Inställningar → Parkopplad bilenhet → Koppla från*.

## 4. Bluetooth-synk (rekommenderas)

Direkt efter inloggningen erbjuder appen **Synka via Bluetooth**. Då behöver surfzonen inte vara på i vardagen:

1. Tryck **Aktivera Bluetooth-synk** och tillåt *Enheter i närheten* och *Notiser*.
2. Appen hämtar en krypteringsnyckel från bilenheten (därför måste surfzonen vara på just denna gång) och
   testar Bluetooth-förbindelsen.
3. Android frågar **"Låt Körjournal hantera Korjournal?"** – välj bilenheten och **Tillåt**.

Därefter, med Android 12 eller senare: när du sätter dig i bilen och bilenheten startar känner telefonen av
den – även om appen är stängd – och hämtar nya resor i bakgrunden. Du får en notis, t.ex. *"2 nya resor att
klassificera"*. Dina ändringar skickas till bilen nästa gång appen öppnas i bilen (via Bluetooth eller surfzon).

* Allt via Bluetooth är krypterat (AES-256) med en nyckel som bara appen och bilenheten har.
* Bluetooth är långsammare än surfzonen men räcker gott för dagliga resor. Första synken av ett helt år kan ta
  någon minut – gör den gärna via surfzonen.
* Status, test och avstängning finns under *Inställningar → Bluetooth*.
* Med Android 8–11 synkar appen via Bluetooth när den öppnas (ingen bakgrundssynk).

## Uppdatera bilenheten

*Inställningar → Uppdateringar → Uppdatera bilenheten*. Bilenheten laddar själv ner den nya versionen via
telefonens surfzon (som ger den internet), installerar och startar om – låt bilen vara igång någon minut.
Är telefonen i stället ansluten till Pi:ns egen Wi-Fi (utan internet) visas **Skicka uppdateringen från
telefonen**: appen laddar då ner paketet via mobildata och skickar det till bilenheten.
Misslyckas en uppdatering återställs föregående version automatiskt.

## Webbversionen (valfritt)

Samma app finns som webbapp på `https://korjournal.local`. Den kräver att Pi:ns CA-certifikat
(`/etc/korjournal/tls/ca.crt`) installeras i Android under *Inställningar → sök "CA-certifikat"*.
Android-appen ovan rekommenderas eftersom den inte behöver det.

## Om bilenheten inte går att nå (webbversionen)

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
