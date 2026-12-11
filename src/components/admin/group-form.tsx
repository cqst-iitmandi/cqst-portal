'use client'

import { useState, type FormEvent } from 'react'
import { useRouter } from 'next/navigation'

import { Button } from '@/components/ui/button'
import { Field } from '@/components/ui/field'
import { Input, Textarea } from '@/components/ui/input'
import { Select } from '@/components/ui/select'
import { createGroup, updateGroup } from '@/server/actions/groups'

export interface GroupPerson {
  id: string
  name: string
}

export interface GroupFormProps {
  /** Professors the actor may create a group for. */
  advisors: readonly GroupPerson[]
  /** The signed-in person, offered as "Myself" when they hold a faculty role. */
  selfName: string
  selfIsFaculty: boolean
  /** True for the office, chair and super admin: choose whose group it is. */
  canChooseAdvisor: boolean
}

function Notice({ notice }: { notice: { ok: boolean; text: string } | null }) {
  if (!notice) return null
  return (
    <p
      role="status"
      className={
        notice.ok
          ? 'border-l-2 border-success bg-success-soft/50 px-3 py-2 text-[12px] text-success'
          : 'border-l-2 border-danger bg-danger-soft/40 px-3 py-2 text-[12px] text-danger'
      }
    >
      {notice.text}
    </p>
  )
}

/** Create a research group. One group per professor, enforced by the schema. */
export function GroupForm({
  advisors,
  selfName,
  selfIsFaculty,
  canChooseAdvisor,
}: GroupFormProps) {
  const router = useRouter()

  const [name, setName] = useState('')
  const [code, setCode] = useState('')
  const [advisorId, setAdvisorId] = useState('')
  const [description, setDescription] = useState('')
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null)

  const mustChooseAdvisor = canChooseAdvisor && !selfIsFaculty

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setNotice(null)

    if (mustChooseAdvisor && advisorId === '') {
      setNotice({ ok: false, text: 'Choose the professor whose group this is.' })
      return
    }

    setBusy(true)
    try {
      const result = await createGroup({
        name,
        code: code.trim() || undefined,
        description: description.trim() || undefined,
        advisorId: advisorId || undefined,
      })

      setNotice({ ok: result.ok, text: result.message })

      if (result.ok) {
        setName('')
        setCode('')
        setDescription('')
        setAdvisorId('')
        if (result.id) router.push(`/admin/groups/${result.id}`)
        router.refresh()
      }
    } finally {
      setBusy(false)
    }
  }

  return (
    <form onSubmit={onSubmit} className="space-y-4">
      <div className="grid gap-4 sm:grid-cols-2">
        <Field id="groupName" label="Group name" required>
          <Input
            id="groupName"
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder="Quantum Imaging Group"
            maxLength={120}
            required
          />
        </Field>

        <Field
          id="groupCode"
          label="Short code"
          hint="Acronym used for server groups and tagging, e.g. QIG."
        >
          <Input
            id="groupCode"
            value={code}
            onChange={(event) => setCode(event.target.value.toUpperCase())}
            placeholder="QIG"
            maxLength={16}
            pattern="[A-Za-z0-9-]+"
          />
        </Field>

        {canChooseAdvisor ? (
          <Field
            id="groupAdvisor"
            label="Professor"
            hint={
              selfIsFaculty
                ? 'Leave on yourself, or name another professor.'
                : 'A group belongs to one professor.'
            }
            required={mustChooseAdvisor}
          >
            <Select
              id="groupAdvisor"
              value={advisorId}
              onChange={(event) => setAdvisorId(event.target.value)}
              required={mustChooseAdvisor}
            >
              {selfIsFaculty ? <option value="">Myself — {selfName}</option> : null}
              {!selfIsFaculty ? <option value="">Choose a professor</option> : null}
              {advisors.map((person) => (
                <option key={person.id} value={person.id}>
                  {person.name}
                </option>
              ))}
            </Select>
          </Field>
        ) : (
          <div className="rounded-sm border border-line bg-paper px-4 py-3">
            <p className="text-stamp text-ink-400">Professor</p>
            <p className="mt-1 text-[13px] text-ink">{selfName}</p>
            <p className="mt-0.5 text-[11px] text-ink-400">
              The group is created under your name.
            </p>
          </div>
        )}
      </div>

      <Field
        id="groupDescription"
        label="Description"
        hint="Research area, or how the group is organised. Optional."
      >
        <Textarea
          id="groupDescription"
          rows={3}
          value={description}
          onChange={(event) => setDescription(event.target.value)}
          maxLength={1000}
        />
      </Field>

      <Notice notice={notice} />

      <Button type="submit" variant="primary" loading={busy}>
        Create group
      </Button>
    </form>
  )
}

export interface GroupEditFormProps {
  group: { id: string; name: string; code: string | null; description: string | null }
}

/** Rename a group or change its description. The advisor never moves. */
export function GroupEditForm({ group }: GroupEditFormProps) {
  const router = useRouter()

  const [name, setName] = useState(group.name)
  const [code, setCode] = useState(group.code ?? '')
  const [description, setDescription] = useState(group.description ?? '')
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null)

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setNotice(null)
    setBusy(true)
    try {
      const result = await updateGroup({
        groupId: group.id,
        name,
        code: code.trim() || undefined,
        description: description.trim() || undefined,
      })
      setNotice({ ok: result.ok, text: result.message })
      if (result.ok) router.refresh()
    } finally {
      setBusy(false)
    }
  }

  return (
    <form onSubmit={onSubmit} className="space-y-4">
      <Field id="editGroupName" label="Group name" required>
        <Input
          id="editGroupName"
          value={name}
          onChange={(event) => setName(event.target.value)}
          maxLength={120}
          required
        />
      </Field>

      <Field
        id="editGroupCode"
        label="Short code"
        hint="Used for server groups and tagging."
      >
        <Input
          id="editGroupCode"
          value={code}
          onChange={(event) => setCode(event.target.value.toUpperCase())}
          maxLength={16}
          pattern="[A-Za-z0-9-]+"
        />
      </Field>

      <Field id="editGroupDescription" label="Description">
        <Textarea
          id="editGroupDescription"
          rows={3}
          value={description}
          onChange={(event) => setDescription(event.target.value)}
          maxLength={1000}
        />
      </Field>

      <Notice notice={notice} />

      <Button type="submit" variant="outline" loading={busy}>
        Save changes
      </Button>
    </form>
  )
}
