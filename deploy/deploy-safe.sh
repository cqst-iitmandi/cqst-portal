#!/usr/bin/env bash
# Safe production deploy for the systemd layout. Run as root from anywhere:
#   bash deploy/deploy-safe.sh /tmp/cqst-app.tgz
#   bash deploy/deploy-safe.sh --rollback
#
# The tarball is unpacked and built in a staging directory while the current
# release keeps serving. Only a tree that has already built is swapped into
# $APP, and the tree it replaced is kept at $RELEASES/previous so a failed
# health check restores the exact previous release. Nothing is extracted over
# the live tree, which also means deleted files really disappear (audit 08 §10).
set -euo pipefail
umask 022

APP=/opt/cqst-services/cqst-portal
ROOT=/opt/cqst-services
RELEASES="$ROOT/releases"
PREVIOUS="$RELEASES/previous"
SERVICE=cqst-portal
HEALTH_URL=http://127.0.0.1:3000/api/health
VERSION_URL=http://127.0.0.1:3000/api/version
STAMP=$(date -u +%Y%m%dT%H%M%SZ)
MIN_FREE_KIB=${MIN_FREE_KIB:-3145728} # 3 GiB: new tree + previous tree + headroom

log() { echo "--- $* ---"; }
die() { echo "deploy-safe: $*" >&2; exit 1; }

wait_healthy() {
  local i
  for i in $(seq 1 30); do
    if curl -fsS --max-time 5 "$HEALTH_URL" >/dev/null 2>&1; then
      return 0
    fi
    sleep 2
  done
  return 1
}

# A stale process still holding :3000 would answer /api/health for the old
# release, so also require the build id we just compiled.
wait_serving_build() {
  local i served
  for i in $(seq 1 15); do
    served=$(curl -fsS --max-time 5 "$VERSION_URL" 2>/dev/null |
      sed -n 's/.*"buildId":"\([^"]*\)".*/\1/p') || served=''
    if [ "$served" = "$BUILD_ID" ]; then
      return 0
    fi
    sleep 2
  done
  echo "deploy-safe: expected build $BUILD_ID, served ${served:-<none>}" >&2
  return 1
}

update_integrity() {
  if [ -x /usr/local/sbin/cqst-integrity ]; then
    /usr/local/sbin/cqst-integrity --update
    /usr/local/sbin/cqst-integrity
  else
    echo "deploy-safe: cqst-integrity is not installed; skipping manifest refresh." >&2
  fi
}

# Permissions are applied to the staged tree before the swap, so the live tree
# never passes through a half-chowned state.
apply_permissions() {
  local target=$1
  chown root:root "$ROOT"
  chmod 0755 "$ROOT"
  chown -R root:root "$target"
  find "$target" -type d -exec chmod 0755 {} +
  find "$target" -type f ! -path "$target/.env.production" -exec chmod 0644 {} +
  if [ -d "$target/node_modules/.bin" ]; then
    chmod 0755 "$target/node_modules/.bin/"* 2>/dev/null || true
  fi
  chmod 0755 "$target/node_modules/next/dist/bin/next" 2>/dev/null || true
  # Deploy scripts stay executable: the email timer's ExecStart points at
  # deploy/dispatch-mail.sh directly, and a 0644 reset would break it.
  if [ -d "$target/deploy" ]; then
    find "$target/deploy" -maxdepth 1 -type f -name '*.sh' -exec chmod 0755 {} +
  fi
  chmod 0755 "$target"
  if [ -f "$target/.env.production" ]; then
    chown root:cqstapp "$target/.env.production"
    chmod 0640 "$target/.env.production"
  fi
  chown -R root:cqstapp "$target/.next"
  chmod -R u=rwX,g=rX,o= "$target/.next"
  install -d -o cqstapp -g cqstapp -m 0750 "$target/.next/cache"
  chown -R cqstapp:cqstapp "$target/.next/cache"
}

