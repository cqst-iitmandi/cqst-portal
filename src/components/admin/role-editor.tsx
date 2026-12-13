'use client'

import { useEffect, useRef } from 'react'

import { Button } from '@/components/ui/button'
import { StatusStamp } from '@/components/ui/stamp'
import { useFocusTrap } from '@/components/ui/use-focus-trap'
import { ROLES, type RoleKey } from '@/lib/rbac'
import { adminCopy } from './copy'

export interface RoleEditorProps {
  heldRoles: readonly RoleKey[]
  grantableRoles: readonly RoleKey[]
  revocableRoles: readonly RoleKey[]
  busyRole: string | null
  error: string | null
  onClose: () => void
  onGrant: (role: RoleKey) => void
  onRevoke: (role: RoleKey) => void
}

function manageableRoles(
  grantableRoles: readonly RoleKey[],
  revocableRoles: readonly RoleKey[],
): RoleKey[] {
  const roles = new Set<RoleKey>([...grantableRoles, ...revocableRoles])
  return [...roles].sort((a, b) => ROLES[b].rank - ROLES[a].rank)
}

/** Role grant/revoke dialog. Every button defers to the action's own checks. */
export function RoleEditor({
  heldRoles,
  grantableRoles,
  revocableRoles,
  busyRole,
  error,
  onClose,
  onGrant,
  onRevoke,
}: RoleEditorProps) {
  const roles = manageableRoles(grantableRoles, revocableRoles)
  const dialogRef = useRef<HTMLDivElement>(null)
  useFocusTrap(dialogRef)

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape' && busyRole === null) onClose()
    }

    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [busyRole, onClose])

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <button
        type="button"
        aria-label={adminCopy.common.close}
        tabIndex={-1}
        onClick={onClose}
        disabled={busyRole !== null}
        className="animate-fade absolute inset-0 h-full w-full cursor-default bg-ink-900/50"
      />

      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="role-editor-title"
        aria-describedby="role-editor-description"
        className="animate-fade relative w-full max-w-lg rounded-sm border border-line bg-surface shadow-modal"
      >
        <div className="border-b border-line px-5 py-4">
          <h2
            id="role-editor-title"
            className="font-display text-lg leading-snug text-ink"
          >
            {adminCopy.actions.roleEditorTitle}
          </h2>
          <p
            id="role-editor-description"
            className="mt-1 text-[12px] leading-relaxed text-ink-500"
          >
            {adminCopy.actions.roleEditorDescription}
          </p>
        </div>

        <div className="max-h-[60vh] overflow-y-auto px-5 py-4">
          {roles.length === 0 ? (
            <p className="text-[13px] text-ink-500">
              {adminCopy.actions.noRolesAvailable}
            </p>
          ) : (
            <ul className="divide-y divide-line">
              {roles.map((role) => {
                const held = heldRoles.includes(role)
                const canGrant = !held && grantableRoles.includes(role)
                const canRevoke = held && revocableRoles.includes(role)

                return (
                  <li
                    key={role}
                    className="flex items-start justify-between gap-4 py-3 first:pt-0 last:pb-0"
                  >
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <p className="text-[13px] font-medium text-ink">
                          {ROLES[role].label}
                        </p>
                        {held ? (
                          <StatusStamp variant="neutral">
                            {adminCopy.actions.held}
                          </StatusStamp>
                        ) : null}
                      </div>
                      <p className="mt-1 text-[12px] leading-relaxed text-ink-500">
                        {ROLES[role].description}
                      </p>
                    </div>

                    {canGrant ? (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        loading={busyRole === role}
                        disabled={busyRole !== null && busyRole !== role}
                        onClick={() => onGrant(role)}
                      >
                        {adminCopy.actions.grant}
                      </Button>
                    ) : null}

                    {canRevoke ? (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="text-danger"
                        loading={busyRole === role}
                        disabled={busyRole !== null && busyRole !== role}
                        onClick={() => onRevoke(role)}
                      >
                        {adminCopy.actions.revoke}
                      </Button>
                    ) : null}
                  </li>
                )
              })}
            </ul>
          )}
        </div>

        {error ? (
          <p
            role="alert"
            className="border-t border-danger/30 bg-danger-soft/40 px-5 py-2.5 text-[12px] leading-relaxed text-danger"
          >
            {error}
          </p>
        ) : null}

        <div className="flex items-center justify-end border-t border-line px-5 py-3">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={onClose}
            disabled={busyRole !== null}
          >
            {adminCopy.common.close}
          </Button>
        </div>
      </div>
    </div>
  )
}
