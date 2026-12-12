#!/usr/bin/env bash
# HISTORICAL (pre-2026-12-11): bare-host provisioning script, not the current
# one-time setup. It creates the old single shared Pueue daemon as `cqst_server`;
# the live host uses one daemon per login account. Do not re-run it there.
# Replacement: deploy/configure-pueue-isolation.sh, deploy/enable-quotas.sh and
# deploy/install-jupyterhub.sh (see docs/DEPLOYMENT.md).
# ==============================================================================
# CQST GPU workstation / portal server — one-time, idempotent provisioning
#
# Target: the single on-premise server documented in docs/DEPLOYMENT.md
#   (AMD EPYC 9534, 128 threads, 30 GiB RAM, NVIDIA RTX A1000 8 GB).
#
# Kept for a bare-host rebuild only. On the current host use the replacement
# scripts listed above; every step here checks before it changes anything.
#
# Usage:
#   sudo bash deploy/setup-cqst-server.sh                  # base setup
#   sudo APPLY_SSH_HARDENING=1 bash deploy/setup-cqst-server.sh
#   sudo INSTALL_JUPYTERHUB=1 bash deploy/setup-cqst-server.sh
#
# The portal NEVER runs this script. An administrator downloads it, reads it,
# and runs it by hand. Runbook: docs/SERVER-PROVISIONING.md
#
# Knobs (environment):
#   CQST_ROOT              default /srv/cqst
#   CQST_NAS_DIR           default $CQST_ROOT/nas
#   PUEUE_USER             Linux account that owns the Pueue daemon and shares
#                          the socket with the portal (default cqst_server)
#   PUEUE_VERSION          default v3.4.1
#   PUEUE_CPU_SLOTS        concurrent CPU jobs in the `cpu` group (default 4)
#   PUEUE_GPU_SLOTS        concurrent jobs in the `gpu` group (default 1)
#   APPLY_SSH_HARDENING    1 to write the sshd drop-in (default 0)
#   SSH_HARDENING_FORCE    1 to apply SSH hardening with no key found (danger)
#   INSTALL_JUPYTERHUB     1 to install JupyterHub, disabled by default
#   JUPYTERHUB_ADMINS      comma-separated hub admins (default $PUEUE_USER)
#   JUPYTERHUB_PORT        loopback port for the hub (default 8000)
#   CQST_SKIP_APT_UPDATE   1 to skip apt-get update
#
# No secrets are stored here and nothing here talks to the portal database.
# ==============================================================================
set -euo pipefail

CQST_ROOT="${CQST_ROOT:-/srv/cqst}"
CQST_NAS_DIR="${CQST_NAS_DIR:-${CQST_ROOT}/nas}"
PUEUE_USER="${PUEUE_USER:-cqst_server}"
PUEUE_VERSION="${PUEUE_VERSION:-v3.4.1}"
PUEUE_CPU_SLOTS="${PUEUE_CPU_SLOTS:-4}"
PUEUE_GPU_SLOTS="${PUEUE_GPU_SLOTS:-1}"
APPLY_SSH_HARDENING="${APPLY_SSH_HARDENING:-0}"
SSH_HARDENING_FORCE="${SSH_HARDENING_FORCE:-0}"
INSTALL_JUPYTERHUB="${INSTALL_JUPYTERHUB:-0}"
JUPYTERHUB_ADMINS="${JUPYTERHUB_ADMINS:-${PUEUE_USER}}"
JUPYTERHUB_PORT="${JUPYTERHUB_PORT:-8000}"
CQST_SKIP_APT_UPDATE="${CQST_SKIP_APT_UPDATE:-0}"

CQST_GROUPS=(cqst cqst-gpu cqst-lab cqst-nas)
SSHD_DROPIN="/etc/ssh/sshd_config.d/99-cqst-hardening.conf"
PUEUE_UNIT="/etc/systemd/system/pueued.service"
JH_VENV="/opt/cqst/jupyterhub/venv"
JH_CONF_DIR="/etc/jupyterhub"
JH_STATE_DIR="/var/lib/jupyterhub"

log()  { printf '[cqst-setup %s] %s\n' "$(date -u +%H:%M:%SZ)" "$*"; }
warn() { printf '[cqst-setup %s] WARN: %s\n' "$(date -u +%H:%M:%SZ)" "$*" >&2; }
die()  { printf '[cqst-setup %s] ERROR: %s\n' "$(date -u +%H:%M:%SZ)" "$*" >&2; exit 1; }

step() { printf '\n=== %s ===\n' "$*"; }

[[ "${EUID:-$(id -u)}" -eq 0 ]] || die "run as root: sudo bash $0"

