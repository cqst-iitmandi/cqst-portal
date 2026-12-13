'use client'

import { useState, type FormEvent } from 'react'

import { Button } from '@/components/ui/button'
import { Field } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Select } from '@/components/ui/select'
import {
  createInternship,
  createMtpAssignment,
  endAssignment,
  extendAssignment,
} from '@/server/actions/student-access'

export interface FacultyOption {
  id: string
  name: string
  email: string
}

interface Notice {
  ok: boolean
  text: string
}

function NoticeLine({ notice }: { notice: Notice | null }) {
  if (!notice) return null
  return (
    <p
      role="status"
      className={
        notice.ok
          ? 'border-l-2 border-success bg-success-soft/40 px-3 py-2 text-[12px] text-ink'
          : 'border-l-2 border-danger bg-danger-soft/40 px-3 py-2 text-[12px] text-ink'
      }
    >
      {notice.text}
    </p>
  )
}

function FacultySelect({
  faculty,
  id,
}: {
  faculty: readonly FacultyOption[]
  id: string
}) {
  return (
    <Select id={id} name="faculty" required defaultValue="">
      <option value="" disabled>
        Choose a professor
      </option>
      {faculty.map((person) => (
        <option key={person.id} value={person.email}>
          {person.name} — {person.email}
        </option>
      ))}
    </Select>
  )
}

/** Create form for a B.Tech / M.Sc MTP assignment. */
export function NewMtpForm({ faculty }: { faculty: readonly FacultyOption[] }) {
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<Notice | null>(null)

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const formElement = event.currentTarget
    const form = new FormData(formElement)
    setBusy(true)
    setNotice(null)
    try {
      const result = await createMtpAssignment({
        email: form.get('email'),
        role: form.get('role'),
        guideEmail: form.get('faculty'),
        term: form.get('term'),
        title: form.get('title'),
        startsOn: form.get('startsOn'),
        endsOn: form.get('endsOn'),
      })
      setNotice({ ok: result.ok, text: result.message })
      if (result.ok) formElement.reset()
    } finally {
      setBusy(false)
    }
  }

  return (
    <form
      onSubmit={onSubmit}
      className="space-y-4 rounded-sm border border-line bg-surface p-5"
    >
      <div>
        <p className="text-stamp text-ink-400">MTP assignment</p>
        <p className="mt-1 text-[12px] leading-relaxed text-ink-500">
          B.Tech and M.Sc students reach the portal only while this record is active. The
          account must already exist with the matching role.
        </p>
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <Field id="mtp-email" label="Student email" required>
          <Input id="mtp-email" name="email" type="email" required />
        </Field>
        <Field id="mtp-role" label="Programme" required>
          <Select id="mtp-role" name="role" defaultValue="btech">
            <option value="btech">B.Tech</option>
            <option value="msc">M.Sc.</option>
          </Select>
        </Field>
        <Field id="mtp-guide" label="Guide" required>
          <FacultySelect faculty={faculty} id="mtp-guide" />
        </Field>
        <Field id="mtp-term" label="Term" required hint="For example 2026-27 H1.">
          <Input id="mtp-term" name="term" required maxLength={40} />
        </Field>
        <Field id="mtp-title" label="Project title" required className="sm:col-span-2">
          <Input id="mtp-title" name="title" required maxLength={300} />
        </Field>
        <Field id="mtp-start" label="Starts on" required>
          <Input id="mtp-start" name="startsOn" type="date" required />
        </Field>
        <Field id="mtp-end" label="Access ends on" required>
          <Input id="mtp-end" name="endsOn" type="date" required />
        </Field>
      </div>

      <NoticeLine notice={notice} />
      <Button type="submit" loading={busy} disabled={faculty.length === 0}>
        Record MTP
      </Button>
    </form>
  )
}

