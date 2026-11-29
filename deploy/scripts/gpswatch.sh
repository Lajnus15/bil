#!/bin/bash
# Körs varje minut (korjournal-gpswatch.timer): om GPS-mottagaren är inkopplad men gpsd inte
# läser från den läggs den till igen, och i sista hand startas gpsd om.
set -u
[ -e /dev/gps0 ] || exit 0
DEV=$(readlink -f /dev/gps0)
has_device() {
  timeout 6 gpspipe -w -n 4 2>/dev/null | grep -qE "\"path\":\"(/dev/gps0|$DEV)\""
}
if ! systemctl is-active --quiet gpsd; then
  systemctl start gpsd
  sleep 2
fi
has_device && exit 0
logger -t korjournal-gpswatch "gpsd läser inte $DEV – lägger till enheten"
gpsdctl add "$DEV" >/dev/null 2>&1
sleep 3
has_device && exit 0
logger -t korjournal-gpswatch "gpsd hittar fortfarande inte $DEV – startar om gpsd"
systemctl restart gpsd