# ── 1. Packages ───────────────────────────────────────────────────────────────
step "1/8 Packages (tmux, screen, Python, Pueue prerequisites, quota tools)"

export DEBIAN_FRONTEND=noninteractive
if [[ "$CQST_SKIP_APT_UPDATE" != "1" ]]; then
  apt-get update -y
else
  log "skipping apt-get update (CQST_SKIP_APT_UPDATE=1)"
fi

apt-get install -y \
  ca-certificates curl gnupg git \
  tmux screen python3 python3-pip python3-venv \
  rsync acl quota jq

log "packages present: $(tmux -V 2>/dev/null || echo tmux?), $(python3 --version 2>&1)"

# ── 2. System groups ──────────────────────────────────────────────────────────
step "2/8 System groups: ${CQST_GROUPS[*]}"

for g in "${CQST_GROUPS[@]}"; do
  if getent group "$g" >/dev/null; then
    log "group $g already exists"
  else
    groupadd --system "$g"
    log "group $g created"
  fi
done

# ── 3. Pueue daemon + fair-use groups ─────────────────────────────────────────
step "3/8 Pueue (binary, systemd unit, cpu/gpu groups)"

case "$(uname -m)" in
  x86_64)  PUEUE_ARCH="x86_64" ;;
  aarch64) PUEUE_ARCH="aarch64" ;;
  *)       die "unsupported architecture: $(uname -m)" ;;
esac

need_pueue=1
if command -v pueue >/dev/null && command -v pueued >/dev/null; then
  installed_version="$(pueue --version 2>/dev/null | awk '{print $2}')"
  if [[ "$installed_version" == "${PUEUE_VERSION#v}" ]]; then
    need_pueue=0
    log "pueue ${installed_version} already installed"
  else
    log "upgrading pueue ${installed_version:-unknown} -> ${PUEUE_VERSION#v}"
  fi
fi

if [[ "$need_pueue" -eq 1 ]]; then
  tmpdir="$(mktemp -d)"
  trap 'rm -rf "$tmpdir"' EXIT
  base="https://github.com/Nukesor/pueue/releases/download/${PUEUE_VERSION}"
  curl -fsSL "${base}/pueue-linux-${PUEUE_ARCH}"  -o "$tmpdir/pueue"
  curl -fsSL "${base}/pueued-linux-${PUEUE_ARCH}" -o "$tmpdir/pueued"
  install -m 0755 "$tmpdir/pueue"  /usr/local/bin/pueue
  install -m 0755 "$tmpdir/pueued" /usr/local/bin/pueued
  rm -rf "$tmpdir"
  trap - EXIT
  log "pueue installed: $(pueue --version 2>/dev/null || echo unknown)"
fi

# The daemon must run as the account that submits jobs (the portal's PM2 user),
# because Pueue's socket lives in that user's XDG runtime directory.
if ! getent passwd "$PUEUE_USER" >/dev/null; then
  fallback="${SUDO_USER:-}"
  if [[ -n "$fallback" ]] && getent passwd "$fallback" >/dev/null; then
    warn "PUEUE_USER=$PUEUE_USER does not exist; using $fallback instead"
    PUEUE_USER="$fallback"
  else
    warn "PUEUE_USER=$PUEUE_USER does not exist and no sudo user to fall back to"
    warn "skipping pueued.service — set PUEUE_USER and re-run"
  fi
fi

if getent passwd "$PUEUE_USER" >/dev/null; then
  pueue_home="$(getent passwd "$PUEUE_USER" | cut -d: -f6)"
  pueue_group="$(id -gn "$PUEUE_USER")"

  unit_tmp="$(mktemp)"
  cat > "$unit_tmp" <<EOF
[Unit]
Description=CQST Pueue daemon (fair-use queue for portal compute jobs)
Documentation=file:///opt/cqst-services/cqst-portal/docs/SERVER-PROVISIONING.md
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=$PUEUE_USER
Group=$pueue_group
Environment=HOME=$pueue_home
Environment=XDG_DATA_HOME=$pueue_home/.local/share
WorkingDirectory=$pueue_home
ExecStart=/usr/local/bin/pueued
Restart=on-failure
RestartSec=5
NoNewPrivileges=yes
PrivateTmp=yes