/** Create form for an external or internal internship. */
export function NewInternshipForm({ faculty }: { faculty: readonly FacultyOption[] }) {
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<Notice | null>(null)

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const formElement = event.currentTarget
    const form = new FormData(formElement)
    const stipend = String(form.get('stipendAmount') ?? '').trim()
    setBusy(true)
    setNotice(null)
    try {
      const result = await createInternship({
        email: form.get('email'),
        kind: form.get('kind'),
        fullName: String(form.get('fullName') ?? '').trim() || undefined,
        institution: String(form.get('institution') ?? '').trim() || undefined,
        supervisorEmail: form.get('faculty'),
        title: form.get('title'),
        startsOn: form.get('startsOn'),
        endsOn: form.get('endsOn'),
        stipendAmount: stipend === '' ? undefined : stipend,
        notes: String(form.get('notes') ?? '').trim() || undefined,
      })
      setNotice({ ok: result.ok, text: result.message })
      if (result.ok) formElement.reset()
    } finally {
      setBusy(false)
    }
  }

  return (
    <form
      onSubmit={onSubmit}
      className="space-y-4 rounded-sm border border-line bg-surface p-5"
    >
      <div>
        <p className="text-stamp text-ink-400">Internship</p>
        <p className="mt-1 text-[12px] leading-relaxed text-ink-500">
          An external intern gets a temporary intern role, an org membership that ends
          with the internship, and no mailbox. If no account exists yet, name the intern
          and their institution and one is created here — a non-IIT address is allowed for
          an intern only. An internal internship sits on an existing student role.
        </p>
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <Field id="intern-email" label="Intern email" required>
          <Input id="intern-email" name="email" type="email" required />
        </Field>
        <Field id="intern-kind" label="Kind" required>
          <Select id="intern-kind" name="kind" defaultValue="external">
            <option value="external">External (temporary intern role)</option>
            <option value="internal">Internal (existing CQST student)</option>
          </Select>
        </Field>
        <Field
          id="intern-name"
          label="Full name"
          hint="External only, when no account exists yet."
        >
          <Input id="intern-name" name="fullName" maxLength={160} autoComplete="off" />
        </Field>
        <Field
          id="intern-institution"
          label="Institution"
          hint="External only: the intern’s home university or organisation."
        >
          <Input
            id="intern-institution"
            name="institution"
            maxLength={160}
            autoComplete="off"
          />
        </Field>
        <Field id="intern-supervisor" label="Supervisor" required>
          <FacultySelect faculty={faculty} id="intern-supervisor" />
        </Field>
        <Field id="intern-title" label="Internship title" required>
          <Input id="intern-title" name="title" required maxLength={300} />
        </Field>
        <Field id="intern-start" label="Starts on" required>
          <Input id="intern-start" name="startsOn" type="date" required />
        </Field>
        <Field id="intern-end" label="Access ends on" required>
          <Input id="intern-end" name="endsOn" type="date" required />
        </Field>
        <Field
          id="intern-stipend"
          label="Stipend (optional)"
          hint="Full amount, not a monthly rate."
        >
          <Input
            id="intern-stipend"
            name="stipendAmount"
            type="number"
            min="0"
            step="0.01"
          />
        </Field>
        <Field id="intern-notes" label="Notes (optional)">
          <Input id="intern-notes" name="notes" maxLength={2000} />
        </Field>
      </div>

      <NoticeLine notice={notice} />
      <Button type="submit" loading={busy} disabled={faculty.length === 0}>
        Record internship
      </Button>
    </form>
  )
}

/** Extend or close one assignment. Used in the list rows. */
export function AssignmentControls({
  kind,
  id,
  currentEnd,
}: {
  kind: 'mtp' | 'internship'
  id: string
  currentEnd: string
}) {
  const [busy, setBusy] = useState<'extend' | 'complete' | 'cancel' | null>(null)
  const [notice, setNotice] = useState<Notice | null>(null)
  const [endsOn, setEndsOn] = useState(currentEnd)

  async function runExtend() {
    setNotice(null)
    setBusy('extend')
    try {
      const result = await extendAssignment({ kind, id, endsOn })
      setNotice({ ok: result.ok, text: result.message })
    } finally {
      setBusy(null)
    }
  }

  async function runEnd(outcome: 'complete' | 'cancel') {
    setNotice(null)
    setBusy(outcome)
    try {
      const result = await endAssignment({ kind, id, outcome })
      setNotice({ ok: result.ok, text: result.message })
    } finally {
      setBusy(null)
    }
  }

  return (
    <div className="mt-2 space-y-2">
      <div className="flex flex-wrap items-end gap-2">
        <label className="flex flex-col gap-1 text-[11px] text-ink-400">
          End date
          <Input
            type="date"
            value={endsOn}
            onChange={(event) => setEndsOn(event.target.value)}
            className="h-8 w-[150px] text-[12px]"
          />
        </label>
        <Button
          size="sm"
          variant="outline"
          loading={busy === 'extend'}
          onClick={runExtend}
        >
          Extend
        </Button>
        <Button
          size="sm"
          variant="ghost"
          loading={busy === 'complete'}
          onClick={() => void runEnd('complete')}
        >
          Complete
        </Button>
        <Button
          size="sm"
          variant="danger"
          loading={busy === 'cancel'}
          onClick={() => void runEnd('cancel')}
        >
          Cancel access
        </Button>
      </div>
      <NoticeLine notice={notice} />
    </div>
  )
}
