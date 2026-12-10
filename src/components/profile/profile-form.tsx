'use client'

import { useState, type FormEvent } from 'react'
import Link from 'next/link'
import { Check } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Field } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { updateOwnProfile } from '@/server/actions/accounts'

export interface ProfileFormProps {
  email: string
  fullName: string
  displayName: string | null
  department: string | null
  roleTitle: string | null
  roleLabel: string
}

export function ProfileForm(props: ProfileFormProps) {
  const [fullName, setFullName] = useState(props.fullName)
  const [displayName, setDisplayName] = useState(props.displayName ?? '')
  const [department, setDepartment] = useState(props.department ?? '')
  const [roleTitle, setRoleTitle] = useState(props.roleTitle ?? '')
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null)

  async function onSubmit(event: FormEvent) {
    event.preventDefault()
    setBusy(true)
    setNotice(null)
    try {
      const result = await updateOwnProfile({
        fullName,
        displayName: displayName || undefined,
        department: department || undefined,
        roleTitle: roleTitle || undefined,
      })
      setNotice({ ok: result.ok, text: result.message ?? (result.ok ? 'Saved.' : 'Failed.') })
    } finally {
      setBusy(false)
    }
  }

  return (
    <form onSubmit={onSubmit} className="max-w-xl space-y-5">
      <Field id="email" label="Email">
        <Input id="email" value={props.email} disabled />
      </Field>

      <Field id="role" label="Role">
        <Input id="role" value={props.roleLabel} disabled />
      </Field>

      <Field id="fullName" label="Full name" required>
        <Input
          id="fullName"
          value={fullName}
          onChange={(event) => setFullName(event.target.value)}
          required
        />
      </Field>

      <Field id="displayName" label="Display name" hint="Optional, shown in listings.">
        <Input
          id="displayName"
          value={displayName}
          onChange={(event) => setDisplayName(event.target.value)}
        />
      </Field>

      <div className="grid gap-4 sm:grid-cols-2">
        <Field id="department" label="Department">
          <Input
            id="department"
            value={department}
            onChange={(event) => setDepartment(event.target.value)}
          />
        </Field>
        <Field id="roleTitle" label="Title">
          <Input
            id="roleTitle"
            value={roleTitle}
            onChange={(event) => setRoleTitle(event.target.value)}
          />
        </Field>
      </div>

      {notice ? (
        <p
          role="status"
          className={
            notice.ok
              ? 'flex items-center gap-2 border-l-2 border-success bg-success-soft/50 px-3 py-2 text-[12px] text-success'
              : 'border-l-2 border-danger bg-danger-soft/40 px-3 py-2 text-[12px] text-danger'
          }
        >
          {notice.ok ? <Check aria-hidden="true" className="size-3.5" /> : null}
          {notice.text}
        </p>
      ) : null}

      <div className="flex items-center gap-4 border-t border-line pt-5">
        <Button type="submit" variant="primary" loading={busy}>
          Save changes
        </Button>
        <Link
          href="/forgot-password"
          className="rounded-xs text-[12px] text-ink-500 hover:text-ink"
        >
          Change password
        </Link>
      </div>
    </form>
  )
}
