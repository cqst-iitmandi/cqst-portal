#!/usr/bin/env bash
# HISTORICAL: rollout for the 0024-0035 wave; kept for reference only.
# Archived under deploy/archive/; the live host uses systemd, not PM2.
# =============================================================================
#  CQST Portal - rollout for the centre-operations wave (0024-0035)
#
#  Run on the server after app.tgz has been uploaded:
#      bash deploy/archive/rollout-0024-0035.sh
#
#  Applies the new migrations in order, builds, restarts PM2 and checks health.
#  Safe to re-run: every migration is idempotent.
# =============================================================================
set -euo pipefail

APP=/opt/cqst-services/cqst-portal
DB=postgresql://postgres:postgres@127.0.0.1:54322/postgres
MIGRATIONS=(
  0024_rbac_postdoc_resources_manager_fixes.sql
  0025_tickets_resources_compute_mom_events.sql
  0026_calendar_tasks_chat_resources_mfa.sql
  0027_audit_fixes.sql
  0028_insert_returning_policies.sql
  0029_claims_self_claim_guard.sql
  0030_leave_raise_back_guard.sql
  0031_public_event_audience.sql
  0032_project_staff_entitlement.sql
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

# Removed routes and tests must not survive an incremental extract.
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

pm2 restart cqst-nextjs >/dev/null
sleep 5

echo "--- health ---"
curl -fsS http://127.0.0.1:3000/api/health
echo
pm2 list | sed -n '1,8p'
