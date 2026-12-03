# Utveckling

## Servern (Python)

```bash
python3 -m venv .venv
```

```bash
.venv/bin/pip install -e 'server[test]'
```

```bash
.venv/bin/pytest server
```

Testerna täcker:
- resedetekteringen med syntetiska GPS-spår,
- telefonens uppladdning (idempotens, offline, omstart av servern, stopp och promenader),
- API, ändringslogg, konflikter och sammanslagning,
- synk, rapporter, säkerhetskopior och import,
- uppdateringen av servern.

Android-logiken för när telefonen loggar (`DriveLogic`) testas med JUnit i `app/android`.

## Köra lokalt med demodata

```bash
mkdir -p dev && printf 'db_path="dev/k.db"\nbackup_dir="dev/backups"\nstatic_dir="app/dist"\n' > dev/config.toml
```

```bash
export KORJOURNAL_CONFIG=$PWD/dev/config.toml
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
.venv/bin/korjournal-api --port 8080
```

Öppna http://localhost:8080.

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

En push till `main` som ändrar `app/`, `server/` eller `deploy/` kör [`release.yml`](../.github/workflows/release.yml):

1. pytest för servern,
2. bygge av webbappen och `cap sync`,
3. JUnit och Gradle-bygge av APK:n (signerad),
4. serverns versionspaket och provinstallation i en ren miljö,
5. `version.json` och publicering till releasen `android-latest`.

Versionen blir `1.1.<körningsnummer>` och `versionCode` blir `1000 + körningsnummer`.

### Signering

APK:n signeras med `app/android/korjournal-sideload.keystore`, som är incheckad så att uppdateringar alltid kan
installeras ovanpå varandra.

> [!WARNING]
> Repot är publikt, så vem som helst kan signera en APK med den nyckeln. Vill du använda en egen, hemlig nyckel:
> lägg in `ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS` och `ANDROID_KEY_PASSWORD`
> som hemligheter i repot. Appen måste då avinstalleras en gång innan versionen med den nya nyckeln kan installeras.
