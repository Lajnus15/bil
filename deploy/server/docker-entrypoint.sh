#!/bin/sh
# Första start: skapar /data/config.toml (roll server) och sätter lösenordet från KORJOURNAL_PASSWORD.
set -e
if [ ! -f /data/config.toml ]; then
  cat > /data/config.toml <<CFG
role = "server"
api_host = "0.0.0.0"
api_port = 8080
static_dir = "/opt/korjournal/app"
db_path = "/data/korjournal.db"
backup_dir = "/data/backups"
status_path = "/data/run/status.json"
backup_keep = 30
CFG
fi
mkdir -p /data/run /data/backups
if ! grep -q '^password_hash' /data/config.toml; then
  [ -n "$KORJOURNAL_PASSWORD" ] || { echo "Ange KORJOURNAL_PASSWORD första gången" >&2; exit 1; }
  korjournal-admin --config /data/config.toml set-password --password "$KORJOURNAL_PASSWORD"
fi
korjournal-admin --config /data/config.toml init-db >/dev/null
# Nattlig säkerhetskopia i bakgrunden (ingen cron i avbilden).
( while true; do sleep 86400; korjournal-backup --config /data/config.toml backup || true; done ) &
exec korjournal-api --config /data/config.toml --no-tls