[Install]
WantedBy=multi-user.target
EOF

  if cmp -s "$unit_tmp" "$PUEUE_UNIT"; then
    log "$PUEUE_UNIT unchanged"
    rm -f "$unit_tmp"
  else
    install -m 0644 "$unit_tmp" "$PUEUE_UNIT"
    rm -f "$unit_tmp"
    systemctl daemon-reload
    log "wrote $PUEUE_UNIT"
  fi

  systemctl enable pueued.service >/dev/null 2>&1 || warn "could not enable pueued.service"
  if systemctl is-active --quiet pueued.service; then
    log "pueued.service already running (left alone so queued jobs survive)"
  else
    systemctl start pueued.service || warn "pueued.service failed to start; see: journalctl -u pueued -n 50"
  fi

  # Wait for the socket before creating groups.
  pueue_ready=0
  for _ in $(seq 1 30); do
    if runuser -u "$PUEUE_USER" -- pueue status >/dev/null 2>&1; then
      pueue_ready=1
      break
    fi
    sleep 1
  done

  if [[ "$pueue_ready" -eq 1 ]]; then
    ensure_pueue_group() {
      local group="$1" slots="$2"
      # `group add` exits non-zero when the group already exists — idempotent.
      runuser -u "$PUEUE_USER" -- pueue group add "$group" >/dev/null 2>&1 || true
      runuser -u "$PUEUE_USER" -- pueue parallel "$slots" --group "$group" >/dev/null
      log "pueue group $group ready (parallel=$slots, owner=$PUEUE_USER)"
    }
    ensure_pueue_group cpu "$PUEUE_CPU_SLOTS"
    ensure_pueue_group gpu "$PUEUE_GPU_SLOTS"
  else
    warn "pueued not answering as $PUEUE_USER; create groups by hand:"
    warn "  sudo -u $PUEUE_USER pueue group add cpu && sudo -u $PUEUE_USER pueue parallel $PUEUE_CPU_SLOTS --group cpu"
    warn "  sudo -u $PUEUE_USER pueue group add gpu && sudo -u $PUEUE_USER pueue parallel $PUEUE_GPU_SLOTS --group gpu"
  fi
fi

# ── 4. NAS layout ─────────────────────────────────────────────────────────────
step "4/8 NAS: $CQST_NAS_DIR (setgid, group cqst-nas)"

install -d -m 0755 -o root -g root "$CQST_ROOT"
if [[ -d "$CQST_NAS_DIR" ]]; then
  log "$CQST_NAS_DIR exists; normalising owner/mode"
else
  install -d -m 2770 -o root -g cqst-nas "$CQST_NAS_DIR"
  log "$CQST_NAS_DIR created"
fi
chown root:cqst-nas "$CQST_NAS_DIR"
chmod 2770 "$CQST_NAS_DIR"

# Per-user directories are created later by deploy/provision-user.sh, each as
# <user>:cqst-nas with mode 2770 so the setgid bit keeps the group stable.
log "per-user dirs are NOT created here — the user provisioning script does that"

fstype_opts="$(findmnt -no FSTYPE,OPTIONS --target "$CQST_NAS_DIR" 2>/dev/null || true)"
if command -v setquota >/dev/null && command -v quotaon >/dev/null; then
  log "quota tools: $(command -v setquota)"
  if [[ "$fstype_opts" == *"usrquota"* || "$fstype_opts" == *"prjquota"* ]]; then
    log "quota is enabled on $CQST_NAS_DIR ($fstype_opts)"
  else
    log "quota is NOT enabled on this filesystem ($fstype_opts)"
    log "  enable it in /etc/fstab (usrquota,grpquota or prjquota), remount, then:"
    log "  quotacheck -cugm <mountpoint> && quotaon <mountpoint>"
    log "  per-user cap: setquota -u <user> <soft-kb> <hard-kb> 0 0 <mountpoint>"
    log "  (95% soft / 100% hard is the documented default, e.g. 47/50 GiB)"
  fi
else
  warn "quota package not available; install 'quota' before enforcing NAS caps"
fi

# ── 5. SSH hardening (opt-in) ─────────────────────────────────────────────────
step "5/8 SSH hardening (APPLY_SSH_HARDENING=$APPLY_SSH_HARDENING)"

