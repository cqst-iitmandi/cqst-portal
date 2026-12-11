import { describe, expect, it } from 'vitest'

import {
  buildProvisioningScript,
  validateLinuxUsername,
  validateSshPublicKey,
} from '@/server/services/provisioning'

const KEY = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAICQSTtestkey person@cqst'

describe('provisioning', () => {
  it('accepts a safe username and rejects shell metacharacters', () => {
    expect(validateLinuxUsername('rls-scholar')).toBe(true)
    expect(validateLinuxUsername('ab')).toBe(false)
    expect(validateLinuxUsername('Scholar')).toBe(false)
    expect(validateLinuxUsername('scholar; rm -rf /')).toBe(false)
  })

  it('accepts a single-line OpenSSH key and rejects injected text', () => {
    expect(validateSshPublicKey(KEY)).toBe(true)
    expect(validateSshPublicKey(null)).toBe(true)
    expect(validateSshPublicKey('ssh-ed25519 $(whoami)')).toBe(false)
    expect(validateSshPublicKey('ssh-ed25519 AAAA\nrm -rf /')).toBe(false)
  })

  it('builds an idempotent script with the requested groups', () => {
    const script = buildProvisioningScript({
      fullName: 'RLS Scholar',
      ref: 'CQST/APP/2026/0001',
      linuxUsername: 'rls-scholar',
      sshPublicKey: KEY,
      computeTier: 'gpu',
      requestedResources: ['lab', 'nas', 'portal'],
    })

    expect(script).toContain('useradd')
    expect(script).toContain('cqst-gpu')
    expect(script).toContain('cqst-lab')
    expect(script).toContain('cqst-nas')
    expect(script).toContain('authorized_keys')
    expect(script).toContain('CQST/APP/2026/0001')
    expect(script).not.toContain('rm -rf /')
  })

  it('refuses to emit a script for an invalid username', () => {
    expect(() =>
      buildProvisioningScript({ fullName: 'X', linuxUsername: 'Bad Name' }),
    ).toThrow(/username/i)
  })

  it('omits the key block when no key was supplied', () => {
    const script = buildProvisioningScript({
      fullName: 'No Key',
      linuxUsername: 'no-key',
      sshPublicKey: null,
    })
    expect(script).toContain('No SSH public key was supplied')
    expect(script).not.toContain('CQST_AUTHORIZED_KEY')
  })
})
