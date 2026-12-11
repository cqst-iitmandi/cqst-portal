#!/usr/bin/env bash
# ==============================================================================
# CQST per-user provisioning — canonical template
#
# Creates one Linux account on the CQST workstation, installs its SSH key,
# gives it a private NAS directory and puts it in the right groups for its
# compute tier. Idempotent: re-running repairs permissions instead of failing.
#
# THIS SCRIPT IS THE INTERFACE CONTRACT for the script the portal generates
# from /admin/onboarding/[id] (see src/server/services/provisioning.ts). The app
# only GENERATES text; it never connects to the server. An office or super
# admin downloads the generated script, reads it, and runs it as root.
#
# Usage:
#   sudo bash deploy/provision-user.sh \
#     --username alice \
#     --tier gpu \
#     --groups cqst,cqst-gpu,cqst-lab \
#     --ssh-key-file /root/alice.pub \
#     --nas
#
#   cat alice.pub | sudo bash deploy/provision-user.sh --username alice \
#     --tier gpu --ssh-key-file -
#
# Options:
#   --username NAME        required, ^[a-z][a-z0-9_-]{2,15}$
#   --ssh-key-file PATH    public key file, or "-" for stdin (optional)
#   --tier cpu|gpu|high_memory
#                          default cpu. Adds the tier's default groups and
#                          selects the Pueue queue.
#   --groups a,b,c         extra groups; merged with the tier defaults
#   --nas [DIR]            create DIR/<username> (default /srv/cqst/nas) and
#                          add cqst-nas to the account
#   --no-nas               skip the NAS directory
#   --nas-quota-gb N       set a per-user block quota when the filesystem has
#                          user quotas enabled (soft 95%, hard 100%)
#   --shell PATH           login shell (default /bin/bash)
#   --dry-run              print actions, change nothing
#   -h, --help
#
# Environment:
#   CQST_NAS_DIR           default /srv/cqst/nas
#   PUEUE_USER             account owning the Pueue daemon (default cqst_server)
#
# No passwords are accepted or stored. Accounts authenticate with SSH keys.
# Runbook: docs/SERVER-PROVISIONING.md
# ==============================================================================
set -euo pipefail

CQST_NAS_DIR="${CQST_NAS_DIR:-/srv/cqst/nas}"
PUEUE_USER="${PUEUE_USER:-cqst_server}"

USERNAME=""
SSH_KEY_FILE=""
TIER="cpu"
EXTRA_GROUPS=""
USE_NAS=1
NAS_QUOTA_GB=""
SHELL_BIN="/bin/bash"
DRY_RUN=0

TIER_GROUPS_CPU="cqst"
TIER_GROUPS_GPU="cqst,cqst-gpu"
TIER_GROUPS_HIGH_MEMORY="cqst"

RESERVED_USERS=(root daemon bin sys sync games man lp mail news uucp proxy
  www-data backup list irc _apt nobody messagebus sshd systemd-network
  systemd-resolve systemd-timesync pollinate cqst_server jupyterhub)

log()  { printf '[provision %s] %s\n' "$(date -u +%H:%M:%SZ)" "$*"; }
warn() { printf '[provision %s] WARN: %s\n' "$(date -u +%H:%M:%SZ)" "$*" >&2; }
die()  { printf '[provision %s] ERROR: %s\n' "$(date -u +%H:%M:%SZ)" "$*" >&2; exit 1; }

usage() { sed -n '2,45p' "$0" | sed 's/^# \{0,1\}//'; }