apply_ssh_hardening() {
  if [[ "$APPLY_SSH_HARDENING" != "1" ]]; then
    log "skipped — set APPLY_SSH_HARDENING=1 once key-based login works"
    return 0
  fi
  command -v sshd >/dev/null || { warn "sshd not installed; skipping"; return 0; }

  # Never lock everyone out: require at least one readable public key on an
  # account that would still be allowed in.
  local key_holders=()
  local candidate
  while IFS= read -r candidate; do
    [[ -n "$candidate" ]] || continue
    local h
    h="$(getent passwd "$candidate" | cut -d: -f6)"
    [[ -n "$h" ]] || continue
    if [[ -s "$h/.ssh/authorized_keys" ]]; then
      key_holders+=("$candidate")
    fi
  done < <(getent group cqst | cut -d: -f4 | tr ',' '\n')

  if [[ "${#key_holders[@]}" -eq 0 && "$SSH_HARDENING_FORCE" != "1" ]]; then
    warn "no cqst member has an authorized_keys file — refusing to disable passwords"
    warn "provision at least one key (deploy/provision-user.sh) then re-run,"
    warn "or set SSH_HARDENING_FORCE=1 if you have console access."
    return 0
  fi

  # AllowGroups cqst means every key holder must be in cqst, or they lose SSH.
  for candidate in "${key_holders[@]}"; do
    if ! id -nG "$candidate" | tr ' ' '\n' | grep -qx cqst; then
      warn "adding key holder $candidate to group cqst so AllowGroups cqst keeps them in"
      usermod -aG cqst "$candidate"
    fi
  done

  if ! grep -qi '^[[:space:]]*Include[[:space:]]*/etc/ssh/sshd_config.d' /etc/ssh/sshd_config; then
    warn "/etc/ssh/sshd_config does not include sshd_config.d — not writing a drop-in"
    warn "merge this by hand: PasswordAuthentication no, X11Forwarding no, AllowGroups cqst"
    return 0
  fi

  local dropin_tmp
  dropin_tmp="$(mktemp)"
  cat > "$dropin_tmp" <<'EOF'
# Managed by CQST deploy/setup-cqst-server.sh — see docs/SERVER-PROVISIONING.md
# Applied only after key-based login has been proven for every cqst member.
PasswordAuthentication no
KbdInteractiveAuthentication no
PubkeyAuthentication yes
PermitRootLogin prohibit-password
X11Forwarding no
AllowGroups cqst
MaxAuthTries 4
EOF

  if cmp -s "$dropin_tmp" "$SSHD_DROPIN"; then
    log "$SSHD_DROPIN unchanged"
    rm -f "$dropin_tmp"
  else
    install -m 0644 "$dropin_tmp" "$SSHD_DROPIN"
    rm -f "$dropin_tmp"
    log "wrote $SSHD_DROPIN"
  fi

  if ! sshd -t; then
    warn "sshd -t rejected the configuration; removing the drop-in"
    rm -f "$SSHD_DROPIN"
    return 0
  fi

  if systemctl reload ssh >/dev/null 2>&1 || systemctl reload sshd >/dev/null 2>&1; then
    log "sshd reloaded with hardening"
  else
    warn "could not reload sshd; apply manually: systemctl reload ssh"
  fi
  log "keep this session open until you have tested a second login"
}
apply_ssh_hardening

# ── 6. Optional JupyterHub ────────────────────────────────────────────────────
step "6/8 JupyterHub (INSTALL_JUPYTERHUB=$INSTALL_JUPYTERHUB)"

