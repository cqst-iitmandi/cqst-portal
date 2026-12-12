#!/usr/bin/env bash
set -euo pipefail
cd /opt/cqst-services/cqst-portal

ENV_FILE=.env.production
[ -f "$ENV_FILE" ] || ENV_FILE=deploy/.env
S="$(sed -n 's/^MAIL_PROBE_SECRET=//p' "$ENV_FILE" | head -1 | tr -d '\r')"
echo "secret length: ${#S}"

curl -s -X POST http://127.0.0.1:3000/api/mail/probe \
  -H "x-probe-secret: ${S}" \
  -H 'Content-Type: application/json' \
  --data '{"to":"s26072@students.iitmandi.ac.in"}'
echo
