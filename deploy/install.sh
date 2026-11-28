#!/bin/bash
# Installation av Körjournal på Raspberry Pi OS (Bookworm eller senare, 64-bit Lite rekommenderas).
#
# Körs från repots rotkatalog:
#   sudo ./deploy/install.sh --ssid "Min telefon" --psk "surfzonslösenord"
#
# Flaggor:
#   --ssid / --psk     telefonens surfzon (NetworkManager-profil)
#   --ap-psk           lösenord för reservåtkomstpunkten "Korjournal" (standard: slumpas)
#   --no-network       rör inte nätverksinställningarna
#   --skip-build       bygg inte appen (använd befintlig app/dist)
set -euo pipefail

SSID="" PSK="" AP_PSK="" NO_NET=0 SKIP_BUILD=0
while [ $# -gt 0 ]; do
  case "$1" in
    --ssid) SSID=$2; shift 2 ;;
    --psk) PSK=$2; shift 2 ;;
    --ap-psk) AP_PSK=$2; shift 2 ;;
    --no-network) NO_NET=1; shift ;;
    --skip-build) SKIP_BUILD=1; shift ;;
    *) echo "Okänd flagga: $1"; exit 1 ;;
  esac
done
[ "$(id -u)" = 0 ] || { echo "Kör med sudo"; exit 1; }
REPO=$(cd "$(dirname "$0")/.." && pwd)
PREFIX=/opt/korjournal

echo "== Paket"
apt-get update
apt-get install -y python3 python3-venv python3-pip gpsd gpsd-clients chrony avahi-daemon \
  sqlite3 openssl network-manager iw python3-gpiozero

echo "== Användare och kataloger"
id korjournal >/dev/null 2>&1 || useradd --system --home /var/lib/korjournal --shell /usr/sbin/nologin korjournal
usermod -aG dialout korjournal
getent group gpio >/dev/null && usermod -aG gpio korjournal
install -d -o korjournal -g korjournal -m 750 /var/lib/korjournal /var/lib/korjournal/backups
install -d -m 755 /etc/korjournal "$PREFIX"
install -m 644 "$REPO/deploy/systemd/korjournal.tmpfiles" /etc/tmpfiles.d/korjournal.conf
systemd-tmpfiles --create /etc/tmpfiles.d/korjournal.conf

echo "== Python-paket"
[ -d "$PREFIX/venv" ] || python3 -m venv --system-site-packages "$PREFIX/venv"
"$PREFIX/venv/bin/pip" install --upgrade pip >/dev/null
"$PREFIX/venv/bin/pip" install "$REPO/pi"
for c in korjournal-admin korjournal-backup; do ln -sf "$PREFIX/venv/bin/$c" /usr/local/bin/$c; done

echo "== App (PWA)"
if [ $SKIP_BUILD = 0 ]; then
  if ! command -v npm >/dev/null; then apt-get install -y nodejs npm; fi
  (cd "$REPO/app" && npm ci && npm run build)
fi
rm -rf "$PREFIX/app" && cp -r "$REPO/app/dist" "$PREFIX/app"

echo "== Konfiguration"
if [ ! -f /etc/korjournal/config.toml ]; then
  install -m 640 -g korjournal "$REPO/deploy/config.example.toml" /etc/korjournal/config.toml
fi
chgrp korjournal /etc/korjournal/config.toml

echo "== TLS-certifikat"
if [ ! -f /etc/korjournal/tls/server.crt ]; then
  "$REPO/deploy/scripts/gen-certs.sh" /etc/korjournal/tls korjournal.local
fi
chgrp -R korjournal /etc/korjournal/tls
chmod 750 /etc/korjournal/tls
chmod 640 /etc/korjournal/tls/server.key
chmod 644 /etc/korjournal/tls/ca.crt /etc/korjournal/tls/server.crt

echo "== GPS (gpsd) och klocka från GPS (chrony)"
cat > /etc/default/gpsd <<'EOF'
# USB-GPS hittas automatiskt via udev (hotplug). -n: läs GPS även utan klient (snabbare fix, tidssynk).
START_DAEMON="true"
USBAUTO="true"
DEVICES=""
GPSD_OPTIONS="-n"
EOF
if ! grep -q "refclock SHM 0" /etc/chrony/chrony.conf; then
  cat >> /etc/chrony/chrony.conf <<'EOF'

# Körjournal: Pi:n saknar realtidsklocka och internet – tid från GPS via gpsd.
refclock SHM 0 refid GPS precision 1e-1 offset 0.1 delay 0.2
makestep 1 -1
EOF
fi
systemctl enable gpsd.socket gpsd chrony
systemctl restart gpsd chrony || true

echo "== Värdnamn och mDNS (korjournal.local)"
hostnamectl set-hostname korjournal
sed -i 's/^127\.0\.1\.1.*/127.0.1.1\tkorjournal/' /etc/hosts
install -m 644 "$REPO/deploy/avahi/korjournal.service" /etc/avahi/services/korjournal.service
systemctl enable --now avahi-daemon
systemctl reload avahi-daemon 2>/dev/null || systemctl restart avahi-daemon

echo "== Skydd av SD-kort/minne"
mkdir -p /etc/systemd/journald.conf.d
cat > /etc/systemd/journald.conf.d/korjournal.conf <<'EOF'
[Journal]
Storage=volatile
RuntimeMaxUse=30M
EOF
systemctl enable fstrim.timer 2>/dev/null || true

echo "== Nätverk"
install -m 755 "$REPO/deploy/scripts/netwatch.sh" "$PREFIX/netwatch.sh"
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

echo "== Tjänster"
for u in korjournal-check.service korjournal-logger.service korjournal-api.service korjournal-backup.service \
         korjournal-backup.timer korjournal-power.service korjournal-netwatch.service; do
  install -m 644 "$REPO/deploy/systemd/$u" /etc/systemd/system/$u
done
systemctl daemon-reload
sudo -u korjournal "$PREFIX/venv/bin/korjournal-admin" init-db
systemctl enable korjournal-check korjournal-logger korjournal-api korjournal-backup.timer korjournal-power
[ $NO_NET = 0 ] && systemctl enable korjournal-netwatch
systemctl restart korjournal-check korjournal-logger korjournal-api
systemctl start korjournal-backup.timer

if ! grep -q '^password_hash' /etc/korjournal/config.toml; then
  echo
  echo "== Ange lösenord för appen"
  korjournal-admin set-password
  systemctl restart korjournal-api
fi

cat <<EOF

Klart!
 1. Starta surfzonen på telefonen – Pi:n ansluter automatiskt.
 2. Installera appen Körjournal på telefonen:
    https://github.com/Lajnus15/bil/releases/latest  (se docs/android.md)
 3. Öppna appen och parkoppla. Säkerhetskoden visas med:  sudo korjournal-admin fingerprint
 4. Ange registreringsnummer m.m. under Inställningar i appen.
EOF
