#!/bin/bash
# Körjournal – server (huvudlager) i en Debian 12-LXC på Proxmox.
#
#   Installation:  curl -fsSL https://raw.githubusercontent.com/Lajnus15/bil/main/deploy/server/install-lxc.sh | sudo bash
#   Uppdatering:   sudo bash install-lxc.sh --update  (eller knappen under Mer i webbgränssnittet)
#
# Servern lyssnar på 127.0.0.1:8080 (HTTP). Med --lan lyssnar den i hemnätet, t.ex. för cloudflared i en
# annan container (Cloudflare Tunnel ger HTTPS utåt). Se docs/server.md.
set -euo pipefail

UPDATE=0
LISTEN=127.0.0.1
REPO=Lajnus15/bil
while [ $# -gt 0 ]; do
  case "$1" in
    --update) UPDATE=1 ;;
    --lan) LISTEN=0.0.0.0 ;;
    *) echo "Okänd flagga: $1"; exit 1 ;;
  esac
  shift
done
[ "$(id -u)" = 0 ] || { echo "Kör med sudo"; exit 1; }
PREFIX=/opt/korjournal
CONF=/etc/korjournal/config.toml

echo "== Paket"
apt-get update -qq
apt-get install -y -qq python3 python3-venv python3-pip curl ca-certificates sqlite3 >/dev/null

echo "== Hämtar senaste versionen"
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
curl -fsSL "https://github.com/$REPO/releases/download/android-latest/version.json" -o "$TMP/version.json"
URL=$(python3 -c 'import json,sys;print(json.load(open(sys.argv[1]))["pi"]["url"])' "$TMP/version.json")
SHA=$(python3 -c 'import json,sys;print(json.load(open(sys.argv[1]))["pi"]["sha256"])' "$TMP/version.json")
curl -fsSL "$URL" -o "$TMP/bundle.tar.gz"
echo "$SHA  $TMP/bundle.tar.gz" | sha256sum -c --quiet
mkdir -p "$TMP/b" && tar -xzf "$TMP/bundle.tar.gz" -C "$TMP/b"
VERSION=$(cat "$TMP/b/VERSION")
echo "Körjournal $VERSION ($([ $UPDATE = 1 ] && echo uppdatering || echo installation))"

echo "== Användare och kataloger"
id korjournal >/dev/null 2>&1 || useradd --system --home /var/lib/korjournal --shell /usr/sbin/nologin korjournal
install -d -o korjournal -g korjournal -m 750 /var/lib/korjournal /var/lib/korjournal/backups /var/lib/korjournal/update
install -d -m 755 /etc/korjournal "$PREFIX"
install -m 644 "$TMP/b/deploy/systemd/korjournal.tmpfiles" /etc/tmpfiles.d/korjournal.conf
systemd-tmpfiles --create /etc/tmpfiles.d/korjournal.conf

echo "== Python-paket"
[ -d "$PREFIX/venv" ] || python3 -m venv "$PREFIX/venv"
"$PREFIX/venv/bin/pip" install --quiet --upgrade pip
"$PREFIX/venv/bin/pip" install --quiet --upgrade --force-reinstall --no-deps "$TMP"/b/wheels/korjournal-*.whl
"$PREFIX/venv/bin/pip" install --quiet "$(ls "$TMP"/b/wheels/korjournal-*.whl | head -1)"
ln -sf "$PREFIX/venv/bin/korjournal-admin" /usr/local/bin/korjournal-admin
rm -rf "$PREFIX/app.new" && cp -r "$TMP/b/app-dist" "$PREFIX/app.new"
rm -rf "$PREFIX/app" && mv "$PREFIX/app.new" "$PREFIX/app"
echo "$VERSION" > "$PREFIX/VERSION"
# Uppdateringsknappen i webbgränssnittet kör samma skript (via korjournal-server-update.path).
install -m 755 "$TMP/b/deploy/server/install-lxc.sh" "$PREFIX/install-lxc.sh"
install -m 755 "$TMP/b/deploy/server/korjournal-server-update.sh" "$PREFIX/korjournal-server-update.sh"

if [ ! -f "$CONF" ]; then
  echo "== Konfiguration"
  cat > "$CONF" <<CFG
# Körjournal – server (huvudlager). Bilenheten laddar upp hit; appen synkar hit.
role = "server"
api_host = "$LISTEN"
api_port = 8080
static_dir = "$PREFIX/app"
db_path = "/var/lib/korjournal/korjournal.db"
backup_dir = "/var/lib/korjournal/backups"
backup_keep = 30
CFG
fi
chown root:korjournal "$CONF" && chmod 640 "$CONF"

echo "== Tjänster"
install -m 644 "$TMP/b/deploy/server/korjournal-server.service" /etc/systemd/system/
install -m 644 "$TMP/b/deploy/server/korjournal-server-backup.service" /etc/systemd/system/
install -m 644 "$TMP/b/deploy/server/korjournal-server-backup.timer" /etc/systemd/system/
install -m 644 "$TMP/b/deploy/server/korjournal-server-update.path" /etc/systemd/system/
install -m 644 "$TMP/b/deploy/server/korjournal-server-update.service" /etc/systemd/system/
systemctl daemon-reload
sudo -u korjournal "$PREFIX/venv/bin/korjournal-admin" init-db >/dev/null
systemctl enable --now korjournal-server-backup.timer korjournal-server-update.path >/dev/null

if ! grep -q '^password_hash' "$CONF"; then
  echo
  echo "== Lösenord (samma används i appen och i webbläsaren)"
  korjournal-admin set-password </dev/tty
fi
systemctl enable korjournal-server >/dev/null
systemctl restart korjournal-server

echo
echo "Klart – Körjournal $VERSION körs på $LISTEN:8080."
if [ $UPDATE = 0 ]; then
  cat <<'TXT'

Nästa steg (se docs/server.md):
  1. Nå servern med HTTPS utifrån, t.ex. Cloudflare Tunnel (cloudflared): lägg till ett Public Hostname
     som pekar på http://<containerns-ip>:8080 (installera då med --lan). Ingen Cloudflare Access framför.
  2. På bilenheten:   sudo korjournal-admin server-pair https://<din-adress>
  3. I appen:         Mer → Server → adress och lösenord.
TXT
fi
