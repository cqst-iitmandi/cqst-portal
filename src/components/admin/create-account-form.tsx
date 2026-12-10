'use client'

import { useState, type FormEvent } from 'react'
import { Check } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Field } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Select } from '@/components/ui/select'
import { ROLES, type RoleKey } from '@/lib/rbac'
import { createAccount } from '@/server/actions/accounts'

export interface CreateAccountFormProps {
  /** Roles strictly below the actor's own rank, highest first. */
  creatableRoles: readonly RoleKey[]
  /** A super administrator may create another one only with an explicit confirmation. */
  canCreateSuperAdmin: boolean
}

function defaultRole(options: readonly RoleKey[]): RoleKey {
  // Scholars are the common case; fall back to the highest option offered.
  return options.includes('phd') ? 'phd' : (options[0] ?? 'phd')
}

export function CreateAccountForm({
  creatableRoles,
  canCreateSuperAdmin,
}: CreateAccountFormProps) {
  const options: RoleKey[] = [
    ...creatableRoles,
    ...(canCreateSuperAdmin ? (['super_admin'] as const) : []),
  ]

  const [email, setEmail] = useState('')
  const [fullName, setFullName] = useState('')
  const [role, setRole] = useState<RoleKey>(() => defaultRole(options))
  const [department, setDepartment] = useState('')
  const [confirmSuperAdmin, setConfirmSuperAdmin] = useState(false)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null)

  async function onSubmit(event: FormEvent) {
    event.preventDefault()
    setBusy(true)
    setNotice(null)
    try {
      const result = await createAccount({
        email,
        fullName,
        role,
        department: department || undefined,
        confirmSuperAdmin: role === 'super_admin' ? confirmSuperAdmin : undefined,
      })
      setNotice({ ok: result.ok, text: result.message ?? (result.ok ? 'Created.' : 'Failed.') })
      if (result.ok) {
        setEmail('')
        setFullName('')
        setDepartment('')
        setConfirmSuperAdmin(false)
        setRole(defaultRole(options))
      }
    } finally {
      setBusy(false)
    }
  }

  return (
    <form onSubmit={onSubmit} className="space-y-4 rounded-sm border border-line bg-surface p-5">
      <p className="text-stamp text-ink-400">Create an account</p>
      <p className="text-[12px] leading-relaxed text-ink-500">
        A random temporary password is generated and emailed to the person. They must change it
        at first sign-in. You may create only roles ranked below your own.
      </p>

      <div className="grid gap-4 sm:grid-cols-2">
        <Field id="newEmail" label="Email" required>
          <Input
            id="newEmail"
            type="email"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            placeholder="name@students.iitmandi.ac.in"
            required
          />
        </Field>
        <Field id="newName" label="Full name" required>
          <Input
            id="newName"
            value={fullName}
            onChange={(event) => setFullName(event.target.value)}
            required
          />
        </Field>
        <Field
          id="newRole"
          label="Role"
          required
          hint={options.length === 0 ? 'No role is below your own.' : undefined}
        >
          <Select
            id="newRole"
            value={role}
            onChange={(event) => {
              const next = event.target.value as RoleKey
              setRole(next)
              if (next !== 'super_admin') setConfirmSuperAdmin(false)
            }}
            disabled={options.length === 0}
          >
            {options.map((item) => (
              <option key={item} value={item}>
                {ROLES[item].label}
              </option>
            ))}
          </Select>
        </Field>
        <Field id="newDept" label="Department" hint="Optional">
          <Input
            id="newDept"
            value={department}
            onChange={(event) => setDepartment(event.target.value)}
          />
        </Field>
      </div>

      {role === 'super_admin' ? (
        <label className="flex items-start gap-2.5 border-l-2 border-gold bg-gold-50/60 px-3 py-2.5 text-[12px] leading-relaxed text-ink-600">
          <input
            type="checkbox"
            checked={confirmSuperAdmin}
            onChange={(event) => setConfirmSuperAdmin(event.target.checked)}
            className="mt-0.5 size-3.5 accent-ink"
          />
          <span>
            I understand this creates another super administrator, who can grant any role and
            change every setting.
          </span>
        </label>
      ) : null}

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

      <Button
        type="submit"
        variant="primary"
        loading={busy}
        disabled={
          options.length === 0 ||
          busy ||
          (role === 'super_admin' && !confirmSuperAdmin)
        }
      >
        Create account and email password
      </Button>
    </form>
  )
}
