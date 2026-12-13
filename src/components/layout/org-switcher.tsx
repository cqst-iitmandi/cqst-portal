'use client'

import { useTransition } from 'react'
import { useRouter } from 'next/navigation'

import { cn } from '@/lib/utils'

export interface OrgSwitcherOption {
  code: string
  name: string
}

export interface OrgSwitcherProps {
  orgs: readonly OrgSwitcherOption[]
  activeCode: string
  /**
   * Server action that validates membership and sets the preference cookie.
   * Passed down from the Server Component shell — this island never decides
   * which org is allowed.
   */
  action: (code: string) => Promise<{ ok: boolean; message?: string }>
  className?: string
}

/**
 * Small org picker for the topbar.
 *
 * Renders nothing for a member of one org (CQST today), so the single-org build
 * looks exactly as it did. The list arrives from the server as data; switching
 * records the choice against an org the person is an active member of, and the
 * next request carries it as `x-org-id` so Postgres scopes writes and defaulted
 * `org_id`s to the same org the chrome is showing (0061). A refused switch
 * refreshes instead, which restores the server's answer in the control.
 */
export function OrgSwitcher({
  orgs,
  activeCode,
  action,
  className,
}: OrgSwitcherProps) {
  const router = useRouter()
  const [pending, startTransition] = useTransition()

  if (orgs.length <= 1) return null

  return (
    <label className={cn('inline-flex min-w-0 items-center', className)}>
      <span className="sr-only">Active organisation</span>
      <select
        value={activeCode}
        disabled={pending}
        aria-label="Active organisation"
        className="max-w-[9.5rem] truncate rounded-xs border border-line bg-surface px-1.5 py-1 text-[12px] text-ink transition-colors duration-150 hover:border-line-strong disabled:opacity-60"
        onChange={(event) => {
          const code = event.currentTarget.value
          if (code === activeCode) return
          startTransition(async () => {
            await action(code)
            // Refresh either way: success repaints every server surface for the
            // new org, a refusal restores the value the server still holds.
            router.refresh()
          })
        }}
      >
        {orgs.map((org) => (
          <option key={org.code} value={org.code}>
            {org.code} — {org.name}
          </option>
        ))}
      </select>
    </label>
  )
}
