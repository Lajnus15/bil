#!/bin/bash
# Installation och uppdatering av Körjournal på Raspberry Pi OS (Bookworm eller senare, 64-bit).
#
# Enklast (laddar ner senaste färdiga version och installerar):
#   curl -fsSL https://raw.githubusercontent.com/Lajnus15/bil/main/deploy/bootstrap.sh | sudo bash -s -- --ssid "Min telefon" --psk "lösenord"
#
# Från en utcheckad kopia av repot eller ett uppackat versionspaket:
#   sudo ./deploy/install.sh --ssid "Min telefon" --psk "surfzonslösenord"
#
# Flaggor:
#   --ssid / --psk     telefonens surfzon (NetworkManager-profil)
#   --ap-psk           lösenord för reservåtkomstpunkten "Korjournal" (standard: slumpas)
#   --no-network       rör inte nätverksinställningarna
#   --skip-build       bygg inte appen (använd befintlig app/dist)
#   --update           uppdatera en befintlig installation: bara programvara, tjänster och app
#                      (inga apt-paket, nätverk, certifikat eller lösenord). Används av korjournal-update.
set -euo pipefail

SSID="" PSK="" AP_PSK="" NO_NET=0 SKIP_BUILD=0 UPDATE=0
while [ $# -gt 0 ]; do
  case "$1" in
    --ssid) SSID=$2; shift 2 ;;
    --psk) PSK=$2; shift 2 ;;
    --ap-psk) AP_PSK=$2; shift 2 ;;
    --no-network) NO_NET=1; shift ;;
    --skip-build) SKIP_BUILD=1; shift ;;
    --update) UPDATE=1; shift ;;
    *) echo "Okänd flagga: $1"; exit 1 ;;
  esac
done
[ "$(id -u)" = 0 ] || { echo "Kör med sudo"; exit 1; }
SRC=$(cd "$(dirname "$0")/.." && pwd)
PREFIX=/opt/korjournal
UNITS="korjournal-check.service korjournal-logger.service korjournal-api.service korjournal-backup.service
       korjournal-backup.timer korjournal-power.service korjournal-netwatch.service korjournal-ble.service
       korjournal-update.service korjournal-update.path korjournal-gps-attach@.service
       korjournal-gpswatch.service korjournal-gpswatch.timer
       korjournal-gps-assist-restore.service korjournal-gps-assist-save.service korjournal-gps-assist-save.timer
       korjournal-uplink.service"

# Versionspaket (från GitHub Releases) innehåller färdiga wheels och en byggd app.
if [ -d "$SRC/wheels" ]; then BUNDLE=1; else BUNDLE=0; fi
if [ -f "$SRC/VERSION" ]; then VERSION=$(cat "$SRC/VERSION")
else VERSION="dev-$(git -C "$SRC" rev-parse --short HEAD 2>/dev/null || date +%Y%m%d)"; fi
echo "Körjournal $VERSION ($([ $UPDATE = 1 ] && echo uppdatering || echo installation))"

if [ $UPDATE = 0 ]; then
  echo "== Paket"
  apt-get update
  apt-get install -y python3 python3-venv python3-pip gpsd gpsd-clients chrony avahi-daemon \
    sqlite3 openssl network-manager iw python3-gpiozero bluez rfkill curl
fi

echo "== Användare och kataloger"
id korjournal >/dev/null 2>&1 || useradd --system --home /var/lib/korjournal --shell /usr/sbin/nologin korjournal
usermod -aG dialout korjournal
for g in gpio bluetooth; do getent group $g >/dev/null && usermod -aG $g korjournal; done
install -d -o korjournal -g korjournal -m 750 /var/lib/korjournal /var/lib/korjournal/backups
install -d -o korjournal -g korjournal -m 750 /var/lib/korjournal/update
install -d -m 755 /etc/korjournal "$PREFIX"
install -m 644 "$SRC/deploy/systemd/korjournal.tmpfiles" /etc/tmpfiles.d/korjournal.conf
systemd-tmpfiles --create /etc/tmpfiles.d/korjournal.conf

