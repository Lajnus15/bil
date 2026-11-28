#!/bin/bash
# Nätverksövervakning: anslut till telefonens surfzon; om den inte finns, starta en
# egen åtkomstpunkt (Korjournal, https://10.42.0.1) så att appen ändå kan nå Pi:n.
# Försöker regelbundet återgå till surfzonen när ingen är ansluten till åtkomstpunkten.
set -u
HOTSPOT=korjournal-hotspot
AP=korjournal-ap
IFACE=${KORJOURNAL_WIFI_IFACE:-wlan0}
WAIT=${KORJOURNAL_HOTSPOT_WAIT:-90}
MODE=$(grep -s '^network_mode' /etc/korjournal/network.conf | cut -d= -f2 | tr -d ' "')
MODE=${MODE:-auto}   # auto | hotspot | ap

active() { nmcli -t -f NAME connection show --active | grep -qx "$1"; }
log() { echo "netwatch: $*"; }

if [ "$MODE" = "ap" ]; then nmcli connection up "$AP"; exit 0; fi
if [ "$MODE" = "hotspot" ]; then exit 0; fi   # NetworkManager sköter autoconnect

for _ in $(seq "$WAIT"); do active "$HOTSPOT" && break; sleep 1; done
while true; do
  if active "$HOTSPOT"; then
    sleep 30
    continue
  fi
  if ! active "$AP"; then
    log "surfzonen hittades inte – startar åtkomstpunkt"
    nmcli connection up "$AP" || true
  fi
  sleep 300
  # Ingen ansluten till åtkomstpunkten? Prova surfzonen igen.
  if active "$AP" && [ -z "$(iw dev "$IFACE" station dump 2>/dev/null)" ]; then
    log "provar surfzonen igen"
    nmcli connection down "$AP" || true
    timeout 45 nmcli --wait 40 connection up "$HOTSPOT" || log "surfzonen inte tillgänglig"
  fi
done
