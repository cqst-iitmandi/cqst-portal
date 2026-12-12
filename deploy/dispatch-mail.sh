#!/usr/bin/env bash
# Drain queued/failed mail from the portal outbox. Installed as a systemd timer.
set -euo pipefail

APP=/opt/cqst-services/cqst-portal
cd "$APP"

# systemd deploy uses .env.production; the Docker stack uses deploy/.env.
ENV_FILE=.env.production
[ -f "$ENV_FILE" ] || ENV_FILE=deploy/.env

SECRET="$(grep -E '^CRON_SECRET=' "$ENV_FILE" 2>/dev/null | head -1 | cut -d= -f2- | tr -d '\r')"
if [ -z "$SECRET" ]; then
  echo "CRON_SECRET is not set; nothing to do" >&2
  exit 0
fi

curl -fsS -H "Authorization: Bearer $SECRET" \
  http://127.0.0.1:3000/api/cron/dispatch >/dev/null