keep_newest() {
  local pattern=$1 keep=$2
  find "$RELEASES" -mindepth 1 -maxdepth 1 -type d -name "$pattern" -printf '%T@ %p\n' 2>/dev/null |
    sort -rn | tail -n "+$((keep + 1))" | cut -d' ' -f2- | xargs -r rm -rf
}

prune_releases() {
  # Staging never survives a run. One failed build and one manual rollback are
  # kept for diagnosis; older copies are pruned to bound disk use.
  find "$RELEASES" -mindepth 1 -maxdepth 1 -type d -name 'staging-*' -exec rm -rf {} + 2>/dev/null || true
  keep_newest 'failed-*' 1
  keep_newest 'rolled-back-*' 1
}

[ "$(id -u)" -eq 0 ] || die "run as root (systemctl and the root-owned tree need it)."

install -d -m 0755 "$RELEASES"

if [ "${1:-}" = "--rollback" ]; then
  [ -d "$PREVIOUS" ] || die "no previous release at $PREVIOUS; nothing to roll back to."
  log "stopping $SERVICE"
  systemctl stop "$SERVICE" 2>/dev/null || true
  BACKOUT="$RELEASES/rolled-back-$STAMP"
  if [ -d "$APP" ]; then
    mv "$APP" "$BACKOUT" || { systemctl start "$SERVICE" || true; die "could not move the current release aside."; }
  fi
  mv "$PREVIOUS" "$APP" || {
    if [ -d "$BACKOUT" ]; then mv "$BACKOUT" "$APP" || true; fi
    systemctl start "$SERVICE" || true
    die "could not restore $PREVIOUS; the current release was put back."
  }
  log "starting $SERVICE"
  systemctl start "$SERVICE" || true
  if wait_healthy; then
    echo "rollback: previous release is serving (replaced tree kept at $BACKOUT)"
    update_integrity
    exit 0
  fi
  systemctl --no-pager --lines=50 status "$SERVICE" >&2 || true
  die "rollback health check failed; inspect the service before retrying."
fi

TARBALL=${1:-/tmp/cqst-app.tgz}
[ -s "$TARBALL" ] || die "missing tarball: $TARBALL"
[ -f "$TARBALL" ] || die "not a regular file: $TARBALL"

[ -f "$APP/.env.production" ] || die "missing $APP/.env.production; create it before the first deploy (docs/DEPLOYMENT.md)."

FREE_KIB=$(df -Pk "$ROOT" | awk 'NR==2 {print $4}')
[ "${FREE_KIB:-0}" -ge "$MIN_FREE_KIB" ] ||
  die "not enough free space under $ROOT (have $(( ${FREE_KIB:-0} / 1024 )) MiB, need $((MIN_FREE_KIB / 1024)) MiB)."

STAGE=$(mktemp -d "$RELEASES/staging-$STAMP-XXXX")
cleanup() { rm -rf "$STAGE"; }
trap cleanup EXIT

log "extracting into $STAGE"
tar xzf "$TARBALL" -C "$STAGE"
[ -f "$STAGE/package.json" ] || die "tarball has no package.json; refusing to swap it in."
[ -f "$STAGE/package-lock.json" ] || die "tarball has no package-lock.json; npm ci cannot run."

# Next loads .env.local / .env.production.local ahead of .env.production, so a
# stale copy would inline an old NEXT_PUBLIC_BUILD_ID and silence the reload.
rm -f "$STAGE/.env.local" "$STAGE/.env.production.local"

# The runtime environment is deliberately not in the tarball. Carry the current
# one into the staged tree so the build inlines the same NEXT_PUBLIC_* values
# and the swap keeps the service working.
if [ -f "$APP/.env.production" ]; then
  cp -a "$APP/.env.production" "$STAGE/.env.production"
else
  echo "deploy-safe: warning: $APP/.env.production is missing; the new release will start unconfigured." >&2
fi

