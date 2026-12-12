#!/usr/bin/env bash
set -e
cd /opt/cqst-services/cqst-portal

ENV_FILE=.env.production
[ -f "$ENV_FILE" ] || ENV_FILE=deploy/.env
SEC=$(grep -m1 '^EMAIL_PREVIEW_SECRET=' "$ENV_FILE" | cut -d= -f2-)
TOKEN=$(docker exec supabase_db_cqst-portal psql -U postgres -tAc \
  "select public_token from public.leave_requests where public_token is not null limit 1" \
  | tr -d '[:space:]')

echo "token_length=${#TOKEN}"
echo "preview_leave_request=$(curl -s -o /dev/null -w '%{http_code}' \
  -H "x-preview-secret: $SEC" http://127.0.0.1:3000/api/email-preview/leave-request)"
echo "verify_valid=$(curl -s -o /dev/null -w '%{http_code}' \
  "http://127.0.0.1:3000/verify/$TOKEN")"
echo "verify_unknown=$(curl -s -o /dev/null -w '%{http_code}' \
  http://127.0.0.1:3000/verify/deadbeefdeadbeef)"
