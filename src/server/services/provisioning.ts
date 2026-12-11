/**
 * Pure provisioning-script builder for a newly approved member.
 *
 * The portal never executes the script. It records the intent
 * (`server_provisioning`) and gives the resources manager a reviewed,
 * idempotent shell script to run on the CQST server.
 *
 * Every value that reaches the script is either a fixed literal or has been
 * validated here first. The one free-text value (the person's name) only
 * appears inside comments after control characters and newlines are removed,
 * so it cannot escape into a command.
 */

export type ProvisioningComputeTier = 'cpu' | 'gpu' | 'high_memory'

export interface ProvisioningInput {
  fullName: string
  /** Application reference, used only in the header comment. */
  ref?: string | null
  linuxUsername: string
  sshPublicKey?: string | null
  computeTier?: ProvisioningComputeTier | null
  /** Raw resource tokens from the application; matching is case-insensitive. */
  requestedResources?: readonly string[]
}

const LINUX_USERNAME = /^[a-z][a-z0-9_-]{2,15}$/
const SSH_PUBLIC_KEY = /^(ssh-ed25519|ssh-rsa) [A-Za-z0-9+/=]+( [^\n]*)?$/

/** `^[a-z][a-z0-9_-]{2,15}$` — the account name a shell script may use. */
export function validateLinuxUsername(value: unknown): value is string {
  return typeof value === 'string' && LINUX_USERNAME.test(value)
}

/** An OpenSSH public key on a single line, or `null` when none was supplied. */
export function validateSshPublicKey(value: unknown): value is string | null {
  if (value === null || value === undefined || value === '') return true
  if (typeof value !== 'string') return false
  return value.length <= 4096 && SSH_PUBLIC_KEY.test(value)
}

/** Single-quote a value for bash; the only quoting used by the builder. */
function shellQuote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`
}

/** Strip control characters so free text cannot break out of a comment line. */
function commentSafe(value: string): string {
  return value.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim()
}

function wantsToken(tokens: readonly string[], candidates: readonly string[]): boolean {
  return tokens.some((token) => candidates.includes(token))
}

/**
 * Build a root-run, idempotent script for one person.
 *
 * Throws instead of emitting a script when the username or SSH key is not
 * valid: a half-valid script is worse than a refused one.
 */
export function buildProvisioningScript(input: ProvisioningInput): string {
  const username = input.linuxUsername.trim()
  if (!validateLinuxUsername(username)) {
    throw new Error(
      'The Linux username must start with a letter and use 3–16 lowercase letters, digits, hyphens or underscores.',
    )
  }

  const sshKey = input.sshPublicKey?.trim() || null
  if (!validateSshPublicKey(sshKey)) {
    throw new Error('The SSH public key must be a single-line ssh-ed25519 or ssh-rsa key.')
  }

  const tokens = (input.requestedResources ?? []).map((token) => token.toLowerCase())
  const needsGpu =
    input.computeTier === 'gpu' || wantsToken(tokens, ['gpu', 'gpu_compute'])
  const needsLab = wantsToken(tokens, ['lab', 'lab_access', 'lab_desk'])
  const needsNas = wantsToken(tokens, ['nas', 'nas_storage', 'storage', 'scratch'])
  const pueueGroup = needsGpu ? 'gpu' : 'cpu'

  const name = commentSafe(input.fullName)
  const ref = input.ref ? commentSafe(input.ref) : '—'
  const generatedAt = new Date().toISOString().slice(0, 16).replace('T', ' ') + ' UTC'

  const groups: string[] = ['cqst']
  if (needsGpu) groups.push('cqst-gpu')
  if (needsLab) groups.push('cqst-lab')
  if (needsNas) groups.push('cqst-nas')

  const groupLines = groups
    .map(
      (group) => `ensure_group ${group}\nusermod -aG ${group} "$USERNAME"`,
    )
    .join('\n')

  const sshBlock = sshKey
    ? `install -d -m 700 "/home/$USERNAME/.ssh"
chown "$USERNAME" "/home/$USERNAME/.ssh"

cat > "/home/$USERNAME/.ssh/authorized_keys" <<'CQST_AUTHORIZED_KEY'
${sshKey}
CQST_AUTHORIZED_KEY

chown "$USERNAME" "/home/$USERNAME/.ssh/authorized_keys"
chmod 600 "/home/$USERNAME/.ssh/authorized_keys"`
    : `# No SSH public key was supplied. Add one to /home/$USERNAME/.ssh/authorized_keys
# (mode 600, owner $USERNAME) before announcing access.`

  const nasBlock = needsNas
    ? `install -d -m 750 "/srv/cqst/nas/$USERNAME"
chown "$USERNAME" "/srv/cqst/nas/$USERNAME"`
    : `# NAS storage was not requested for this account.`

  const summaryGroups = groups.join(', ')

  return `#!/usr/bin/env bash
# CQST Portal access provisioning
# Member:   ${name}
# Ref:      ${ref}
# Generated ${generatedAt} by the CQST Portal. Review before running as root.
set -euo pipefail

USERNAME=${shellQuote(username)}

if ! id -u "$USERNAME" >/dev/null 2>&1; then
  useradd -m -s /bin/bash "$USERNAME"
fi

ensure_group() {
  getent group "$1" >/dev/null 2>&1 || groupadd "$1"
}

${groupLines}

${sshBlock}

${nasBlock}

if command -v pueue >/dev/null 2>&1; then
  pueue group add cpu >/dev/null 2>&1 || true
  pueue group add gpu >/dev/null 2>&1 || true
  echo "Pueue: submit as user $USERNAME in the ${pueueGroup} group."
else
  echo "Pueue is not installed on this host; no queues were created."
fi

echo "Provisioned $USERNAME"
echo ${shellQuote(`  ref:          ${ref}`)}
echo "  unix groups:  ${summaryGroups}"
echo "  ssh key:      ${sshKey ? 'installed' : 'not supplied'}"
echo "  NAS path:     ${needsNas ? '/srv/cqst/nas/$USERNAME' : 'not requested'}"
echo "  pueue group:  ${pueueGroup}"
`
}