run() {
  if [[ "$DRY_RUN" -eq 1 ]]; then
    printf '[dry-run] %s\n' "$*"
  else
    "$@"
  fi
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --username)       [[ $# -ge 2 ]] || die "--username needs a value"; USERNAME="$2"; shift 2 ;;
    --username=*)     USERNAME="${1#*=}"; shift ;;
    --ssh-key-file)   [[ $# -ge 2 ]] || die "--ssh-key-file needs a value"; SSH_KEY_FILE="$2"; shift 2 ;;
    --ssh-key-file=*) SSH_KEY_FILE="${1#*=}"; shift ;;
    --ssh-key-file-*) die "use --ssh-key-file - for stdin" ;;
    --tier)           [[ $# -ge 2 ]] || die "--tier needs a value"; TIER="$2"; shift 2 ;;
    --tier=*)         TIER="${1#*=}"; shift ;;
    --groups)         [[ $# -ge 2 ]] || die "--groups needs a value"; EXTRA_GROUPS="$2"; shift 2 ;;
    --groups=*)       EXTRA_GROUPS="${1#*=}"; shift ;;
    --nas)
      USE_NAS=1
      if [[ $# -ge 2 && "${2#-}" == "$2" ]]; then
        CQST_NAS_DIR="$2"; shift
      fi
      shift ;;
    --nas=*)          USE_NAS=1; CQST_NAS_DIR="${1#*=}"; shift ;;
    --no-nas)         USE_NAS=0; shift ;;
    --nas-quota-gb)   [[ $# -ge 2 ]] || die "--nas-quota-gb needs a value"; NAS_QUOTA_GB="$2"; shift 2 ;;
    --nas-quota-gb=*) NAS_QUOTA_GB="${1#*=}"; shift ;;
    --shell)          [[ $# -ge 2 ]] || die "--shell needs a value"; SHELL_BIN="$2"; shift 2 ;;
    --shell=*)        SHELL_BIN="${1#*=}"; shift ;;
    --dry-run)        DRY_RUN=1; shift ;;
    -h|--help)        usage; exit 0 ;;
    *) die "unknown argument: $1 (try --help)" ;;
  esac
done

[[ -n "$USERNAME" ]] || die "--username is required (try --help)"
[[ "${EUID:-$(id -u)}" -eq 0 ]] || die "run as root: sudo bash $0 ..."

# ── Validate inputs before touching the system ────────────────────────────────
[[ "$USERNAME" =~ ^[a-z][a-z0-9_-]{2,15}$ ]] \
  || die "invalid username '$USERNAME' — must match ^[a-z][a-z0-9_-]{2,15}$"

case "$TIER" in
  cpu)         TIER_GROUPS="$TIER_GROUPS_CPU" ;;
  gpu)         TIER_GROUPS="$TIER_GROUPS_GPU" ;;
  high_memory) TIER_GROUPS="$TIER_GROUPS_HIGH_MEMORY" ;;
  *) die "invalid --tier '$TIER' (cpu|gpu|high_memory)" ;;
esac

for reserved in "${RESERVED_USERS[@]}"; do
  [[ "$USERNAME" == "$reserved" ]] && die "'$USERNAME' is a reserved system account name"
done

if [[ -n "$NAS_QUOTA_GB" ]]; then
  [[ "$NAS_QUOTA_GB" =~ ^[1-9][0-9]*$ ]] || die "--nas-quota-gb must be a positive integer"
fi

if [[ -n "$SSH_KEY_FILE" && "$SSH_KEY_FILE" != "-" && ! -r "$SSH_KEY_FILE" ]]; then
  die "cannot read SSH key file: $SSH_KEY_FILE"
fi
if [[ -z "$SSH_KEY_FILE" ]]; then
  warn "no --ssh-key-file given; the account will have no SSH key until one is added"
fi

# Merge tier groups and --groups, trim blanks, de-duplicate, keep cqst.
ALL_GROUPS=()
add_group() {
  local g="$1"
  [[ -n "$g" ]] || return 0
  local existing
  for existing in "${ALL_GROUPS[@]:-}"; do
    [[ "$existing" == "$g" ]] && return 0
  done
  ALL_GROUPS+=("$g")
}
add_group cqst
for g in ${TIER_GROUPS//,/ } ${EXTRA_GROUPS//,/ }; do
  add_group "$g"
done
# The generated script (src/server/services/provisioning.ts) adds cqst-nas when
# NAS storage is requested; mirror it so both scripts produce the same account.
[[ "$USE_NAS" -eq 1 ]] && add_group cqst-nas

for g in "${ALL_GROUPS[@]}"; do
  [[ "$g" =~ ^[a-z][a-z0-9_-]{1,31}$ ]] || die "invalid group name '$g'"
  if ! getent group "$g" >/dev/null; then
    warn "group '$g' missing; creating it (usually deploy/setup-cqst-server.sh does this)"
    run groupadd "$g"
  fi
done

case "$TIER" in
  gpu)         PUEUE_GROUP="gpu" ;;
  cpu|high_memory) PUEUE_GROUP="cpu" ;;
