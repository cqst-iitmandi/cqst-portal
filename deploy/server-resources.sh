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
pueue group 2>/dev/null || true
echo "--- nas ---"
ls -ld /srv/cqst/nas /srv/cqst/nas/*
echo "--- services ---"
systemctl is-active nginx pueued 2>/dev/null; pm2 list | sed -n '4,5p'
