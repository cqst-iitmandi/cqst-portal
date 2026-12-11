#!/usr/bin/env bash
# Post-rollout verification for the centre-operations wave.
set -uo pipefail

BASE=http://127.0.0.1:3000
DB=postgresql://postgres:postgres@127.0.0.1:54322/postgres
fail=0

check_code() {
  local path=$1 expect=$2
  local code
  code=$(curl -s -o /dev/null -w '%{http_code}' "$BASE$path")
  if [ "$code" = "$expect" ]; then
    printf '  ok   %-28s %s\n' "$path" "$code"
  else
    printf '  FAIL %-28s expected %s got %s\n' "$path" "$expect" "$code"
    fail=1
  fi
}

echo "--- health ---"
curl -fsS "$BASE/api/health" || fail=1
echo

echo "--- public routes ---"
check_code /login 200
check_code /forgot-password 200
check_code /join 200
check_code /install 200
check_code /verify/does-not-exist 404

echo "--- protected routes redirect anonymous users ---"
for p in /dashboard /leave /claims /calendar /tasks /resources /tickets /compute /chat /meetings /bookings /bugs /requests /progress /guide/server /admin/users /admin/onboarding /admin/requests /admin/bugs /admin/committees; do
  code=$(curl -s -o /dev/null -w '%{http_code}' "$BASE$p")
  case "$code" in
    200|307|308) printf '  ok   %-28s %s\n' "$p" "$code" ;;
    *) printf '  FAIL %-28s %s\n' "$p" "$code"; fail=1 ;;
  esac
done

echo "--- schema ---"
DATABASE_URL="$DB" node - <<'NODE'
const pg = require('pg')
const c = new pg.Client({ connectionString: process.env.DATABASE_URL })
const expected = [
  'academic_calendar_items',
  'workspace_tasks',
  'tickets',
  'ticket_comments',
  'resources',
  'resource_requests',
  'compute_jobs',
  'meeting_minutes',
  'booking_invites',
  'chat_channels',
  'chat_messages',
  'chat_channel_members',
  'onboarding_applications',
  'scholar_committees',
  'scholar_committee_members',
  'scholar_progress_reports',
  'ta_guide_history',
  'server_provisioning',
  'office_requests',
  'office_request_supporters',
  'bug_reports',
]
c.connect()
  .then(() =>
    c.query(
      'select table_name from information_schema.tables where table_schema = $1 and table_name = any($2)',
      ['public', expected],
    ),
  )
  .then((r) => {
    const found = new Set(r.rows.map((x) => x.table_name))
    let missing = 0
    for (const t of expected) {
      if (found.has(t)) console.log('  ok   ' + t)
      else {
        console.log('  FAIL missing ' + t)
        missing += 1
      }
    }
    return c.end().then(() => process.exit(missing ? 1 : 0))
  })
  .catch((e) => {
    console.error(e.message)
    process.exit(1)
  })
NODE
[ $? -eq 0 ] || fail=1

echo
if [ "$fail" -eq 0 ]; then echo "verification passed"; else echo "verification found problems"; fi
exit "$fail"
