#!/usr/bin/env bash
# HISTORICAL: superseded by deploy/deploy-safe.sh (systemd + cqstapp).
# Points the running stack and the app at the server address, then rebuilds.
# Keys are read from the running stack — no secrets in this file.
set -euo pipefail
cd /opt/cqst-services/cqst-portal

APP_PUBLIC="${APP_PUBLIC:-http://172.18.72.31:3000}"
SUPA_PUBLIC="${SUPA_PUBLIC:-http://172.18.72.31:54321}"

eval "$(npx --yes supabase@latest status -o env 2>/dev/null | sed 's/^/export /')"
PUBLISHABLE="${PUBLISHABLE_KEY:-${ANON_KEY:-}}"
SECRET="${SECRET_KEY:-${SERVICE_ROLE_KEY:-}}"

if [ -z "${PUBLISHABLE}" ] || [ -z "${SECRET}" ]; then
  echo "Could not read keys from the stack. Is it running?"
  exit 1
fi

sed -i "s|http://localhost:3000|${APP_PUBLIC}|g" supabase/config.toml

echo "restarting supabase stack..."
npx --yes supabase@latest stop >/dev/null 2>&1 || true
npx --yes supabase@latest start >/dev/null 2>&1

echo "writing environment..."
sed -i "s|^NEXT_PUBLIC_SUPABASE_URL=.*|NEXT_PUBLIC_SUPABASE_URL=${SUPA_PUBLIC}|" .env.production
sed -i "s|^NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=.*|NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=${PUBLISHABLE}|" .env.production
sed -i "s|^SUPABASE_SECRET_KEY=.*|SUPABASE_SECRET_KEY=${SECRET}|" .env.production
sed -i "s|^NEXT_PUBLIC_APP_URL=.*|NEXT_PUBLIC_APP_URL=${APP_PUBLIC}|" .env.production

echo "building..."
npm run build >/tmp/cqst-build.log 2>&1 || { tail -20 /tmp/cqst-build.log; exit 1; }

pm2 restart cqst-nextjs >/dev/null
pm2 save >/dev/null 2>&1 || true
sleep 3

echo "--- health ---"
curl -s http://127.0.0.1:3000/api/health
echo
curl -s -o /dev/null -w "login:%{http_code}\n" http://127.0.0.1:3000/login