# A fresh build ID lets an open tab detect that its Server Action IDs are stale
# and reload once, instead of reporting a connection error on submit.
BUILD_ID=$(date -u +%Y%m%d%H%M%S)
if [ -f "$STAGE/.env.production" ]; then
  if grep -q '^NEXT_PUBLIC_BUILD_ID=' "$STAGE/.env.production"; then
    sed -i "s/^NEXT_PUBLIC_BUILD_ID=.*/NEXT_PUBLIC_BUILD_ID=$BUILD_ID/" "$STAGE/.env.production"
  else
    printf 'NEXT_PUBLIC_BUILD_ID=%s\n' "$BUILD_ID" >> "$STAGE/.env.production"
  fi
fi

# The APK is a build artifact, not source. Put it in place before `next build`
# so the public-file manifest includes it; the post-build copy keeps the tree
# complete for the static route as well.
if [ -f /opt/cqst-mobile/CQST_Portal.apk ]; then
  install -d -m 0755 "$STAGE/public/downloads"
  install -m 0644 /opt/cqst-mobile/CQST_Portal.apk "$STAGE/public/downloads/CQST_Portal.apk"
fi

log "installing dependencies (staged; the running release is untouched)"
(cd "$STAGE" && npm ci --no-audit --no-fund) > /var/log/cqst-npm-ci.log 2>&1 || {
  tail -30 /var/log/cqst-npm-ci.log >&2
  die "npm ci failed; the running release was not touched."
}

log "building (staged)"
(cd "$STAGE" && npm run build) > /var/log/cqst-build.log 2>&1 || {
  tail -50 /var/log/cqst-build.log >&2
  die "build failed; the running release was not touched."
}
[ -f "$STAGE/.next/BUILD_ID" ] || die "build produced no .next/BUILD_ID; refusing to swap it in."

# The signed APK is a build artifact, not source. Carry it into every release so
# a deploy never removes the Android download.
if [ -f /opt/cqst-mobile/CQST_Portal.apk ]; then
  install -d -m 0755 "$STAGE/public/downloads"
  install -m 0644 /opt/cqst-mobile/CQST_Portal.apk "$STAGE/public/downloads/CQST_Portal.apk"
fi

log "permissions"
apply_permissions "$STAGE"

log "stopping $SERVICE"
systemctl stop "$SERVICE" 2>/dev/null || true

# Capture the release that was serving. It is the rollback path for everything
# that follows. On a first deploy there is nothing to capture.
if [ -d "$APP" ]; then
  rm -rf "$PREVIOUS"
  if ! mv "$APP" "$PREVIOUS"; then
    systemctl start "$SERVICE" || true
    die "could not move the current release aside; the old release was started again."
  fi
fi

if ! mv "$STAGE" "$APP"; then
  if [ -d "$PREVIOUS" ]; then
    mv "$PREVIOUS" "$APP" || true
  fi
  systemctl start "$SERVICE" || true
  die "could not activate the new release; the previous one was put back."
fi

log "starting $SERVICE"
systemctl start "$SERVICE" || true

if wait_healthy && wait_serving_build; then
  echo "health: OK"
  update_integrity
  prune_releases
  exit 0
fi

echo "health check failed" >&2
systemctl --no-pager --lines=50 status "$SERVICE" >&2 || true

if [ ! -d "$PREVIOUS" ]; then
  echo "deploy-safe: no previous release to restore; $SERVICE is stopped for inspection." >&2
  exit 1
fi

log "rolling back to the previous release"
systemctl stop "$SERVICE" 2>/dev/null || true
FAILED="$RELEASES/failed-$STAMP"
rm -rf "$FAILED"
if ! mv "$APP" "$FAILED"; then
  systemctl start "$SERVICE" || true
  die "rollback could not move the failed release aside; the failed release was started again."
fi
if ! mv "$PREVIOUS" "$APP"; then
  die "rollback could not restore the previous release; the failed build is at $FAILED."
fi
systemctl start "$SERVICE" || true

if wait_healthy; then
  echo "rollback: previous release restored and healthy (failed build kept at $FAILED)" >&2
  update_integrity
else
  systemctl --no-pager --lines=50 status "$SERVICE" >&2 || true
  echo "rollback: the previous release also failed its health check; inspect $SERVICE before retrying." >&2
fi

exit 1
