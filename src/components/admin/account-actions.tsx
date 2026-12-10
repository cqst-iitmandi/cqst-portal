'use client'

import { useState } from 'react'

import { Button } from '@/components/ui/button'
import {
  grantRole,
  revokeRole,
  setAccountStatus,
  transferChair,
} from '@/server/actions/admin'
import type { RoleKey } from '@/types/database'
import type { AccountCapabilities, AdminActionResult } from './types'
import { resetAccountPassword } from '@/server/actions/accounts'
import { adminCopy } from './copy'
import { hasAccountActions } from './permissions'
import { ReasonDialog } from './reason-dialog'
import { RoleEditor } from './role-editor'

type DialogState = 'hold' | 'block' | 'transfer' | 'roles' | null

export interface AccountActionsProps {
  accountId: string
  accountName: string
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

  if (!hasAccountActions(capabilities)) {
    return (
      <p className="text-[11px] leading-relaxed text-ink-400">
        {isSelf ? adminCopy.actions.selfProtected : adminCopy.common.noActions}
      </p>
    )
  }

  return (
    <div className={isRow ? 'flex flex-col gap-1.5' : 'flex flex-col gap-2'}>
      <div
        className={isRow ? 'flex flex-wrap items-center gap-1.5' : 'flex flex-col gap-2'}
      >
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

        {!isSelf && (capabilities.canBlock || capabilities.canHold) ? (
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
