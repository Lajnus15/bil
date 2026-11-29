#!/bin/bash
# Nätverksövervakning (körs som root av korjournal-netwatch.service):
#
# 1. Bluetooth-internetdelning: anslut till kopplade telefoners internetdelning (Bluetooth PAN)
#    via NetworkManager. Har lägre ruttmetrik än Wi-Fi och används därför i första hand.
# 2. Surfzon: anslut till telefonens surfzon; om den inte finns (och Bluetooth-nätet inte är
#    uppe) startas en egen åtkomstpunkt (Korjournal, https://10.42.0.1) så att appen ändå når Pi:n.
# 3. Skriver nätstatus till /run/korjournal/network.json (visas i appen och korjournal-admin bt-status).
#
# Miljövariabler för test: KORJOURNAL_PAN_FILE, KORJOURNAL_RUN_DIR, KORJOURNAL_NETWATCH_TICK,
# KORJOURNAL_NETWATCH_ONCE=1 (ett varv), KORJOURNAL_HOTSPOT_WAIT.
set -u
HOTSPOT=korjournal-hotspot
AP=korjournal-ap
IFACE=${KORJOURNAL_WIFI_IFACE:-wlan0}
WAIT=${KORJOURNAL_HOTSPOT_WAIT:-90}
TICK=${KORJOURNAL_NETWATCH_TICK:-10}
ONCE=${KORJOURNAL_NETWATCH_ONCE:-0}
PAN_FILE=${KORJOURNAL_PAN_FILE:-/var/lib/korjournal/bt-pan.json}
RUN_DIR=${KORJOURNAL_RUN_DIR:-/run/korjournal}
NET_FILE=$RUN_DIR/network.json
SYS_NET=${KORJOURNAL_SYS_NET:-/sys/class/net}
MODE=$(grep -s '^network_mode' /etc/korjournal/network.conf | cut -d= -f2 | tr -d ' "')
MODE=${MODE:-auto}   # auto | hotspot | ap

log() { echo "netwatch: $*"; }
active() { nmcli -t -f NAME connection show --active 2>/dev/null | grep -qx "$1"; }
now() { date +%s; }

# ------------------------------------------------------------------ Bluetooth-internetdelning
pan_macs() {
  [ -s "$PAN_FILE" ] || return 0
  python3 -c 'import json,re,sys
try: d=json.load(open(sys.argv[1]))
except Exception: d=[]
for x in d if isinstance(d,list) else []:
    a=str(x.get("address","")).upper() if isinstance(x,dict) else ""
    if re.fullmatch(r"([0-9A-F]{2}:){5}[0-9A-F]{2}",a): print(a)' "$PAN_FILE"
}
pan_con() { echo "korjournal-btpan-$(echo "$1" | tr -d ':' | tr 'A-F' 'a-f')"; }
bt_active() { nmcli -t -f NAME connection show --active 2>/dev/null | grep -q '^korjournal-btpan-'; }

BT_NEXT=0
BT_FAILS=0
bt_tick() {
  local macs mac con existing
  macs=$(pan_macs)
  # Anslutningar för telefoner som glömts tas bort.
  existing=$(nmcli -t -f NAME connection show 2>/dev/null | grep '^korjournal-btpan-' || true)
  for con in $existing; do
    keep=0
    for mac in $macs; do [ "$con" = "$(pan_con "$mac")" ] && keep=1; done
    if [ $keep = 0 ]; then log "tar bort $con"; nmcli connection delete "$con" >/dev/null 2>&1 || true; fi
  done
  [ -n "$macs" ] || return 0
  if bt_active; then BT_FAILS=0; return 0; fi
  [ "$(now)" -ge "$BT_NEXT" ] || return 0
  for mac in $macs; do
    con=$(pan_con "$mac")
    if ! nmcli -t -f NAME connection show 2>/dev/null | grep -qx "$con"; then
      log "skapar $con för $mac"
      nmcli connection add type bluetooth con-name "$con" bt-type panu bluetooth.bdaddr "$mac" \
        connection.autoconnect no ipv4.route-metric 50 ipv6.method ignore >/dev/null 2>&1 \
        || log "kunde inte skapa $con (saknar NetworkManager stöd för Bluetooth?)"
    fi
    if timeout 25 nmcli --wait 20 connection up "$con" >/dev/null 2>&1; then
      log "ansluten till internetdelning via $mac"
      BT_FAILS=0
      return 0
    fi
  done
  # Telefonen har internetdelningen avstängd eller är utom räckhåll: prova glesare efter hand.
  BT_FAILS=$((BT_FAILS + 1))
  if [ $BT_FAILS -gt 5 ]; then BT_NEXT=$(( $(now) + 120 )); else BT_NEXT=$(( $(now) + 30 )); fi
}

