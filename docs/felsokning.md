# Felsökning

- [Inga resor loggas](#inga-resor-loggas)
- [Resor blir fel](#resor-blir-fel)
- [Appen når inte servern](#appen-når-inte-servern)
- [Fel version av appen](#fel-version-av-appen)
- [Uppdatering av servern misslyckas](#uppdatering-av-servern-misslyckas)
- [Lösenord](#lösenord)

## Inga resor loggas

1. Står det *Loggningen kan ha stannat* på översikten? Tryck på raderna där; de öppnar rätt inställning.
1. Öppna **Mer → Beacon i bilen**. Alla rader ska vara gröna, särskilt *Plats när appen är stängd* (**Tillåt
   alltid**) och *Batterioptimering*.
2. Samsung, Xiaomi, Huawei med flera har egna batterisparlägen. Sätt Körjournal som *Aldrig vilande* eller *Utan
   begränsningar* i telefonens batteriinställningar.
3. Syns *Punkter väntar på nät*? Då har telefonen inte nått servern än. Tryck på raden för att försöka direkt.
4. Syns beaconen inte när du kopplar den: väck den genom att hålla knappen intryckt en sekund, eller byt batteri.

Mer i [telefon.md](telefon.md#felsökning).

## Resor blir fel

| Problem | Orsak och åtgärd |
|---|---|
| Resan börjar för tidigt eller slutar för sent | Beaconen syns för långt från bilen. Sänk sändstyrkan, se [telefon.md](telefon.md#ställ-in-beaconen-minew-mbm02) |
| Promenad efter parkering hamnar i resan | Samma orsak |
| En resa delades vid ett kort stopp | Stoppet var längre än 5 minuter. Slå ihop resorna i appen |
| Rutten har en rak, streckad bit | GPS:en tappade kontakten (tunnel, garage). Sträckan räknas fågelvägen |

## Appen når inte servern

- Kontrollera att `https://<din-adress>/api/health` svarar med `"role":"server"` från en telefon utan wifi.
- Står det *Fel lösenord* eller loggas appen ut: logga in igen. Har någon kört `korjournal-admin revoke-tokens`
  loggas alla enheter ut.
- Bakom Cloudflare: lägg inte Cloudflare Access framför adressen, se [server.md](server.md#2-nå-servern-utifrån-med-https).

## Fel version av appen

Under **Mer → Om körjournalen** står appens version, till exempel `1.1.31 (7640b76) · Android-app`. Är den äldre än
[senaste versionen](https://github.com/Lajnus15/bil/releases/latest) kör telefonen fortfarande den gamla appen,
ofta för att Chrome sparade den nya filen som `korjournal (1).apk`:

1. Öppna **Filer → Nedladdningar** och ta bort alla `korjournal*.apk`.
2. Ladda ner `korjournal.apk` igen och öppna den.
3. Kontrollera versionen igen.

## Uppdatering av servern misslyckas

Detaljer finns i:

```bash
cat /var/lib/korjournal/update/status.json
```

```bash
journalctl -u korjournal-server-update
```

Uppdatera manuellt i containern:

```bash
bash /opt/korjournal/install-lxc.sh --update
```

## Lösenord

Byt lösenord och starta om servern:

```bash
korjournal-admin set-password
```

```bash
systemctl restart korjournal-server
```

Logga ut alla enheter:

```bash
sudo -u korjournal korjournal-admin revoke-tokens
```
