'use client'

import { useState } from 'react'
import Link from 'next/link'
import { Copy, Mail, UserRound } from 'lucide-react'

import { Button, buttonVariants } from '@/components/ui/button'
import {
  grantRole,
  revokeRole,
  setAccountStatus,
  transferChair,
} from '@/server/actions/admin'
import type { RoleKey } from '@/types/database'
import type { AccountCapabilities, AdminActionResult } from './types'
import { resendWelcomeEmail, resetAccountPassword } from '@/server/actions/accounts'
import { adminCopy } from './copy'
import { hasAccountActions } from './permissions'
import { ReasonDialog } from './reason-dialog'
import { RoleEditor } from './role-editor'

type DialogState = 'hold' | 'block' | 'suspend' | 'alumni' | 'transfer' | 'roles' | null

export interface AccountActionsProps {
  accountId: string
  accountName: string
  accountEmail: string
  heldRoles: readonly RoleKey[]
  capabilities: AccountCapabilities
  status?: string
  isSelf?: boolean
  layout?: 'row' | 'detail'
}

/**
 * The account action surface. Which buttons exist is decided on the server;
 * the action layer decides again whether the call is allowed.
 */
export function AccountActions({
  accountId,
  accountName,
  accountEmail,
  heldRoles,
  capabilities,
  status,
  isSelf = false,
  layout = 'row',
}: AccountActionsProps) {
  const [dialog, setDialog] = useState<DialogState>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  const isRow = layout === 'row'
  const showRoles =
    capabilities.grantableRoles.length > 0 || capabilities.revocableRoles.length > 0
  // Credential mail stays with the same roles that may hold or block: the
  // action re-checks super_admin / chair / office on the server.
  const canManageCredentials = !isSelf && (capabilities.canBlock || capabilities.canHold)
  // `alumni` is terminal, so it is offered only for a live account; the action
  // and the database re-check the transition.
  const canSuspend = capabilities.canSuspend && status !== 'suspended'
  const canAlumni = capabilities.canAlumni && status === 'active'
  const buttonClass = isRow ? undefined : 'w-full justify-start'

  function open(next: DialogState) {
    setDialog(next)
    setError(null)
    setNotice(null)
  }

  function close() {
    if (busy !== null) return
    setDialog(null)
  }

  async function run(label: string, action: () => Promise<AdminActionResult>) {
    setBusy(label)
    setError(null)
    setNotice(null)

    try {
      const result = await action()
      if (!result.ok) {
        setError(result.message)
        return
      }

      setDialog(null)
      setNotice(result.message ?? adminCopy.common.saved)
    } catch {
      setError(adminCopy.common.actionFailed)
    } finally {
      setBusy(null)
    }
  }

  async function copyEmail() {
    setError(null)
    setNotice(null)

    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(accountEmail)
      } else {
        // The clipboard API needs a secure context; the LAN address is HTTP, so
        // keep a fallback for the office machines that use it.
        const field = document.createElement('textarea')
        field.value = accountEmail
        field.setAttribute('readonly', '')
        field.style.position = 'fixed'
        field.style.opacity = '0'
        document.body.appendChild(field)
        field.select()
        const copied = document.execCommand('copy')
        document.body.removeChild(field)
        if (!copied) throw new Error('Clipboard copy failed.')
      }
      setNotice(`Copied ${accountEmail}.`)
    } catch {
      setError(`Could not copy the address. It is ${accountEmail}.`)
    }
  }

  return (
    <div className={isRow ? 'flex flex-col gap-1.5' : 'flex flex-col gap-2'}>
      <div
        className={isRow ? 'flex flex-wrap items-center gap-1.5' : 'flex flex-col gap-2'}
      >
        {isRow ? (
          <Link
            href={`/admin/users/${accountId}`}
            className={buttonVariants({ variant: 'ghost', size: 'sm', className: buttonClass })}
            aria-label={`View the profile of ${accountName}`}
          >
            <UserRound aria-hidden="true" strokeWidth={1.75} className="size-3.5" />
            View profile
          </Link>
        ) : null}

        {capabilities.canActivate && status !== 'active' ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            className={buttonClass}
            loading={busy === 'activate'}
            disabled={busy !== null && busy !== 'activate'}
            onClick={() => run('activate', () => setAccountStatus(accountId, 'active'))}
            aria-label={`Activate ${accountName}`}
          >
            {adminCopy.actions.activate}
          </Button>
        ) : null}

        {capabilities.canHold ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className={buttonClass}
            disabled={busy !== null}
            onClick={() => open('hold')}
            aria-label={`Hold ${accountName}`}
          >
            {adminCopy.actions.hold}
          </Button>
        ) : null}

        {canSuspend ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className={buttonClass}
            disabled={busy !== null}
            onClick={() => open('suspend')}
            aria-label={`Suspend ${accountName}`}
          >
            {adminCopy.actions.suspend}
          </Button>
        ) : null}

        {canAlumni ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className={buttonClass}
            disabled={busy !== null}
            onClick={() => open('alumni')}
            aria-label={`Mark ${accountName} as alumni`}
          >
            {adminCopy.actions.alumni}
          </Button>
        ) : null}

        {canManageCredentials ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className={buttonClass}
            loading={busy === 'reset'}
            disabled={busy !== null && busy !== 'reset'}
            onClick={() => run('reset', () => resetAccountPassword(accountId))}
            aria-label={`Reset the password for ${accountName}`}
          >
            Reset password
          </Button>
        ) : null}

        {canManageCredentials ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className={buttonClass}
            loading={busy === 'welcome'}
            disabled={busy !== null && busy !== 'welcome'}
            onClick={() => run('welcome', () => resendWelcomeEmail(accountId))}
            aria-label={`Resend the welcome email to ${accountName}`}
          >
            <Mail aria-hidden="true" strokeWidth={1.75} className="size-3.5" />
            Resend welcome
          </Button>
        ) : null}

        <Button
          type="button"
          variant="ghost"
          size="sm"
          className={buttonClass}
          disabled={busy !== null}
          onClick={() => void copyEmail()}
          aria-label={`Copy the email address of ${accountName}`}
        >
          <Copy aria-hidden="true" strokeWidth={1.75} className="size-3.5" />
          Copy email
        </Button>

        {capabilities.canBlock ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            className={isRow ? 'text-danger' : 'w-full justify-start text-danger'}
            disabled={busy !== null}
            onClick={() => open('block')}
            aria-label={`Block ${accountName}`}
          >
            {adminCopy.actions.block}
          </Button>
        ) : null}

        {showRoles ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            className={buttonClass}
            disabled={busy !== null}
            onClick={() => open('roles')}
            aria-label={`Manage roles for ${accountName}`}
          >
            {adminCopy.actions.roles}
          </Button>
        ) : null}

        {capabilities.canTransferChair && !heldRoles.includes('chair') && heldRoles.includes('prof') ? (
          <Button
            type="button"
            variant="gold"
            size="sm"
            className={buttonClass}
            disabled={busy !== null}
            onClick={() => open('transfer')}
            aria-label={`Transfer the chair role to ${accountName}`}
          >
            {adminCopy.actions.transferChair}
          </Button>
        ) : null}
      </div>

      {notice ? (
        <p
          role="status"
          className={
            notice === adminCopy.actions.auditWarning
              ? 'text-[11px] leading-relaxed text-warning'
              : 'text-[11px] leading-relaxed text-success'
          }
        >
          {notice}
        </p>
      ) : null}

      {error && dialog === null ? (
        <p role="alert" className="text-[11px] leading-relaxed text-danger">
          {error}
        </p>
      ) : null}

      {isSelf && !hasAccountActions(capabilities) ? (
        <p className="text-[11px] leading-relaxed text-ink-400">
          {adminCopy.actions.selfProtected}
        </p>
      ) : null}

      {dialog === 'hold' ? (
        <ReasonDialog
          title={adminCopy.actions.holdTitle}
          description={adminCopy.actions.holdDescription}
          confirmLabel={adminCopy.actions.confirmHold}
          busy={busy === 'hold'}
          serverError={error}
          onCancel={close}
          onConfirm={(reason) =>
            run('hold', () => setAccountStatus(accountId, 'on_hold', reason))
          }
        />
      ) : null}

      {dialog === 'block' ? (
        <ReasonDialog
          title={adminCopy.actions.blockTitle}
          description={adminCopy.actions.blockDescription}
          confirmLabel={adminCopy.actions.confirmBlock}
          tone="danger"
          busy={busy === 'block'}
          serverError={error}
          onCancel={close}
          onConfirm={(reason) =>
            run('block', () => setAccountStatus(accountId, 'blocked', reason))
          }
        />
      ) : null}

      {dialog === 'suspend' ? (
        <ReasonDialog
          title={adminCopy.actions.suspendTitle}
          description={adminCopy.actions.suspendDescription}
          confirmLabel={adminCopy.actions.confirmSuspend}
          tone="danger"
          busy={busy === 'suspend'}
          serverError={error}
          onCancel={close}
          onConfirm={(reason) =>
            run('suspend', () => setAccountStatus(accountId, 'suspended', reason))
          }
        />
      ) : null}

      {dialog === 'alumni' ? (
        <ReasonDialog
          title={adminCopy.actions.alumniTitle}
          description={adminCopy.actions.alumniDescription}
          confirmLabel={adminCopy.actions.confirmAlumni}
          tone="danger"
          busy={busy === 'alumni'}
          serverError={error}
          onCancel={close}
          onConfirm={(reason) =>
            run('alumni', () => setAccountStatus(accountId, 'alumni', reason))
          }
        />
      ) : null}

      {dialog === 'transfer' ? (
        <ReasonDialog
          title={adminCopy.actions.transferTitle}
          description={adminCopy.actions.transferDescription}
          confirmLabel={adminCopy.actions.confirmTransfer}
          tone="gold"
          busy={busy === 'transfer'}
          serverError={error}
          onCancel={close}
          onConfirm={(reason) => run('transfer', () => transferChair(accountId, reason))}
        />
      ) : null}

      {dialog === 'roles' ? (
        <RoleEditor
          heldRoles={heldRoles}
          grantableRoles={capabilities.grantableRoles}
          revocableRoles={capabilities.revocableRoles}
          busyRole={busy}
          error={error}
          onClose={close}
          onGrant={(role: RoleKey) => run(role, () => grantRole(accountId, role))}
          onRevoke={(role: RoleKey) => run(role, () => revokeRole(accountId, role))}
        />
      ) : null}
    </div>
  )
}
