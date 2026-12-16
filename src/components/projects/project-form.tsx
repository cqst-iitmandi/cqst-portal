'use client'

import { useState, type FormEvent } from 'react'
import { useRouter } from 'next/navigation'

import { Button } from '@/components/ui/button'
import { Field } from '@/components/ui/field'
import { Input, Textarea } from '@/components/ui/input'
import { Select } from '@/components/ui/select'
import { createProject } from '@/server/actions/projects'

export interface PiOption {
  id: string
  full_name: string
  email: string
}

export interface ProjectFormProps {
  /** True for the office and the super admin, who may nominate another PI. */
  canChoosePi: boolean
  /** False when the creator cannot lead a project themselves (office, super admin). */
  creatorIsFaculty: boolean
  creatorName: string
  /** Active professors other than the creator. Empty when the PI is fixed. */
  piOptions: readonly PiOption[]
  /** Where to go after creation; defaults to the project detail page. */
  afterCreatePath?: string
}

export function ProjectForm({
  canChoosePi,
  creatorIsFaculty,
  creatorName,
  piOptions,
  afterCreatePath,
}: ProjectFormProps) {
  const router = useRouter()

  const [code, setCode] = useState('')
  const [title, setTitle] = useState('')
  const [agency, setAgency] = useState('')
  const [amount, setAmount] = useState('')
  const [startsOn, setStartsOn] = useState('')
  const [endsOn, setEndsOn] = useState('')
  const [piId, setPiId] = useState('')
  const [description, setDescription] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setError(null)

    if (endsOn && startsOn && endsOn < startsOn) {
      setError('The end date must be on or after the start date.')
      return
    }

    if (canChoosePi && !creatorIsFaculty && !piId) {
      setError('Choose the professor who leads this project.')
      return
    }

    const sanctionedAmount = amount.trim() === '' ? undefined : Number(amount)
    if (sanctionedAmount !== undefined && Number.isNaN(sanctionedAmount)) {
      setError('Enter the sanctioned amount as a number.')
      return
    }

    setBusy(true)
    try {
      const result = await createProject({
        code,
        title,
        agency: agency.trim() || undefined,
        sanctionedAmount,
        startsOn: startsOn || undefined,
        endsOn: endsOn || undefined,
        description: description.trim() || undefined,
        piId: piId || undefined,
      })

      if (!result.ok) {
        setError(result.message)
        return
      }

      router.push(afterCreatePath ?? `/projects/${encodeURIComponent(result.code)}`)
      router.refresh()
    } finally {
      setBusy(false)
    }
  }

  return (
    <form onSubmit={onSubmit} className="space-y-6">
      <div className="grid gap-4 sm:grid-cols-2">
        <Field
          id="code"
          label="Project code"
          hint="Short and unique, for example SP-2026."
          required
        >
          <Input
            id="code"
            value={code}
            onChange={(event) => setCode(event.target.value.toUpperCase())}
            placeholder="SP-2026"
            maxLength={40}
            minLength={2}
            pattern="[A-Za-z0-9][A-Za-z0-9._-]{1,39}"
            autoComplete="off"
            spellCheck={false}
            className="font-mono"
            required
          />
        </Field>

        <Field id="agency" label="Funding agency" hint="Optional.">
          <Input
            id="agency"
            value={agency}
            onChange={(event) => setAgency(event.target.value)}
            placeholder="Science and Engineering Research Board"
            maxLength={200}
          />
        </Field>
      </div>

      <Field id="title" label="Title" required>
        <Input
          id="title"
          value={title}
          onChange={(event) => setTitle(event.target.value)}
          placeholder="Photonic sensing for low-light imaging"
          maxLength={200}
          required
        />
      </Field>

      <div className="grid gap-4 sm:grid-cols-3">
        <Field id="amount" label="Sanctioned amount" hint="In rupees; optional.">
          <Input
            id="amount"
            type="number"
            inputMode="decimal"
            min="0"
            step="1"
            value={amount}
            onChange={(event) => setAmount(event.target.value)}
            placeholder="0"
            className="tnum font-mono"
          />
        </Field>

        <Field id="startsOn" label="Starts">
          <Input
            id="startsOn"
            type="date"
            value={startsOn}
            onChange={(event) => setStartsOn(event.target.value)}
          />
        </Field>

        <Field id="endsOn" label="Ends">
          <Input
            id="endsOn"
            type="date"
            value={endsOn}
            min={startsOn || undefined}
            onChange={(event) => setEndsOn(event.target.value)}
          />
        </Field>
      </div>

      {canChoosePi ? (
        <Field
          id="piId"
          label="Principal investigator"
          hint="Leave as yourself unless another member leads the project."
        >
          <Select
            id="piId"
            value={piId}
            onChange={(event) => setPiId(event.target.value)}
          >
            {creatorIsFaculty ? (
              <option value="">Myself — {creatorName}</option>
            ) : (
              <option value="">Choose a professor</option>
            )}
            {piOptions.map((person) => (
              <option key={person.id} value={person.id}>
                {person.full_name} — {person.email}
              </option>
            ))}
          </Select>
        </Field>
      ) : (
        <div className="rounded-sm border border-line bg-paper px-4 py-3">
          <p className="text-stamp text-ink-400">Principal investigator</p>
          <p className="mt-1 text-[13px] text-ink">{creatorName}</p>
          <p className="mt-0.5 text-[11px] text-ink-400">
            The creator is recorded as the principal investigator.
          </p>
        </div>
      )}

      <Field
        id="description"
        label="Description"
        hint="Objectives, scope and anything a new member should know."
      >
        <Textarea
          id="description"
          rows={4}
          value={description}
          onChange={(event) => setDescription(event.target.value)}
          maxLength={5000}
        />
      </Field>

      {error ? (
        <p
          role="alert"
          className="border-l-2 border-danger bg-danger-soft/40 px-3 py-2 text-[12px] text-danger"
        >
          {error}
        </p>
      ) : null}

      <div className="flex items-center gap-3 border-t border-line pt-5">
        <Button type="submit" variant="primary" size="lg" loading={busy}>
          Create project
        </Button>
        <p className="text-[12px] text-ink-400">
          The project starts as active. Add members from the project card on this page.
        </p>
      </div>
    </form>
  )
}
