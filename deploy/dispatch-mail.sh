#!/usr/bin/env bash
# Drain queued/failed mail from the portal outbox. Installed as a systemd timer
# by deploy/install-email-timer.sh and run as `cqstapp`, the user that owns the
# runtime environment.
#
# The outbox stalling is invisible in the UI (the event is already recorded), so
# this script must never exit 0 when it has no secret. Any failure here surfaces
# in `systemctl status cqst-email-dispatch` and `journalctl -u cqst-email-dispatch`.
set -euo pipefail

APP=/opt/cqst-services/cqst-portal
cd "$APP"

# The systemd unit can hand us the secret through a root-owned EnvironmentFile;
# the deployed layout keeps it in .env.production (root:cqstapp 0640). Docker
# keeps a separate deploy/.env. Prefer the environment, then the files.
ENV_FILE=${CQST_ENV_FILE:-}
if [ -z "$ENV_FILE" ]; then
  for candidate in "$APP/.env.production" "$APP/deploy/.env"; do
    if [ -e "$candidate" ]; then
      ENV_FILE=$candidate
      break
    fi
  done
fi

SECRET=${CRON_SECRET:-}

if [ -z "$SECRET" ]; then
  if [ -z "$ENV_FILE" ] || [ ! -e "$ENV_FILE" ]; then
    echo "dispatch-mail: no environment file found (looked for .env.production and deploy/.env)." >&2
    echo "dispatch-mail: provide CRON_SECRET through the systemd EnvironmentFile, or run deploy/set-cron-secret.sh." >&2
    exit 1
  fi

  if [ ! -r "$ENV_FILE" ]; then
    echo "dispatch-mail: cannot read $ENV_FILE as $(id -un)." >&2
    echo "dispatch-mail: run the unit as cqstapp (owner group of the file) or set CRON_SECRET in /etc/cqst/email-dispatch.env." >&2
    exit 1
  fi

  SECRET="$(grep -E '^CRON_SECRET=' "$ENV_FILE" | head -1 | cut -d= -f2- | tr -d '\r' || true)"
  # Tolerate a quoted value without pulling in a sed expression that fights the
  # shell over quote characters.
  SECRET="${SECRET%\"}"
  SECRET="${SECRET#\"}"
  SECRET="${SECRET%\'}"
  SECRET="${SECRET#\'}"

  if [ -z "$SECRET" ]; then
    echo "dispatch-mail: CRON_SECRET is missing or empty in $ENV_FILE." >&2
    echo "dispatch-mail: run deploy/set-cron-secret.sh to add it." >&2
    exit 1
  fi
fi

# curl -f turns an HTTP 401/500/503 from the dispatcher into a non-zero exit, so
# systemd records a failed unit instead of a silent success.
curl --fail --silent --show-error --max-time 60 \
  -H "Authorization: Bearer $SECRET" \
  http://127.0.0.1:3000/api/cron/dispatch > /dev/null
