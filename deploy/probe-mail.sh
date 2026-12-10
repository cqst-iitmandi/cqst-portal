#!/usr/bin/env bash
set -euo pipefail
cd /opt/cqst-services/cqst-portal

S="$(sed -n 's/^APP_SIGNING_SECRET=//p' .env.production | head -1 | tr -d '\r')"
echo "secret length: ${#S}"

curl -s -X POST http://127.0.0.1:3000/api/mail/probe \
  -H "x-probe-secret: ${S}" \
  -H 'Content-Type: application/json' \
  --data '{"to":"s26072@students.iitmandi.ac.in"}'
echo
