#!/usr/bin/env bash
# Replace the single shared Pueue daemon with one daemon per login account.
#
# The old daemon ran as cqst_server, so every member's job executed with the
# web-server account's access to the portal source and environment. Per-account
# daemons keep a job inside the same shared Linux account the member already
# uses over SSH.
#
# Run as root. Idempotent.
set -euo pipefail

PUEUE=/usr/local/bin/pueue
PUEUED=/usr/local/bin/pueued
HELPER=/usr/local/sbin/cqst-pueue

install -d -o root -g root -m 0755 /run/pueue
install -m 0755 "$(dirname "$0")/cqst-pueue" "$HELPER"

cat > /etc/systemd/system/pueued@.service <<'SERVICE'
[Unit]
Description=CQST Pueue daemon for %i
After=network.target

[Service]
Type=simple
User=%i
Group=%i
RuntimeDirectory=pueue/%i
RuntimeDirectoryMode=0700
Environment=PUEUE_CONFIG_PATH=/home/%i/.config/pueue/pueue.yml
ExecStart=/usr/local/bin/pueued --config /home/%i/.config/pueue/pueue.yml
Restart=on-failure
RestartSec=3

[Install]
WantedBy=multi-user.target
SERVICE

for ACCOUNT in cqst_prof cqst_student; do
  HOME_DIR="/home/$ACCOUNT"
  CONF_DIR="$HOME_DIR/.config/pueue"
  STATE_DIR="$HOME_DIR/.local/share/pueue"

  install -d -o "$ACCOUNT" -g "$ACCOUNT" -m 0700 "$CONF_DIR" "$STATE_DIR"
  install -d -o "$ACCOUNT" -g "$ACCOUNT" -m 0755 "$HOME_DIR/pueue-logs"

  cat > "$CONF_DIR/pueue.yml" <<YAML
client:
  restart_in_place: false
  read_local_logs: true
  show_confirmation_questions: false
  show_expanded_aliases: false
  dark_mode: false
  max_status_lines: null
  status_time_format: '%H:%M:%S'
  status_datetime_format: |-
    %Y-%m-%d
    %H:%M:%S
daemon:
  pause_group_on_failure: false
  pause_all_on_failure: false
  callback: null
  env_vars: {}
  callback_log_lines: 10
  shell_command: null
shared:
  pueue_directory: $STATE_DIR
  runtime_directory: /run/pueue/$ACCOUNT
  alias_file: null
  use_unix_socket: true
  unix_socket_path: /run/pueue/$ACCOUNT/pueue.socket
  host: 127.0.0.1
  port: '6924'
  pid_path: /run/pueue/$ACCOUNT/pueue.pid
  daemon_cert: null
  daemon_key: null
  shared_secret_path: null
profiles: {}
YAML

  chown "$ACCOUNT:$ACCOUNT" "$CONF_DIR/pueue.yml"
  chmod 0600 "$CONF_DIR/pueue.yml"

  # Plain `pueue` in an interactive shell must talk to this account's daemon.
  if ! grep -q 'CQST Pueue configuration' "$HOME_DIR/.bashrc"; then
    cat >> "$HOME_DIR/.bashrc" <<BASHRC

# CQST Pueue configuration (one daemon per login account)
export PUEUE_CONFIG_PATH="$CONF_DIR/pueue.yml"
BASHRC
  fi
done

systemctl daemon-reload

# Retire the shared daemon that ran as cqst_server.
systemctl disable --now pueued.service 2>/dev/null || true
rm -f /run/pueue/pueue.socket /run/pueue/pueue.pid

systemctl enable --now pueued@cqst_prof.service pueued@cqst_student.service

for ACCOUNT in cqst_prof cqst_student; do
  CONF="/home/$ACCOUNT/.config/pueue/pueue.yml"
  for i in $(seq 1 30); do
    [ -S "/run/pueue/$ACCOUNT/pueue.socket" ] && break
    sleep 1
  done
  runuser -u "$ACCOUNT" -- "$PUEUE" -c "$CONF" group add cpu 2>/dev/null || true
  runuser -u "$ACCOUNT" -- "$PUEUE" -c "$CONF" group add gpu 2>/dev/null || true
  runuser -u "$ACCOUNT" -- "$PUEUE" -c "$CONF" parallel 4 --group cpu >/dev/null
  runuser -u "$ACCOUNT" -- "$PUEUE" -c "$CONF" parallel 1 --group gpu >/dev/null
  echo "--- $ACCOUNT ---"
  runuser -u "$ACCOUNT" -- "$PUEUE" -c "$CONF" status | sed -n '1,12p'
done

# The web process may run exactly this helper as root, nothing else.
cat > /etc/sudoers.d/cqst-pueue <<'SUDOERS'
cqst_server ALL=(root) NOPASSWD: /usr/local/sbin/cqst-pueue
cqstapp ALL=(root) NOPASSWD: /usr/local/sbin/cqst-pueue
SUDOERS
chmod 0440 /etc/sudoers.d/cqst-pueue
visudo -cf /etc/sudoers.d/cqst-pueue >/dev/null

echo "Pueue isolation configured."
