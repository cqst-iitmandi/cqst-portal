#!/usr/bin/env bash
# Install the portal email outbox dispatcher timer. Run as root once.
#
# The service runs as `cqstapp`, the same user as the portal, because
# .env.production is root:cqstapp 0640. Running it as `cqst_server` made the
# dispatcher unable to read its own secret and made it exit 0 forever (audit 08
# §8). A root-owned EnvironmentFile can override the secret:
#
#   /etc/cqst/email-dispatch.env   (root:cqstapp 0640, contains CRON_SECRET=…)
set -euo pipefail

APP=/opt/cqst-services/cqst-portal
RUN_USER=cqstapp
ENV_FILE="$APP/.env.production"
OVERRIDE_FILE=/etc/cqst/email-dispatch.env

[ "$(id -u)" -eq 0 ] || { echo "install-email-timer: run as root." >&2; exit 1; }
getent passwd "$RUN_USER" >/dev/null || {
  echo "install-email-timer: user $RUN_USER does not exist." >&2
  exit 1
}

chmod 0755 "$APP/deploy/dispatch-mail.sh"

install -d -o root -g "$RUN_USER" -m 0750 /etc/cqst

# The unit must be able to read a secret, or every run would fail. Refuse to
# install a timer that can only report failure.
HAVE_SECRET=0
if [ -r "$ENV_FILE" ] && runuser -u "$RUN_USER" -- test -r "$ENV_FILE"; then
  if runuser -u "$RUN_USER" -- grep -qE '^CRON_SECRET=.+' "$ENV_FILE"; then
    HAVE_SECRET=1
  fi
elif [ -r "$OVERRIDE_FILE" ] && runuser -u "$RUN_USER" -- grep -qE '^CRON_SECRET=.+' "$OVERRIDE_FILE"; then
  HAVE_SECRET=1
fi

if [ "$HAVE_SECRET" -ne 1 ]; then
  echo "install-email-timer: $RUN_USER cannot read CRON_SECRET." >&2
  echo "install-email-timer: run 'sudo bash $APP/deploy/set-cron-secret.sh'," >&2
  echo "install-email-timer: or write CRON_SECRET to $OVERRIDE_FILE (root:$RUN_USER 0640)." >&2
  exit 1
fi

cat > /etc/systemd/system/cqst-email-dispatch.service <<SERVICE
[Unit]
Description=CQST Portal email outbox dispatcher
After=network-online.target
Wants=network-online.target

[Service]
Type=oneshot
User=$RUN_USER
Group=$RUN_USER
WorkingDirectory=$APP
EnvironmentFile=-$OVERRIDE_FILE
ExecStart=$APP/deploy/dispatch-mail.sh
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=full
ProtectHome=read-only
TimeoutStartSec=90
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
