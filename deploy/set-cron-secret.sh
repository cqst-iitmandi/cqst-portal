#!/usr/bin/env bash
set -euo pipefail
cd /opt/cqst-services/cqst-portal
if grep -q '^CRON_SECRET=' .env.production 2>/dev/null; then
  echo "CRON_SECRET already set"
  exit 0
fi
SECRET=$(openssl rand -hex 32)
printf 'CRON_SECRET=%s\n' "$SECRET" >> .env.production
echo "CRON_SECRET added"
