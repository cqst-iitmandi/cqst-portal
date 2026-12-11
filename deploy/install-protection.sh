#!/usr/bin/env bash
# Install backups, integrity checks and the protected runtime user.
# Run once as root. Idempotent.
set -euo pipefail

APP=/opt/cqst-services/cqst-portal
DEPLOY="$APP/deploy"

install -m 0755 "$DEPLOY/cqst-backup" /usr/local/sbin/cqst-backup
install -m 0755 "$DEPLOY/cqst-restore" /usr/local/sbin/cqst-restore
install -m 0755 "$DEPLOY/cqst-integrity" /usr/local/sbin/cqst-integrity

cat > /etc/systemd/system/cqst-backup.service <<'SERVICE'
[Unit]
Description=CQST portal backup
After=docker.service
Requires=docker.service

[Service]
Type=oneshot
ExecStart=/usr/local/sbin/cqst-backup
Nice=10
IOSchedulingClass=best-effort
IOSchedulingPriority=7
SERVICE

cat > /etc/systemd/system/cqst-backup.timer <<'TIMER'
[Unit]
Description=Nightly CQST portal backup

[Timer]
OnCalendar=*-*-* 02:30:00
Persistent=true
RandomizedDelaySec=300

[Install]
WantedBy=timers.target
TIMER

cat > /etc/systemd/system/cqst-integrity.service <<'SERVICE'
[Unit]
Description=CQST portal file-integrity check

[Service]
Type=oneshot
ExecStart=/usr/local/sbin/cqst-integrity
SERVICE

cat > /etc/systemd/system/cqst-integrity.timer <<'TIMER'
[Unit]
Description=Hourly CQST portal file-integrity check

[Timer]
OnCalendar=hourly
Persistent=true
RandomizedDelaySec=120

[Install]
WantedBy=timers.target
TIMER

systemctl daemon-reload
systemctl enable --now cqst-backup.timer cqst-integrity.timer

# ---------------------------------------------------------------------------
# Protected runtime account
# ---------------------------------------------------------------------------
if ! id cqstapp >/dev/null 2>&1; then
  useradd --system --home-dir /home/cqstapp --shell /usr/sbin/nologin \
    --user-group --comment 'CQST portal runtime' cqstapp
fi
install -d -o cqstapp -g cqstapp -m 0700 /home/cqstapp

# Stop the old service before the port is reused.
runuser -u cqst_server -- pm2 stop cqst-nextjs >/dev/null 2>&1 || true
runuser -u cqst_server -- pm2 delete cqst-nextjs >/dev/null 2>&1 || true
runuser -u cqst_server -- pm2 save --force >/dev/null 2>&1 || true

# The source is root-owned and read-only to the runtime account.
chown root:root /opt/cqst-services
chmod 0755 /opt/cqst-services
chown -R root:root "$APP"
find "$APP" -type d -exec chmod 0755 {} +
find "$APP" -type f -exec chmod 0644 {} +
# npm's launchers must stay executable for the runtime user.
if [ -d "$APP/node_modules/.bin" ]; then
  chmod 0755 "$APP/node_modules/.bin/"* 2>/dev/null || true
fi
chmod 0755 "$APP/node_modules/next/dist/bin/next" 2>/dev/null || true
chmod 0755 "$APP"
chown root:cqstapp "$APP/.env.production"
chmod 0640 "$APP/.env.production"

# Next.js needs a writable image/route cache, nothing else.
chown -R root:cqstapp "$APP/.next"
chmod -R u=rwX,g=rX,o= "$APP/.next"
install -d -o cqstapp -g cqstapp -m 0750 "$APP/.next/cache"
find "$APP/.next/cache" -mindepth 1 -exec chown -R cqstapp:cqstapp {} +

# The shared Pueue state and the old backup archives are root-only.
chown -R root:root /home/cqst_server/backups 2>/dev/null || true
chmod -R go-rwx /home/cqst_server/backups 2>/dev/null || true

# The web account must not be able to become root through Docker.
gpasswd -d cqst_server docker >/dev/null 2>&1 || true

# Start the systemd service as the unprivileged runtime user.
if [ ! -f /etc/systemd/system/cqst-portal.service ]; then
  bash "$DEPLOY/switch-to-systemd.sh"
else
  systemctl restart cqst-portal
fi

sleep 5
if ! curl -fsS http://127.0.0.1:3000/api/health >/dev/null; then
  echo "portal health check failed after runtime migration" >&2
  systemctl --no-pager --lines=60 status cqst-portal >&2 || true
  exit 1
fi

/usr/local/sbin/cqst-integrity --update
/usr/local/sbin/cqst-integrity

echo "--- runtime ---"
ps -eo user=,cmd= | awk '/next-server/ && !/awk/ {print}'
echo "--- groups ---"
getent group docker
echo "--- timers ---"
systemctl list-timers cqst-backup.timer cqst-integrity.timer --no-pager
