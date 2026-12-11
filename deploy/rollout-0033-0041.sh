#!/usr/bin/env bash
# =============================================================================
#  CQST Portal - delta rollout 0033-0041 (onboarding + committees)
#  Production is at 0032; run this after app.tgz has been uploaded.
# =============================================================================
set -euo pipefail

APP=/opt/cqst-services/cqst-portal
DB=postgresql://postgres:postgres@127.0.0.1:54322/postgres
MIGRATIONS=(
  0033_onboarding_and_committees.sql
  0034_onboarding_form_support.sql
  0035_committee_policy_recursion.sql
  0036_onboarding_otp_attempts.sql
  0037_scholar_role_leave_eligibility.sql
  0038_scholar_role_claim_eligibility.sql
  0039_onboarding_extra_fields.sql
  0040_office_requests.sql
  0041_bug_reports.sql
)

cd "$APP"

rm -rf tests/e2e playwright.config.ts "src/app/verify/[ref]"

echo "--- migrations present and non-empty ---"
for f in "${MIGRATIONS[@]}"; do
  test -s "supabase/migrations/$f" || { echo "missing or empty: $f"; exit 1; }
  printf '  %-55s %s bytes\n' "$f" "$(wc -c < "supabase/migrations/$f")"
done

echo "--- applying migrations ---"
for f in "${MIGRATIONS[@]}"; do
  echo "-> $f"
  DATABASE_URL="$DB" node scripts/apply-sql.mjs "supabase/migrations/$f" 2>&1 | tail -3
done

echo "--- install, build, restart ---"
npm ci --no-audit --no-fund >/tmp/cqst-npm-ci.log 2>&1 || { tail -30 /tmp/cqst-npm-ci.log; exit 1; }
npm run build >/tmp/cqst-build.log 2>&1 || { tail -40 /tmp/cqst-build.log; exit 1; }

systemctl restart cqst-portal
sleep 5

echo "--- health ---"
curl -fsS http://127.0.0.1:3000/api/health
echo
systemctl is-active cqst-portal
