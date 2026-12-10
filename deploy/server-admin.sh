#!/usr/bin/env bash
# Creates the first super administrator. Reads the stack key, never hardcodes it.
set -euo pipefail
cd /opt/cqst-services/cqst-portal

eval "$(npx --yes supabase@latest status -o env 2>/dev/null | sed 's/^/export /')"
SECRET="${SECRET_KEY:-${SERVICE_ROLE_KEY:-}}"
EMAIL="${ADMIN_EMAIL:-cqst.internal@gmail.com}"
NAME="${ADMIN_NAME:-CQST Administrator}"

if [ -z "${SECRET}" ]; then
  echo "Could not read the secret key from the running stack."
  exit 1
fi

PW="${ADMIN_PASSWORD:-$(openssl rand -base64 18 | tr -dc 'A-Za-z0-9' | head -c 16)}"

RESP="$(curl -s -X POST http://127.0.0.1:54321/auth/v1/admin/users \
  -H "apikey: ${SECRET}" \
  -H "Authorization: Bearer ${SECRET}" \
  -H "Content-Type: application/json" \
  -d "{\"email\":\"${EMAIL}\",\"password\":\"${PW}\",\"email_confirm\":true}")"

if echo "$RESP" | grep -q '"email"'; then
  echo "auth user created"
else
  echo "auth user already exists or creation failed"
fi

DATABASE_URL="postgresql://postgres:postgres@127.0.0.1:54322/postgres" \
ADMIN_EMAIL="$EMAIL" \
ADMIN_NAME="$NAME" \
node scripts/promote-admin.mjs

echo "email:    $EMAIL"
echo "password: $PW"
