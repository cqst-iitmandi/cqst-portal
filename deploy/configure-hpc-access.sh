#!/usr/bin/env bash
# HISTORICAL: superseded by deploy/configure-pueue-isolation.sh. The live host
# runs one Pueue daemon per login account, not a shared socket.
# =============================================================================
#  CQST - finish the HPC access layer on the workstation
#
#  - shared Pueue daemon on /run/pueue/pueue.socket (group cqst)
#  - client wrapper so every user reads /etc/pueue/pueue.yml
#  - cqst_prof / cqst_student in cqst, cqst-gpu, cqst-lab, cqst-nas
#  - per-user NAS directories under /srv/cqst/nas
#  - cpu (4 slots) and gpu (1 slot) queues
# =============================================================================
set -euo pipefail

echo "--- 1. shared Pueue config ---"
install -d -m 0755 /etc/pueue
cat > /etc/pueue/pueue.yml <<'YAML'
shared:
  pueue_directory: /var/lib/pueue
  runtime_directory: /run/pueue
  use_unix_socket: true
  unix_socket_path: /run/pueue/pueue.socket
daemon:
  pause_group_on_failure: false
YAML

install -d -o cqst_server -g cqst -m 2770 /var/lib/pueue
install -d -o cqst_server -g cqst -m 2770 /run/pueue

cat > /etc/tmpfiles.d/cqst-pueue.conf <<'TMP'
d /run/pueue 2770 cqst_server cqst -
TMP

cat > /etc/profile.d/cqst-pueue.sh <<'SH'
export PUEUE_CONFIG_PATH=/etc/pueue/pueue.yml
SH
chmod 0644 /etc/profile.d/cqst-pueue.sh

# Every shell (including non-login SSH commands) gets the shared config.
if ! grep -q '^PUEUE_CONFIG_PATH=' /etc/environment 2>/dev/null; then
  echo 'PUEUE_CONFIG_PATH=/etc/pueue/pueue.yml' >> /etc/environment
fi

# A wrapper keeps the stock binary and pins the shared config for all users.
if [ -x /usr/local/bin/pueue ] && [ ! -e /usr/local/bin/pueue.real ]; then
  mv /usr/local/bin/pueue /usr/local/bin/pueue.real
  cat > /usr/local/bin/pueue <<'WRAP'
#!/bin/sh
export PUEUE_CONFIG_PATH="${PUEUE_CONFIG_PATH:-/etc/pueue/pueue.yml}"
exec /usr/local/bin/pueue.real "$@"
WRAP
  chmod 0755 /usr/local/bin/pueue
fi

echo "--- 2. systemd drop-in ---"
install -d -m 0755 /etc/systemd/system/pueued.service.d
cat > /etc/systemd/system/pueued.service.d/10-cqst-shared.conf <<'CONF'
[Service]
Environment=PUEUE_CONFIG_PATH=/etc/pueue/pueue.yml
Group=cqst
UMask=0007
CONF

systemd-tmpfiles --create /etc/tmpfiles.d/cqst-pueue.conf
systemctl daemon-reload
systemctl restart pueued
sleep 2

echo "--- 3. groups and NAS ---"
usermod -aG cqst,cqst-gpu,cqst-lab,cqst-nas cqst_server
usermod -aG cqst,cqst-gpu,cqst-lab,cqst-nas cqst_prof
usermod -aG cqst,cqst-gpu,cqst-lab,cqst-nas cqst_student

for u in cqst_prof cqst_student; do
  install -d -o "$u" -g cqst-nas -m 2770 "/srv/cqst/nas/$u"
done

echo "--- 4. queues ---"
runuser -u cqst_server -- /usr/local/bin/pueue group add cpu --parallel 4 2>/dev/null || true
runuser -u cqst_server -- /usr/local/bin/pueue group add gpu --parallel 1 2>/dev/null || true

echo "--- 5. verification ---"
ls -l /run/pueue /run/pueue/pueue.socket 2>/dev/null || true
for u in cqst_prof cqst_student; do
  echo "user $u groups: $(id -nG "$u")"
  runuser -u "$u" -- /usr/local/bin/pueue status 2>&1 | head -4 || true
done
runuser -u cqst_server -- /usr/local/bin/pueue status 2>&1 | head -8
ls -ld /srv/cqst/nas/*
