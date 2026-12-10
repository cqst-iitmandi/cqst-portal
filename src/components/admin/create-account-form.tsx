'use client'

import { useState, type FormEvent } from 'react'
import { Check } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Field } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Select } from '@/components/ui/select'
import { createAccount } from '@/server/actions/accounts'

const ROLES = [
  { value: 'phd', label: 'PhD Scholar' },
  { value: 'mtech', label: 'M.Tech (Research) Scholar' },
  { value: 'project_staff', label: 'Project Staff' },
  { value: 'prof', label: 'Professor / Advisor' },
  { value: 'office', label: 'Office Staff' },
  { value: 'chair', label: 'Chairperson' },
  { value: 'super_admin', label: 'Super Administrator' },
] as const

export function CreateAccountForm({
  canCreateSuper,
  canCreateChair = false,
}: {
  canCreateSuper: boolean
  canCreateChair?: boolean
}) {
  const [email, setEmail] = useState('')
  const [fullName, setFullName] = useState('')
  const [role, setRole] = useState('phd')
  const [department, setDepartment] = useState('')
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
      })
      setNotice({ ok: result.ok, text: result.message ?? (result.ok ? 'Created.' : 'Failed.') })
      if (result.ok) {
        setEmail('')
        setFullName('')
        setDepartment('')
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
        at first sign-in.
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
        <Field id="newRole" label="Role" required>
          <Select id="newRole" value={role} onChange={(event) => setRole(event.target.value)}>
            {ROLES.filter((item) => {
              if (item.value === 'super_admin') return canCreateSuper
              if (item.value === 'chair') return canCreateSuper || canCreateChair
              return true
            }).map((item) => (
              <option key={item.value} value={item.value}>
                {item.label}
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

      <Button type="submit" variant="primary" loading={busy}>
        Create account and email password
      </Button>
    </form>
  )
}
