'use client'

import { useState, type FormEvent } from 'react'
import { useRouter } from 'next/navigation'

import { Button } from '@/components/ui/button'
import { Field } from '@/components/ui/field'
import { Select } from '@/components/ui/select'
import { assignScholarToGroup } from '@/server/actions/groups'

export interface GroupMemberCandidate {
  id: string
  name: string
}

/** Add a scholar to the group (`profiles.group_id`). */
export function GroupMemberForm({
  groupId,
  candidates,
}: {
  groupId: string
  candidates: readonly GroupMemberCandidate[]
}) {
  const router = useRouter()

  const [studentId, setStudentId] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setError(null)

    if (!studentId) {
      setError('Choose a scholar.')
      return
    }

    setBusy(true)
    try {
      const result = await assignScholarToGroup({ groupId, studentId })
      if (!result.ok) {
        setError(result.message)
        return
      }
      setStudentId('')
      router.refresh()
    } finally {
      setBusy(false)
    }
  }

  if (candidates.length === 0) {
    return (
      <p className="text-[12px] leading-relaxed text-ink-400">
        Every active scholar is already in this group.
      </p>
    )
  }

  return (
    <form onSubmit={onSubmit} className="flex flex-col gap-4 sm:flex-row sm:items-end">
      <Field id="groupScholar" label="Add a scholar" className="flex-1">
        <Select
          id="groupScholar"
          value={studentId}
          onChange={(event) => setStudentId(event.target.value)}
        >
          <option value="">Choose a scholar</option>
          {candidates.map((person) => (
            <option key={person.id} value={person.id}>
              {person.name}
            </option>
          ))}
        </Select>
      </Field>

      <div className="flex flex-col gap-1.5">
        <Button type="submit" variant="outline" loading={busy}>
          Add to group
        </Button>
        {error ? (
          <p role="alert" className="max-w-[18rem] text-[11px] leading-snug text-danger">
            {error}
          </p>
        ) : null}
      </div>
    </form>
  )
}