install_jupyterhub() {
  if [[ "$INSTALL_JUPYTERHUB" != "1" ]]; then
    log "skipped — set INSTALL_JUPYTERHUB=1 to install (never auto-started)"
    return 0
  fi

  install -d -m 0755 -o root -g root /opt/cqst
  install -d -m 0750 -o root -g root "$JH_CONF_DIR" "$JH_STATE_DIR"

  if [[ ! -x "$JH_VENV/bin/jupyterhub" ]]; then
    if ! python3 -m venv "$JH_VENV"; then
      warn "python3 -m venv failed; JupyterHub left uninstalled"
      return 0
    fi
    if ! "$JH_VENV/bin/pip" install --upgrade pip >/dev/null; then
      warn "pip upgrade failed; continuing with the bundled pip"
    fi
    if ! "$JH_VENV/bin/pip" install jupyterhub jupyterlab nativeauthenticator; then
      warn "pip install failed (offline?); JupyterHub left unconfigured"
      return 0
    fi
    log "JupyterHub installed in $JH_VENV"
  else
    log "JupyterHub already installed in $JH_VENV"
  fi

  local admins_py="" a
  IFS=',' read -r -a _jh_admins <<< "$JUPYTERHUB_ADMINS"
  for a in "${_jh_admins[@]}"; do
    [[ -n "$a" ]] && admins_py+="'${a}', "
  done
  if [[ -n "$admins_py" ]]; then
    admins_py="{${admins_py%, }}"
  else
    admins_py="set()"
  fi

  cat > "$JH_CONF_DIR/jupyterhub_config.py" <<'PYEOF'
# Managed by deploy/setup-cqst-server.sh (INSTALL_JUPYTERHUB=1).
# JupyterHub is NOT started by the setup script. It binds to loopback and needs
# a TLS reverse proxy (Caddy/nginx) plus a firewall rule before anyone uses it.
import os

c = get_config()  # noqa: F821

c.JupyterHub.bind_url = os.environ.get(
    'JUPYTERHUB_BIND_URL', 'http://127.0.0.1:__PORT__'
)
c.JupyterHub.db_url = 'sqlite:////var/lib/jupyterhub/jupyterhub.sqlite'
c.JupyterHub.cookie_secret_file = '/var/lib/jupyterhub/jupyterhub_cookie_secret'
c.JupyterHub.pid_file = '/run/jupyterhub/jupyterhub.pid'
c.JupyterHub.cleanup_servers = True

# PAM accounts plus an approval step. NativeAuthenticator gives the office a
# sign-up queue; plain PAMAuthenticator would accept any local account.
c.JupyterHub.authenticator_class = 'nativeauthenticator.NativeAuthenticator'
c.Authenticator.admin_users = __ADMINS__
c.NativeAuthenticator.open_signup = False
c.NativeAuthenticator.minimum_password_length = 12
c.Authenticator.allow_all = False

# Notebooks run as the signed-in Linux user. This requires the hub process to
# run as root; the shipped unit does that but stays bound to loopback.
c.JupyterHub.spawner_class = 'jupyterhub.spawner.LocalProcessSpawner'
c.Spawner.cmd = ['jupyter-labhub']
c.Spawner.default_url = '/lab'
c.Spawner.notebook_dir = '~'

# 75% fair-use ceiling on the workstation: 128 threads -> 96, one GPU.
c.Spawner.environment = {
    'OMP_NUM_THREADS': '96',
    'MKL_NUM_THREADS': '96',
    'OPENBLAS_NUM_THREADS': '96',
    'CUDA_VISIBLE_DEVICES': '0',
}
PYEOF

  sed -i "s|__ADMINS__|$admins_py|; s|__PORT__|$JUPYTERHUB_PORT|" "$JH_CONF_DIR/jupyterhub_config.py"
  chmod 0640 "$JH_CONF_DIR/jupyterhub_config.py"
  chown root:root "$JH_CONF_DIR/jupyterhub_config.py"

  cat > /etc/systemd/system/jupyterhub.service <<EOF
[Unit]
Description=CQST JupyterHub (manual start; TLS must be terminated in front)
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=root
Environment=JUPYTERHUB_CONFIG=$JH_CONF_DIR/jupyterhub_config.py
Environment=PATH=$JH_VENV/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
ExecStart=$JH_VENV/bin/jupyterhub -f $JH_CONF_DIR/jupyterhub_config.py
Restart=on-failure
RestartSec=5

[Install]
WantedBy=multi-user.target
EOF
  systemctl daemon-reload
  log "wrote $JH_CONF_DIR/jupyterhub_config.py and jupyterhub.service (not enabled)"
  log "before starting: put https://<host>/ behind Caddy/nginx -> 127.0.0.1:$JUPYTERHUB_PORT"
  log "then: systemctl enable --now jupyterhub && journalctl -u jupyterhub -f"
  log "add each researcher's Linux account via deploy/provision-user.sh first"
}
install_jupyterhub

# ── 7. Verification ───────────────────────────────────────────────────────────
step "7/8 Verification"

log "id cqst:"
id cqst 2>&1 || warn "no local user named cqst (cqst is a group; individual accounts are per person)"

log "getent group cqst-gpu:"
getent group cqst-gpu || warn "group cqst-gpu missing"

log "ls -ld $CQST_NAS_DIR:"
ls -ld "$CQST_NAS_DIR" 2>&1 || warn "NAS directory missing"

log "pueue status:"
if getent passwd "$PUEUE_USER" >/dev/null && runuser -u "$PUEUE_USER" -- pueue status >/dev/null 2>&1; then
  runuser -u "$PUEUE_USER" -- pueue status
else
  pueue status 2>&1 || warn "pueued not reachable — check: systemctl status pueued"
fi

log "groups:"
for g in "${CQST_GROUPS[@]}"; do
  getent group "$g" || true
done

# ── 8. Next steps ─────────────────────────────────────────────────────────────
step "8/8 Done"

cat <<EOF

Base provisioning complete. This script did NOT create any human account.

Next:
  1. Generate a per-user script in the portal: /admin/onboarding/<id>
     (office or super admin downloads it, reads it, runs it as root).
  2. Or run the template by hand:
       sudo bash deploy/provision-user.sh --username <name> --tier gpu \\
         --groups cqst,cqst-gpu --ssh-key-file /root/<name>.pub
  3. Verify the new account with: id <name> && ls -ld $CQST_NAS_DIR/<name>

Full runbook: docs/SERVER-PROVISIONING.md
EOF
