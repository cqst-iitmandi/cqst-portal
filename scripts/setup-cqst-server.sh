#!/usr/bin/env bash
# ==============================================================================
# CQST GPU Workstation (172.18.72.31) - Lightweight HPC & Portal Setup Script
# Installs:
#   - tmux, screen, python3-pip, python3-venv (missing packages from Server Guide)
#   - Pueue (ultra-lightweight, fast Rust job scheduler with `cpu` and `gpu` queues)
# ==============================================================================
set -euo pipefail

echo "[1/4] Updating apt and installing tmux, screen, python3-pip, python3-venv..."
sudo apt-get update -y
sudo apt-get install -y tmux screen python3-pip python3-venv curl

echo "[2/4] Installing Pueue (lightweight Rust job scheduler)..."
ARCH="x86_64"
PUEUE_VER="v3.4.1"
curl -fsSL "https://github.com/Nukesor/pueue/releases/download/${PUEUE_VER}/pueue-linux-${ARCH}" -o /tmp/pueue
curl -fsSL "https://github.com/Nukesor/pueue/releases/download/${PUEUE_VER}/pueued-linux-${ARCH}" -o /tmp/pueued
sudo install -m 0755 /tmp/pueue /usr/local/bin/pueue
sudo install -m 0755 /tmp/pueued /usr/local/bin/pueued
rm -f /tmp/pueue /tmp/pueued

echo "[3/4] Starting pueued daemon and configuring CQST CPU/GPU fair-use queues..."
mkdir -p ~/.local/share/pueue
if ! pgrep -x pueued >/dev/null; then
  pueued -d
  sleep 1
fi

# Fair-use limits: 1 GPU job at a time (8 GB RTX A1000), up to 4 concurrent CPU jobs
pueue group add gpu || true
pueue parallel 1 --group gpu
pueue group add cpu || true
pueue parallel 4 --group cpu

echo "[4/4] Done! Verify with: pueue status"
pueue status
