'use client'

import { useState, type FormEvent } from 'react'
import { useRouter } from 'next/navigation'

import { Button } from '@/components/ui/button'
import { Field } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Select } from '@/components/ui/select'
import { MEMBER_ROLE_OPTIONS } from '@/components/projects/labels'
import { addProjectMember } from '@/server/actions/projects'

export interface MemberCandidate {
  id: string
  full_name: string
  role_title: string | null
}

export interface MemberFormProps {
  projectId: string
  people: readonly MemberCandidate[]
  /** True when the actor's appointment is final (the project lead). */
  finalApproval: boolean
}

export function MemberForm({ projectId, people, finalApproval }: MemberFormProps) {
  const router = useRouter()

  const [userId, setUserId] = useState('')
  const [memberRole, setMemberRole] = useState('jrf')
  const [stipend, setStipend] = useState('')
  const [joinedOn, setJoinedOn] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setError(null)

    if (!userId) {
      setError('Choose a person to add.')
      return
    }

    const parsedStipend = stipend.trim() === '' ? undefined : Number(stipend)
    if (parsedStipend !== undefined && Number.isNaN(parsedStipend)) {
      setError('Enter the stipend as a number.')
      return
    }

    setBusy(true)
    try {
      const result = await addProjectMember({
        projectId,
        userId,
        memberRole,
        stipend: parsedStipend,
        joinedOn: joinedOn || undefined,
      })

      if (!result.ok) {
        setError(result.message)
        return
      }

      setUserId('')
      setStipend('')
      setJoinedOn('')
      router.refresh()
    } finally {
      setBusy(false)
    }
  }

  if (people.length === 0) {
    return (
      <p className="text-[12px] leading-relaxed text-ink-400">
        Everyone in the directory already has a membership record here.
      </p>
    )
  }

  return (
    <form onSubmit={onSubmit} className="space-y-4">
      <div className="grid gap-4 sm:grid-cols-2">
        <Field id="member" label="Person" required>
          <Select
            id="member"
            value={userId}
            onChange={(event) => setUserId(event.target.value)}
            required
          >
            <option value="">Choose a person</option>
            {people.map((person) => (
              <option key={person.id} value={person.id}>
                {person.full_name}
                {person.role_title ? ` — ${person.role_title}` : ''}
              </option>
            ))}
          </Select>
        </Field>

        <Field id="memberRole" label="Role" required>
          <Select
            id="memberRole"
            value={memberRole}
            onChange={(event) => setMemberRole(event.target.value)}
          >
            {MEMBER_ROLE_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </Select>
        </Field>
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <Field id="stipend" label="Stipend" hint="Monthly, in rupees; optional.">
          <Input
            id="stipend"
            type="number"
            inputMode="decimal"
            min="0"
            step="1"
            value={stipend}
            onChange={(event) => setStipend(event.target.value)}
            placeholder="0"
            className="tnum font-mono"
          />
        </Field>

        <Field id="joinedOn" label="Joining date" hint="Defaults to today.">
          <Input
            id="joinedOn"
            type="date"
            value={joinedOn}
            onChange={(event) => setJoinedOn(event.target.value)}
          />
        </Field>
      </div>

      <p className="text-[11px] leading-relaxed text-ink-400">
        {finalApproval
          ? 'As project lead your appointment is final: the member is added as active.'
          : 'Your nomination is filed as pending. The project lead approves it.'}
      </p>

      {error ? (
        <p
          role="alert"
          className="border-l-2 border-danger bg-danger-soft/40 px-3 py-2 text-[12px] text-danger"
        >
          {error}
        </p>
      ) : null}

      <Button type="submit" variant="primary" size="md" loading={busy}>
        Add member
      </Button>
    </form>
  )
}