esac

JOINED_GROUPS="$(IFS=,; echo "${ALL_GROUPS[*]}")"

# ── Create / update the account ───────────────────────────────────────────────
if id -u "$USERNAME" >/dev/null 2>&1; then
  log "user $USERNAME already exists (uid $(id -u "$USERNAME")); not recreating"
else
  log "creating user $USERNAME (shell $SHELL_BIN)"
  run useradd --create-home --shell "$SHELL_BIN" --user-group "$USERNAME"
fi

HOME_DIR="$(getent passwd "$USERNAME" 2>/dev/null | cut -d: -f6 || true)"
[[ -n "$HOME_DIR" ]] || HOME_DIR="/home/$USERNAME"
USER_GROUP="$(id -gn "$USERNAME" 2>/dev/null || echo "$USERNAME")"

log "ensuring supplementary groups: $JOINED_GROUPS"
run usermod --append --groups "$JOINED_GROUPS" "$USERNAME"

# ── SSH key ───────────────────────────────────────────────────────────────────
if [[ -n "$SSH_KEY_FILE" && "$DRY_RUN" -eq 0 ]]; then
  key_tmp="$(mktemp)"
  trap 'rm -f "$key_tmp"' EXIT
  if [[ "$SSH_KEY_FILE" == "-" ]]; then
    cat > "$key_tmp"
  else
    cat "$SSH_KEY_FILE" > "$key_tmp"
  fi

  key_line="$(grep -m1 -E '^(ssh-(rsa|ed25519|dss)|ecdsa-sha2-nistp[0-9]+|sk-(ssh-ed25519|ecdsa-sha2-nistp256)@openssh\.com)[[:space:]]' "$key_tmp" || true)"
  [[ -n "$key_line" ]] || die "no OpenSSH public key found in ${SSH_KEY_FILE}"

  if command -v ssh-keygen >/dev/null; then
    printf '%s\n' "$key_line" > "$key_tmp.one"
    ssh-keygen -l -f "$key_tmp.one" >/dev/null 2>&1 \
      || { rm -f "$key_tmp.one"; die "ssh-keygen rejected the public key"; }
    rm -f "$key_tmp.one"
  fi

  install -d -m 0700 -o "$USERNAME" -g "$USER_GROUP" "$HOME_DIR/.ssh"
  touch "$HOME_DIR/.ssh/authorized_keys"
  if grep -qxF "$key_line" "$HOME_DIR/.ssh/authorized_keys"; then
    log "SSH key already present in $HOME_DIR/.ssh/authorized_keys"
  else
    printf '%s\n' "$key_line" >> "$HOME_DIR/.ssh/authorized_keys"
    log "SSH key appended to $HOME_DIR/.ssh/authorized_keys"
  fi
  chmod 0600 "$HOME_DIR/.ssh/authorized_keys"
  chown "$USERNAME:$USER_GROUP" "$HOME_DIR/.ssh/authorized_keys"
  chmod 0700 "$HOME_DIR/.ssh"
  chown "$USERNAME:$USER_GROUP" "$HOME_DIR/.ssh"
  rm -f "$key_tmp"
  trap - EXIT
elif [[ -n "$SSH_KEY_FILE" && "$DRY_RUN" -eq 1 ]]; then
  log "[dry-run] would install a public key from ${SSH_KEY_FILE} for $USERNAME"
fi

