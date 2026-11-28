#!/bin/bash
# Installerar (eller uppdaterar) Körjournal på en Raspberry Pi med ett kommando:
#
#   curl -fsSL https://raw.githubusercontent.com/Lajnus15/bil/main/deploy/bootstrap.sh | sudo bash -s -- --ssid "Min telefon" --psk "lösenord"
#
# Laddar ner den senaste färdigbyggda versionen från GitHub Releases (ingen kompilering på Pi:n)
# och kör dess install.sh med samma flaggor.
set -euo pipefail
REPO="${KORJOURNAL_REPO:-Lajnus15/bil}"
BASE="https://github.com/$REPO/releases/download/android-latest"
[ "$(id -u)" = 0 ] || { echo "Kör med sudo"; exit 1; }
command -v curl >/dev/null || { apt-get update && apt-get install -y curl; }
command -v python3 >/dev/null || { apt-get update && apt-get install -y python3; }

WORK=$(mktemp -d /tmp/korjournal-install.XXXX)
trap 'rm -rf "$WORK"' EXIT
echo "Hämtar senaste versionen av Körjournal…"
curl -fsSL "$BASE/version.json" -o "$WORK/version.json"
SHA=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["pi"]["sha256"])' "$WORK/version.json")
curl -fL --progress-bar "$BASE/korjournal-pi.tar.gz" -o "$WORK/pi.tar.gz"
echo "$SHA  $WORK/pi.tar.gz" | sha256sum -c --quiet
mkdir "$WORK/pkg" && tar -xzf "$WORK/pi.tar.gz" -C "$WORK/pkg"
bash "$WORK/pkg/deploy/install.sh" "$@"