echo "== Python-paket"
[ -d "$PREFIX/venv" ] || python3 -m venv --system-site-packages "$PREFIX/venv"
"$PREFIX/venv/bin/pip" install --quiet --upgrade pip
if [ $BUNDLE = 1 ]; then
  "$PREFIX/venv/bin/pip" install --quiet --upgrade --force-reinstall --no-deps "$SRC"/wheels/korjournal-*.whl
  # Beroenden: från internet (surfzonen) om möjligt, annars de som redan finns.
  "$PREFIX/venv/bin/pip" install --quiet "$(ls "$SRC"/wheels/korjournal-*.whl | head -1)[ble]" \
    || echo "Varning: kunde inte uppdatera beroenden (ingen internetanslutning?) – befintliga används."
else
  "$PREFIX/venv/bin/pip" install --quiet "$SRC/pi[ble]"
fi
for c in korjournal-admin korjournal-backup korjournal-update; do ln -sf "$PREFIX/venv/bin/$c" /usr/local/bin/$c; done

echo "== App (webbversion)"
if [ $BUNDLE = 1 ]; then
  APPDIR="$SRC/app-dist"
else
  if [ $SKIP_BUILD = 0 ]; then
    if ! command -v npm >/dev/null; then apt-get install -y nodejs npm; fi
    (cd "$SRC/app" && npm ci && npm run build)
  fi
  APPDIR="$SRC/app/dist"
fi
rm -rf "$PREFIX/app.new" && cp -r "$APPDIR" "$PREFIX/app.new"
rm -rf "$PREFIX/app" && mv "$PREFIX/app.new" "$PREFIX/app"

install -m 755 "$SRC/deploy/scripts/netwatch.sh" "$PREFIX/netwatch.sh"
install -m 755 "$SRC/deploy/scripts/gpswatch.sh" "$PREFIX/gpswatch.sh"

echo "== GPS-mottagare (gpsd, udev)"
# Stabilt namn /dev/gps0, ModemManager håller sig borta och gpsd får veta när GPS:en kopplas in.
install -D -m 644 "$SRC/deploy/udev/99-korjournal-gps.rules" /etc/udev/rules.d/99-korjournal-gps.rules
cat > /etc/default/gpsd <<'EOF'
# Körjournal: GPS-mottagaren nås alltid som /dev/gps0 (udev-regel 99-korjournal-gps.rules).
# USBAUTO behålls som reserv. -n: läs GPS även utan klient (snabbare fix och tidssynk).
START_DAEMON="true"
USBAUTO="true"
DEVICES="/dev/gps0"
GPSD_OPTIONS="-n"
EOF
# Pi:n har inget modem – ModemManager tar annars över GPS:en (ttyACM) och låser den.
if systemctl list-unit-files ModemManager.service >/dev/null 2>&1; then
  systemctl disable --now ModemManager.service 2>/dev/null || true
  systemctl mask ModemManager.service 2>/dev/null || true
fi
udevadm control --reload-rules 2>/dev/null || true
udevadm trigger --subsystem-match=tty --action=add 2>/dev/null || true
install -m 644 "$SRC/deploy/avahi/korjournal.service" /etc/avahi/services/korjournal.service

if [ $UPDATE = 0 ]; then
  echo "== Konfiguration"
  if [ ! -f /etc/korjournal/config.toml ]; then
    install -m 640 -g korjournal "$SRC/deploy/config.example.toml" /etc/korjournal/config.toml
  fi
  chgrp korjournal /etc/korjournal/config.toml

  echo "== TLS-certifikat"
  if [ ! -f /etc/korjournal/tls/server.crt ]; then
    "$SRC/deploy/scripts/gen-certs.sh" /etc/korjournal/tls korjournal.local
  fi
  chgrp -R korjournal /etc/korjournal/tls
  chmod 750 /etc/korjournal/tls
  chmod 640 /etc/korjournal/tls/server.key
  chmod 644 /etc/korjournal/tls/ca.crt /etc/korjournal/tls/server.crt

  echo "== Klocka från GPS (chrony)"
  if ! grep -q "refclock SHM 0" /etc/chrony/chrony.conf; then
    cat >> /etc/chrony/chrony.conf <<'EOF'

