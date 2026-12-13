#!/usr/bin/env bash
# Add CRON_SECRET to the runtime environment without locking the app out of it.
#
# The systemd deployment reads .env.production as user cqstapp, so the file must
# stay root:cqstapp 0640 — exactly what deploy/deploy-safe.sh installs and what
# deploy/cqst-integrity verifies. `chmod 600` here would make `next start` lose
# every secret on the next restart (audit 08 §9).
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

# systemd deploy uses .env.production; the Docker stack uses deploy/.env.
ENV_FILE="$ROOT/.env.production"
SYSTEMD_ENV=1
if [ ! -f "$ENV_FILE" ]; then
  ENV_FILE="$ROOT/deploy/.env"
  SYSTEMD_ENV=0
fi

[ -f "$ENV_FILE" ] || {
  echo "set-cron-secret: no environment file at $ROOT/.env.production or $ROOT/deploy/.env" >&2
  echo "set-cron-secret: create it first (see docs/DEPLOYMENT.md) and re-run." >&2
  exit 1
}

if [ "$SYSTEMD_ENV" -eq 1 ] && [ "$(id -u)" -ne 0 ]; then
  echo "set-cron-secret: run as root so $ENV_FILE stays root:cqstapp 0640." >&2
  exit 1
fi

# Appending keeps the existing mode, but an earlier run of the old script may
# have left the app env at 0600. Repair it on every invocation, including the
# "already set" path, so a restart can still read the file.
fix_env_permissions() {
  if [ "$SYSTEMD_ENV" -eq 1 ]; then
    if [ "$(id -u)" -eq 0 ]; then
      if ! chown root:cqstapp "$ENV_FILE" 2>/dev/null; then
        echo "set-cron-secret: warning: could not chown $ENV_FILE to root:cqstapp." >&2
      fi
    fi
    chmod 0640 "$ENV_FILE"
  else
    # deploy/.env is read by Docker Compose only; keep it private to its owner.
    chmod 0600 "$ENV_FILE"
  fi
}

if grep -qE '^CRON_SECRET=.+' "$ENV_FILE"; then
  fix_env_permissions
  echo "CRON_SECRET already set in $ENV_FILE (permissions confirmed)"
  exit 0
fi
if grep -qE '^CRON_SECRET=' "$ENV_FILE"; then
  echo "set-cron-secret: CRON_SECRET exists but is empty in $ENV_FILE." >&2
  echo "set-cron-secret: remove that line, then re-run so the new value is picked up." >&2
  exit 1
fi

SECRET=$(openssl rand -hex 32)
printf 'CRON_SECRET=%s\n' "$SECRET" >> "$ENV_FILE"
fix_env_permissions

if [ "$SYSTEMD_ENV" -eq 1 ]; then
  echo "CRON_SECRET added to $ENV_FILE (root:cqstapp 0640)"
else
  echo "CRON_SECRET added to $ENV_FILE (0600)"
fi
