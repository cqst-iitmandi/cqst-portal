#!/usr/bin/env bash
# HISTORICAL: one-off 0022/0023 rollout. Use deploy/deploy-safe.sh instead.
set -euo pipefail

APP=/opt/cqst-services/cqst-portal
TARBALL=/home/cqst_server/app.tgz
DB=postgresql://postgres:postgres@127.0.0.1:54322/postgres

tar xzf "$TARBALL" -C "$APP"
cd "$APP"

# Removed routes and tests must not survive an incremental extract.
rm -rf tests/e2e playwright.config.ts "src/app/verify/[ref]"

echo "--- sql files under 10 bytes (should be none) ---"
find supabase/migrations -name '*.sql' -size -10c || true

echo "--- applying new migrations ---"
for f in supabase/migrations/0022_*.sql supabase/migrations/0023_*.sql; do
  echo "-> $f ($(wc -c < "$f") bytes)"
  DATABASE_URL="$DB" node scripts/apply-sql.mjs "$f" 2>&1 | tail -2
done

echo "--- install, build, restart ---"
npm ci --no-audit --no-fund 2>&1 | tail -1
npm run build >/tmp/b.log 2>&1 || { tail -20 /tmp/b.log; exit 1; }

pm2 restart cqst-nextjs >/dev/null
sleep 4

echo "--- health ---"
curl -s http://127.0.0.1:3000/api/health
echo