# ── NAS directory ─────────────────────────────────────────────────────────────
if [[ "$USE_NAS" -eq 1 ]]; then
  [[ "$DRY_RUN" -eq 1 || -d "$CQST_NAS_DIR" ]] \
    || die "NAS root $CQST_NAS_DIR missing — run deploy/setup-cqst-server.sh first, or use --no-nas"
  NAS_TARGET="$CQST_NAS_DIR/$USERNAME"
  if [[ -d "$NAS_TARGET" ]]; then
    log "NAS dir $NAS_TARGET exists; enforcing owner/mode"
  else
    log "creating NAS dir $NAS_TARGET"
  fi
  run install -d -m 2770 -o "$USERNAME" -g cqst-nas "$NAS_TARGET"
  run chmod 2770 "$NAS_TARGET"
  run chown "$USERNAME":cqst-nas "$NAS_TARGET"

  if [[ -n "$NAS_QUOTA_GB" ]]; then
    mount_point="$(findmnt -no TARGET --target "$CQST_NAS_DIR" 2>/dev/null || true)"
    if [[ -n "$mount_point" ]] && command -v setquota >/dev/null \
       && quotaon -p "$mount_point" 2>/dev/null | grep -q 'user quota is on'; then
      blocks=$(( NAS_QUOTA_GB * 1024 * 1024 ))   # 1K blocks
      soft=$(( blocks * 95 / 100 ))
      log "setting NAS quota ${NAS_QUOTA_GB} GiB on $mount_point for $USERNAME"
      run setquota -u "$USERNAME" "$soft" "$blocks" 0 0 "$mount_point"
    else
      warn "user quotas are not enabled on ${mount_point:-$CQST_NAS_DIR}; quota skipped"
      warn "enable usrquota/prjquota in /etc/fstab (see docs/SERVER-PROVISIONING.md)"
    fi
  fi
else
  NAS_TARGET="(skipped)"
  log "NAS directory skipped (--no-nas)"
fi

# ── Pueue queue ───────────────────────────────────────────────────────────────
log "ensuring Pueue group '$PUEUE_GROUP' for tier '$TIER'"
if getent passwd "$PUEUE_USER" >/dev/null; then
  if runuser -u "$PUEUE_USER" -- pueue status >/dev/null 2>&1; then
    run runuser -u "$PUEUE_USER" -- pueue group add "$PUEUE_GROUP" >/dev/null 2>&1 || true
    log "Pueue group '$PUEUE_GROUP' present (daemon user: $PUEUE_USER)"
  else
    warn "Pueued is not answering as $PUEUE_USER; group '$PUEUE_GROUP' not verified"
    warn "start it with: systemctl start pueued  (or sudo -u $PUEUE_USER pueued -d)"
  fi
else
  warn "PUEUE_USER=$PUEUE_USER does not exist; skipping Pueue group check"
fi

# ── Summary ───────────────────────────────────────────────────────────────────
printf '\n--- provisioning summary ---\n'
printf 'username    : %s\n' "$USERNAME"
if id -u "$USERNAME" >/dev/null 2>&1; then
  printf 'uid         : %s\n' "$(id -u "$USERNAME")"
  printf 'groups      : %s\n' "$(id -nG "$USERNAME")"
  printf 'home        : %s\n' "$HOME_DIR"
else
  printf 'uid         : (dry-run, not created)\n'
  printf 'groups      : %s (requested)\n' "$JOINED_GROUPS"
  printf 'home        : %s (requested)\n' "$HOME_DIR"
fi
printf 'tier        : %s (Pueue group: %s)\n' "$TIER" "$PUEUE_GROUP"
printf 'nas dir     : %s\n' "${NAS_TARGET:-$CQST_NAS_DIR/$USERNAME}"
printf 'ssh key     : %s\n' "${SSH_KEY_FILE:-none}"

cat <<EOF

Next steps:
  - Test login:        ssh $USERNAME@<server>   (key only; no password is set)
  - Check NAS access:  ls -ld $CQST_NAS_DIR/$USERNAME
  - Submit a job:      pueue add --group $PUEUE_GROUP -- <command>
                       (jobs submitted through the portal use this queue too)
  - Fair use:          96 CPU threads, 22 GB RAM, 1 GPU per job (75% of the box)

Rollback: see "Rolling back an account" in docs/SERVER-PROVISIONING.md
EOF
