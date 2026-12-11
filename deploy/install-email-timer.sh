#!/usr/bin/env bash
# Install the portal email outbox dispatcher timer. Run as root once.
set -euo pipefail

chmod 0755 /opt/cqst-services/cqst-portal/deploy/dispatch-mail.sh

cat > /etc/systemd/system/cqst-email-dispatch.service <<'SERVICE'
[Unit]
Description=CQST Portal email outbox dispatcher
After=network-online.target
Wants=network-online.target

[Service]
Type=oneshot
User=cqst_server
WorkingDirectory=/opt/cqst-services/cqst-portal
ExecStart=/opt/cqst-services/cqst-portal/deploy/dispatch-mail.sh
SERVICE

cat > /etc/systemd/system/cqst-email-dispatch.timer <<'TIMER'
[Unit]
Description=Run the CQST Portal email outbox dispatcher every two minutes

[Timer]
OnBootSec=2min
OnUnitActiveSec=2min
Unit=cqst-email-dispatch.service

[Install]
WantedBy=timers.target
TIMER

systemctl daemon-reload
systemctl enable --now cqst-email-dispatch.timer
systemctl list-timers cqst-email-dispatch.timer --no-pager || true
