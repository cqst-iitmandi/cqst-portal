#!/usr/bin/env bash
set -uo pipefail
echo "--- os ---"
. /etc/os-release && echo "$PRETTY_NAME"
uname -r
echo "--- cpu ---"
lscpu | grep -E 'Model name|^CPU\(s\)|Thread|Core|Socket|MHz' | head -8
echo "--- memory ---"
free -h
echo "--- gpu ---"
nvidia-smi --query-gpu=name,memory.total,driver_version --format=csv,noheader 2>/dev/null || echo no-nvidia-smi
echo "--- disk ---"
df -h / /srv 2>/dev/null || df -h /
lsblk -d -o NAME,SIZE,MODEL 2>/dev/null | head -5
echo "--- render/versions ---"
node -v; npm -v; python3 --version; pueue --version 2>/dev/null; docker --version 2>/dev/null
echo "--- queues ---"
for ACCOUNT in cqst_prof cqst_student; do
  CONF="/home/$ACCOUNT/.config/pueue/pueue.yml"
  echo "[$ACCOUNT]"
  runuser -u "$ACCOUNT" -- env -i HOME="/home/$ACCOUNT" USER="$ACCOUNT" \
    LOGNAME="$ACCOUNT" PATH=/usr/local/bin:/usr/bin:/bin \
    PUEUE_CONFIG_PATH="$CONF" pueue -c "$CONF" group 2>/dev/null || true
done
echo "--- nas ---"
ls -ld /srv/cqst/nas /srv/cqst/nas/*
echo "--- quotas ---"
repquota -s / 2>/dev/null | grep -E 'cqst_prof|cqst_student|cqst_server' || true
echo "--- services ---"
systemctl is-active nginx cqst-portal jupyterhub pueued@cqst_prof pueued@cqst_student 2>/dev/null
