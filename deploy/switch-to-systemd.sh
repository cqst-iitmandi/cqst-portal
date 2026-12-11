#!/usr/bin/env bash
# Run the portal directly under systemd instead of PM2.
#
# PM2's systemd unit cannot reliably own its PID file when a daemon is already
# running, and the runtime user only needs one long-lived Node process. A plain
# service is easier to protect and to restart after a restore.
set -euo pipefail
APP=/opt/cqst-services/cqst-portal

cat > /etc/systemd/system/cqst-portal.service <<'SERVICE'
[Unit]
Description=CQST Portal (Next.js)
After=network-online.target docker.service
Wants=network-online.target

[Service]
Type=simple
User=cqstapp
Group=cqstapp
WorkingDirectory=/opt/cqst-services/cqst-portal
Environment=NODE_ENV=production
Environment=PORT=3000
Environment=NEXT_TELEMETRY_DISABLED=1
ExecStart=/opt/cqst-services/cqst-portal/node_modules/.bin/next start -p 3000
Restart=always
RestartSec=3
KillSignal=SIGINT
TimeoutStopSec=30
LimitNOFILE=65535
PrivateTmp=true
ProtectSystem=full
ProtectHome=read-only
ReadWritePaths=/opt/cqst-services/cqst-portal/.next/cache

[Install]
WantedBy=multi-user.target
SERVICE

systemctl daemon-reload
systemctl disable --now pm2-cqstapp >/dev/null 2>&1 || true
runuser -u cqstapp -- env HOME=/home/cqstapp \
  PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin \
  pm2 kill >/dev/null 2>&1 || true
rm -f /etc/systemd/system/pm2-cqstapp.service

systemctl enable --now cqst-portal.service
sleep 6
systemctl --no-pager --lines=20 status cqst-portal.service
curl -fsS http://127.0.0.1:3000/api/health
echo
