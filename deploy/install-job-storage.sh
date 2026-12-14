#!/usr/bin/env bash
# Prepare per-job scratch storage and a seven-day cleanup timer.
set -euo pipefail

install -d -o root -g cqst-nas -m 2770 /srv/cqst/jobs
for ACCOUNT in cqst_prof cqst_student; do
  install -d -o "$ACCOUNT" -g cqst-nas -m 2770 "/srv/cqst/jobs/$ACCOUNT"
done
install -m 0755 /opt/cqst-services/cqst-portal/deploy/cqst-job-gc.sh /usr/local/sbin/cqst-job-gc

cat > /etc/systemd/system/cqst-job-gc.service <<'SERVICE'
[Unit]
Description=Remove CQST per-job scratch data older than 7 days

[Service]
Type=oneshot
ExecStart=/usr/local/sbin/cqst-job-gc
SERVICE

cat > /etc/systemd/system/cqst-job-gc.timer <<'TIMER'
[Unit]
Description=Daily CQST job-storage cleanup

[Timer]
OnCalendar=*-*-* 03:15:00
Persistent=true
RandomizedDelaySec=300

[Install]
WantedBy=timers.target
TIMER

systemctl daemon-reload
systemctl enable --now cqst-job-gc.timer
systemctl list-timers cqst-job-gc.timer --no-pager
