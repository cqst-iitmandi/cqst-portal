#!/usr/bin/env bash
# Safe production deploy. Run as root from anywhere:
#   bash deploy/deploy-safe.sh /tmp/cqst-app.tgz
#
# The application tree is root-owned and the runtime is an unprivileged system
# user, so a normal account cannot edit the running site. This script performs
# the privileged parts (extract, install, build, permissions, restart).
set -euo pipefail

APP=/opt/cqst-services/cqst-portal
TARBALL=${1:-/tmp/cqst-app.tgz}
SERVICE=cqst-portal

[ -s "$TARBALL" ] || { echo "missing tarball: $TARBALL" >&2; exit 1; }

echo "--- stopping $SERVICE ---"
systemctl stop "$SERVICE" 2>/dev/null || true

echo "--- extracting ---"
tar xzf "$TARBALL" -C "$APP"

cd "$APP"

echo "--- installing dependencies ---"
npm ci --no-audit --no-fund >/var/log/cqst-npm-ci.log 2>&1 || { tail -30 /var/log/cqst-npm-ci.log; exit 1; }

echo "--- building ---"
npm run build >/var/log/cqst-build.log 2>&1 || { tail -50 /var/log/cqst-build.log; exit 1; }

echo "--- permissions ---"
chown root:root /opt/cqst-services
chmod 0755 /opt/cqst-services
chown -R root:root "$APP"
find "$APP" -type d -exec chmod 0755 {} +
find "$APP" -type f -exec chmod 0644 {} +
[ -d "$APP/node_modules/.bin" ] && chmod 0755 "$APP/node_modules/.bin/"* 2>/dev/null || true
chmod 0755 "$APP/node_modules/next/dist/bin/next" 2>/dev/null || true
chmod 0755 "$APP"
chown root:cqstapp "$APP/.env.production"
chmod 0640 "$APP/.env.production"
chown -R root:cqstapp "$APP/.next"
chmod -R u=rwX,g=rX,o= "$APP/.next"
install -d -o cqstapp -g cqstapp -m 0750 "$APP/.next/cache"

echo "--- starting ---"
systemctl start "$SERVICE"

for i in $(seq 1 30); do
  if curl -fsS http://127.0.0.1:3000/api/health >/dev/null 2>&1; then
    echo "health: OK"
    /usr/local/sbin/cqst-integrity --update
    /usr/local/sbin/cqst-integrity
    exit 0
  fi
  sleep 2
done

echo "health check failed" >&2
systemctl --no-pager --lines=50 status "$SERVICE" >&2 || true
exit 1
