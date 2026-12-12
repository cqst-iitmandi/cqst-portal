#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ENV_FILE="$ROOT/deploy/.env"
if grep -q '^CRON_SECRET=' "$ENV_FILE" 2>/dev/null; then
  echo "CRON_SECRET already set"
  exit 0
fi
SECRET=$(openssl rand -hex 32)
printf 'CRON_SECRET=%s\n' "$SECRET" >> "$ENV_FILE"
chmod 600 "$ENV_FILE"
echo "CRON_SECRET added to deploy/.env"