# ------------------------------------------------------------------ surfzon / åtkomstpunkt
AP_RETRY=0
wifi_tick() {
  [ "$MODE" = "auto" ] || return 0
  if active "$HOTSPOT"; then return 0; fi
  if bt_active; then
    # Appen når bilenheten via Bluetooth-nätet; åtkomstpunkten behövs inte.
    if active "$AP" && [ -z "$(iw dev "$IFACE" station dump 2>/dev/null)" ]; then
      nmcli connection down "$AP" >/dev/null 2>&1 || true
    fi
    return 0
  fi
  if ! active "$AP"; then
    log "surfzonen hittades inte – startar åtkomstpunkt"
    nmcli connection up "$AP" >/dev/null 2>&1 || true
    AP_RETRY=$(( $(now) + 300 ))
    return 0
  fi
  # Ingen ansluten till åtkomstpunkten? Prova surfzonen igen var 5:e minut.
  if [ "$(now)" -ge "$AP_RETRY" ] && [ -z "$(iw dev "$IFACE" station dump 2>/dev/null)" ]; then
    log "provar surfzonen igen"
    nmcli connection down "$AP" >/dev/null 2>&1 || true
    timeout 45 nmcli --wait 40 connection up "$HOTSPOT" >/dev/null 2>&1 || log "surfzonen inte tillgänglig"
    AP_RETRY=$(( $(now) + 300 ))
  fi
}

# ------------------------------------------------------------------ status
NET_CHECK=0
INTERNET=null
LAST_VIA=
status_tick() {
  local dev via bt=false addrs="" ip ifc i
  # Standardrutten med lägst metrik avgör vägen ut.
  dev=$(ip route show default 2>/dev/null | awk '{d="";m=0; for(i=1;i<NF;i++){if($i=="dev")d=$(i+1); if($i=="metric")m=$(i+1)} if(d!="" && (best=="" || m<bm)){best=d;bm=m}} END{print best}')
  bt_active && bt=true
  case "$dev" in
    bnep*) via=bluetooth ;;
    "") if active "$AP"; then via=ap; else via=none; fi ;;
    *) via=wifi ;;
  esac
  for ifc in "$SYS_NET"/bnep* "$SYS_NET"/wlan* "$SYS_NET"/eth*; do
    [ -e "$ifc" ] || continue
    ifc=${ifc##*/}
    ip=$(ip -4 -o addr show dev "$ifc" 2>/dev/null | awk '{print $4}' | cut -d/ -f1 | head -1)
    [ -n "$ip" ] && addrs="$addrs${addrs:+,}{\"iface\":\"$ifc\",\"ip\":\"$ip\"}"
  done
  if [ "$via" != "$LAST_VIA" ] || [ "$(now)" -ge "$NET_CHECK" ]; then
    if [ "$via" = none ] || [ "$via" = ap ]; then INTERNET=false
    elif timeout 6 bash -c 'exec 3<>/dev/tcp/api.github.com/443' 2>/dev/null; then INTERNET=true
    else INTERNET=false; fi
    NET_CHECK=$(( $(now) + 300 ))
    [ "$via" != "$LAST_VIA" ] && log "nätväg: $via (internet: $INTERNET)"
    LAST_VIA=$via
  fi
  mkdir -p "$RUN_DIR"
  printf '{"via":"%s","internet":%s,"bt_connected":%s,"addresses":[%s],"ts":%s}\n' \
    "$via" "$INTERNET" "$bt" "$addrs" "$(now)" > "$NET_FILE.tmp" && mv -f "$NET_FILE.tmp" "$NET_FILE"
}

# ------------------------------------------------------------------ start
if [ "$MODE" = "ap" ]; then nmcli connection up "$AP" >/dev/null 2>&1 || true; fi
if [ "$MODE" = "auto" ] && [ "$ONCE" != 1 ]; then
  # Ge surfzonen och Bluetooth en chans innan åtkomstpunkten startas.
  for i in $(seq "$WAIT"); do
    active "$HOTSPOT" && break
    if [ $((i % 15)) = 1 ]; then bt_tick; fi
    bt_active && break
    sleep 1
  done
fi

while true; do
  bt_tick
  wifi_tick
  status_tick
  [ "$ONCE" = 1 ] && break
  sleep "$TICK"
done