# Körjournal: Pi:n saknar realtidsklocka och internet – tid från GPS via gpsd.
refclock SHM 0 refid GPS precision 1e-1 offset 0.1 delay 0.2
makestep 1 -1
EOF
  fi
  systemctl enable chrony
  systemctl restart chrony || true

  echo "== Värdnamn och mDNS (korjournal.local)"
  hostnamectl set-hostname korjournal
  sed -i 's/^127\.0\.1\.1.*/127.0.1.1\tkorjournal/' /etc/hosts

  echo "== Bluetooth"
  rfkill unblock bluetooth || true
  systemctl enable --now bluetooth || true

  echo "== Skydd av SD-kort/minne"
  mkdir -p /etc/systemd/journald.conf.d
  cat > /etc/systemd/journald.conf.d/korjournal.conf <<'EOF'
[Journal]
Storage=volatile
RuntimeMaxUse=30M
EOF
  systemctl enable fstrim.timer 2>/dev/null || true

  echo "== Nätverk"
  if [ $NO_NET = 0 ]; then
    if [ -n "$SSID" ]; then
      nmcli connection delete korjournal-hotspot >/dev/null 2>&1 || true
      nmcli connection add type wifi ifname wlan0 con-name korjournal-hotspot ssid "$SSID" \
        wifi-sec.key-mgmt wpa-psk wifi-sec.psk "$PSK" connection.autoconnect yes connection.autoconnect-priority 100
    fi
    if ! nmcli -t -f NAME connection show | grep -qx korjournal-ap; then
      AP_PSK=${AP_PSK:-$(openssl rand -base64 9 | tr -dc 'A-Za-z0-9' | head -c 10)}
      nmcli connection add type wifi ifname wlan0 con-name korjournal-ap ssid Korjournal mode ap \
        wifi.band bg ipv4.method shared ipv4.addresses 10.42.0.1/24 \
        wifi-sec.key-mgmt wpa-psk wifi-sec.psk "$AP_PSK" connection.autoconnect no
      echo "Reservåtkomstpunkt: SSID Korjournal, lösenord: $AP_PSK" | tee /etc/korjournal/ap-password.txt
      chmod 600 /etc/korjournal/ap-password.txt
    fi
    [ -f /etc/korjournal/network.conf ] || echo 'network_mode = "auto"   # auto | hotspot | ap' > /etc/korjournal/network.conf
  fi
fi

echo "== Tjänster"
for u in $UNITS; do
  install -m 644 "$SRC/deploy/systemd/$u" /etc/systemd/system/$u
done
systemctl daemon-reload
sudo -u korjournal "$PREFIX/venv/bin/korjournal-admin" init-db
systemctl enable korjournal-check korjournal-logger korjournal-api korjournal-backup.timer korjournal-power \
  korjournal-ble korjournal-update.path korjournal-gpswatch.timer korjournal-gps-assist-save.timer korjournal-uplink \
  gpsd.service gpsd.socket
if [ $UPDATE = 0 ] && [ $NO_NET = 0 ]; then systemctl enable korjournal-netwatch; fi
echo "$VERSION" > "$PREFIX/VERSION"
systemctl reload avahi-daemon 2>/dev/null || systemctl restart avahi-daemon || true
systemctl restart gpsd || true
systemctl restart korjournal-check korjournal-logger korjournal-api korjournal-ble korjournal-uplink
# Ny nätlogik (t.ex. Bluetooth-internetdelning) – bara om tjänsten används.
systemctl try-restart korjournal-netwatch || true
systemctl start korjournal-backup.timer korjournal-update.path korjournal-gpswatch.timer korjournal-gps-assist-save.timer

if [ $UPDATE = 1 ]; then
  echo "Uppdaterad till $VERSION"
  exit 0
fi

if ! grep -q '^password_hash' /etc/korjournal/config.toml; then
  echo
  echo "== Ange lösenord för appen"
  korjournal-admin set-password </dev/tty
  systemctl restart korjournal-api
fi

cat <<EOF

Klart! Körjournal $VERSION är installerad.
 1. Starta surfzonen på telefonen – Pi:n ansluter automatiskt.
 2. Installera appen Körjournal på telefonen:
    https://github.com/Lajnus15/bil/releases/latest  (se docs/android.md)
 3. Öppna appen och parkoppla. Säkerhetskoden visas med:  sudo korjournal-admin fingerprint
 4. Framtida uppdateringar görs med en knapp i appen (Inställningar → Uppdateringar).
EOF
