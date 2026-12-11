#!/usr/bin/env bash
# =============================================================================
#  CQST Portal - rollout 0042 (per-account Pueue dispatch)
#  Run after app.tgz has been uploaded. Builds, applies the migration, enables
#  the live compute runner and restarts the portal.
# =============================================================================
set -euo pipefail

APP=/opt/cqst-services/cqst-portal
DB=postgresql://postgres:postgres@127.0.0.1:54322/postgres
MIGRATIONS=(0042_compute_pueue_dispatch.sql)

cd "$APP"

echo "--- migration present ---"
for f in "${MIGRATIONS[@]}"; do
  test -s "supabase/migrations/$f" || { echo "missing or empty: $f"; exit 1; }
  printf '  %-55s %s bytes\n' "$f" "$(wc -c < "supabase/migrations/$f")"
done

echo "--- applying migration ---"
for f in "${MIGRATIONS[@]}"; do
  echo "-> $f"
  DATABASE_URL="$DB" node scripts/apply-sql.mjs "supabase/migrations/$f" 2>&1 | tail -3
done

echo "--- live compute runner ---"
if grep -q '^COMPUTE_RUNNER=' .env.production; then
  sed -i 's/^COMPUTE_RUNNER=.*/COMPUTE_RUNNER=pueue/' .env.production
else
  printf 'COMPUTE_RUNNER=pueue\n' >> .env.production
fi

echo "--- install, build, restart ---"
npm ci --no-audit --no-fund >/tmp/cqst-npm-ci.log 2>&1 || { tail -30 /tmp/cqst-npm-ci.log; exit 1; }
npm run build >/tmp/cqst-build.log 2>&1 || { tail -40 /tmp/cqst-build.log; exit 1; }

systemctl restart cqst-portal
sleep 5

echo "--- health ---"
curl -fsS http://127.0.0.1:3000/api/health
echo
curl -s -o /dev/null -w 'compute %{http_code}\n' http://127.0.0.1:3000/compute
systemctl is-active cqst-portal
