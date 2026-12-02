#!/bin/bash
# Körjournal – server: uppdatering som begärts från webbgränssnittet (Mer → Uppdatering).
# Startas av korjournal-server-update.path (som root) när API:t skrivit request.json.
set -uo pipefail
D=/var/lib/korjournal/update
PY=/opt/korjournal/venv/bin/python
status() {  # status <läge> [meddelande]
  "$PY" - "$@" <<'PY'
import sys
from korjournal.updater import write_status
extra = {"message": sys.argv[2]} if len(sys.argv) > 2 else {}
write_status(sys.argv[1], **extra)
PY
}
rm -f "$D/request.json"    # så att .path-enheten inte startar om oss
OLD=$(cat /opt/korjournal/VERSION 2>/dev/null || true)
status installing
LOG=$(mktemp)
if bash /opt/korjournal/install-lxc.sh --update >"$LOG" 2>&1; then
  cat "$LOG"
  status done "Uppdaterad från ${OLD:-okänd version}"
else
  cat "$LOG"
  status failed "$(grep -v '^ *$' "$LOG" | tail -1 | cut -c1-300)"
fi
rm -f "$LOG"
