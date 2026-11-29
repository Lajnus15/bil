# Utveckling

## Bilenheten (Python)

```bash
python3 -m venv .venv
```

```bash
.venv/bin/pip install -e 'pi[test,ble]'
```

```bash
.venv/bin/pytest pi
```

Testerna täcker:
- resedetekteringen med syntetiska GPS-spår,
- strömavbrott,
- API, ändringslogg, konflikter och idempotens,
- synk,
- rapporter,
- säkerhetskopior,
- Bluetooth-kodeken med testvektorer som delas med Java,
- BLE-anrop mot riktiga API:t,
- uppdateraren.

## Köra lokalt med demodata

```bash
export KORJOURNAL_CONFIG=$PWD/dev/config.toml KORJOURNAL_DB=$PWD/dev/k.db KORJOURNAL_BACKUP_DIR=$PWD/dev/backups KORJOURNAL_STATUS=$PWD/dev/status.json KORJOURNAL_STATIC=$PWD/app/dist
```

```bash
.venv/bin/korjournal-admin demo --days 30 --classify
```

```bash
.venv/bin/korjournal-admin set-password --password demo123
```

```bash
(cd app && npm install && npm run build)
```

```bash
.venv/bin/korjournal-api --no-tls --port 8080
```

Öppna http://localhost:8080. GPS-spår kan spelas upp från fil (gpsd-JSON, en TPV per rad):

```bash
.venv/bin/korjournal-logger --replay spår.jsonl
```

## Appen

```bash
cd app && npm install
```

```bash
npm run dev
```

`npm run dev` startar Vite med proxy till API:t på port 8080. `npm run build` typkontrollerar och bygger till
`app/dist`.

Android-projektet ligger i `app/android` (Capacitor). Utan Android SDK lokalt byggs APK:n av GitHub Actions. Med SDK:

```bash
cd app && npx cap sync android && cd android && ./gradlew testReleaseUnitTest assembleRelease
```

## Release

En push till `main` som ändrar `app/`, `pi/` eller `deploy/` kör [`release.yml`](../.github/workflows/release.yml):

1. pytest för bilenheten,
2. bygge av webbappen och `cap sync`,
3. JUnit och Gradle-bygge av APK:n (signerad),
4. versionspaket för bilenheten och provinstallation i en ren miljö,
5. `version.json` och publicering till releasen `android-latest`.

Versionen blir `1.1.<körningsnummer>` och `versionCode` blir `1000 + körningsnummer`.

### Signering

APK:n signeras med `app/android/korjournal-sideload.keystore`, som är incheckad så att uppdateringar alltid kan
installeras ovanpå varandra.

> [!WARNING]
> Repot är publikt, så vem som helst kan signera en APK med den nyckeln. Vill du använda en egen, hemlig nyckel:
> lägg in `ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS` och `ANDROID_KEY_PASSWORD`
> som hemligheter i repot. Appen måste då avinstalleras en gång innan versionen med den nya nyckeln kan installeras.
