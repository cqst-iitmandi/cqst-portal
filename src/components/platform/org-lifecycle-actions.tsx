'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'

import { ReasonDialog } from '@/components/admin/reason-dialog'
import { Button } from '@/components/ui/button'
import { setOrgActiveAction } from '@/server/actions/platform'
import { platformCopy } from './copy'

const copy = platformCopy.orgs

export interface OrgLifecycleActionsProps {
  orgId: string
  orgCode: string
  active: boolean
  /** The seeded home organisation cannot be deactivated. */
  isHome: boolean
}

/**
 * Activate/deactivate one organisation. The server action re-checks the
 * super-admin gate and `public.set_org_active()` is the authority; a reason of
 * five characters is required and lands in the audit row.
 */
export function OrgLifecycleActions({
  orgId,
  orgCode,
  active,
  isHome,
}: OrgLifecycleActionsProps) {
  const router = useRouter()
  const [dialogOpen, setDialogOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  if (active && isHome) {
    // The database refuses it too; the control should never advertise an
    // action the home row cannot take.
    return (
      <span className="max-w-[16rem] text-[11px] leading-relaxed text-ink-400">
        {copy.homeProtected}
      </span>
    )
  }

  async function submit(reason: string) {
    setBusy(true)
    setError(null)
    setNotice(null)

    try {
      const result = await setOrgActiveAction({ orgId, active: !active, reason })
      if (!result.ok) {
        setError(result.message)
        return
      }

      setDialogOpen(false)
      setNotice(result.message)
      router.refresh()
    } catch {
      setError('The organisation state could not be changed.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="flex flex-col items-start gap-1">
      <Button
        type="button"
        variant={active ? 'outline' : 'primary'}
        size="sm"
        disabled={busy}
        loading={busy && !dialogOpen}
        onClick={() => {
          setNotice(null)
          setError(null)
          setDialogOpen(true)
        }}
        aria-label={`${active ? copy.deactivate : copy.activate} ${orgCode}`}
      >
        {active ? copy.deactivate : copy.activate}
      </Button>

      {notice ? (
        <p
          role="status"
          className="max-w-[16rem] text-[11px] leading-relaxed text-success"
        >
          {notice}
        </p>
      ) : null}

      {error && !dialogOpen ? (
        <p role="alert" className="max-w-[16rem] text-[11px] leading-relaxed text-danger">
          {error}
        </p>
      ) : null}

      {dialogOpen ? (
        <ReasonDialog
          title={active ? copy.deactivateTitle : copy.activateTitle}
          description={active ? copy.deactivateDescription : copy.activateDescription}
          confirmLabel={active ? copy.confirmDeactivate : copy.confirmActivate}
          tone={active ? 'danger' : 'primary'}
          busy={busy}
          serverError={error}
          onCancel={() => {
            if (!busy) setDialogOpen(false)
          }}
          onConfirm={(reason) => void submit(reason)}
        />
      ) : null}
    </div>
  )
}
