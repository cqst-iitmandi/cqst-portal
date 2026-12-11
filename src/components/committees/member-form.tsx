'use client'

import { useState, type FormEvent } from 'react'
import { useRouter } from 'next/navigation'

import { committeeCopy } from '@/components/committees/copy'
import { ReviewLink } from '@/components/committees/review-link'
import { Button } from '@/components/ui/button'
import { Field } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Select } from '@/components/ui/select'
import { addCommitteeMemberAction } from '@/server/actions/committees'

export interface FacultyOption {
  id: string
  name: string
}

type Mode = 'internal' | 'external'

const ROLE_OPTIONS = [
  { value: 'chair', label: 'Chair' },
  { value: 'member', label: 'Member' },
  { value: 'co_guide', label: 'Co-guide' },
  { value: 'guide', label: 'Guide' },
] as const

/**
 * Add an internal or external committee member.
 *
 * An external reviewer gets no account and no role; the action mints a private
 * token and emails the review link. The returned token is shown here as well so
 * the office can pass it on if mail is not configured.
 */
export function CommitteeMemberForm({
  committeeId,
  people,
}: {
  committeeId: string
  people: readonly FacultyOption[]
}) {
  const router = useRouter()
  const [mode, setMode] = useState<Mode>('internal')
  const [memberRole, setMemberRole] = useState<string>('member')
  const [userId, setUserId] = useState('')
  const [externalName, setExternalName] = useState('')
  const [externalEmail, setExternalEmail] = useState('')
  const [externalAffiliation, setExternalAffiliation] = useState('')
  const [externalTitle, setExternalTitle] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [token, setToken] = useState<string | null>(null)

  function reset() {
    setUserId('')
    setExternalName('')
    setExternalEmail('')
    setExternalAffiliation('')
    setExternalTitle('')
  }

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setError(null)
    setMessage(null)
    setToken(null)

    if (mode === 'internal' && !userId) {
      setError('Choose a member from the directory.')
      return
    }
    if (mode === 'external' && (!externalName.trim() || !externalEmail.trim())) {
      setError('An external reviewer needs a name and an email address.')
      return
    }

    setBusy(true)
    try {
      const result = await addCommitteeMemberAction({
        committeeId,
        memberRole,
        userId: mode === 'internal' ? userId : undefined,
        externalName: mode === 'external' ? externalName : undefined,
        externalEmail: mode === 'external' ? externalEmail : undefined,
        externalAffiliation: mode === 'external' ? externalAffiliation : undefined,
        externalTitle: mode === 'external' ? externalTitle : undefined,
      })

      if (!result.ok) {
        setError(result.message)
        return
      }

      setMessage(result.message)
      setToken(result.token ?? null)
      reset()
      router.refresh()
    } finally {
      setBusy(false)
    }
  }

  return (
    <form onSubmit={onSubmit} className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        {(
          [
            { value: 'internal', label: committeeCopy.detail.internal },
            { value: 'external', label: committeeCopy.detail.external },
          ] as const
        ).map((option) => (
          <button
            key={option.value}
            type="button"
            onClick={() => setMode(option.value)}
            aria-pressed={mode === option.value}
            className={
              mode === option.value
                ? 'rounded-xs border border-gold bg-gold-50 px-2.5 py-1 text-[12px] font-medium text-gold-700'
                : 'rounded-xs border border-line bg-surface px-2.5 py-1 text-[12px] text-ink-500 hover:border-line-strong'
            }
          >
            {option.label}
          </button>
        ))}
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        {mode === 'internal' ? (
          <Field id="committeeMember" label="Member" className="sm:col-span-2">
            <Select
              id="committeeMember"
              value={userId}
              onChange={(event) => setUserId(event.target.value)}
            >
              <option value="">Choose a professor</option>
              {people.map((person) => (
                <option key={person.id} value={person.id}>
                  {person.name}
                </option>
              ))}
            </Select>
          </Field>
        ) : (
          <>
            <Field id="externalName" label={committeeCopy.detail.name} required>
              <Input
                id="externalName"
                value={externalName}
                onChange={(event) => setExternalName(event.target.value)}
                maxLength={160}
              />
            </Field>
            <Field id="externalEmail" label={committeeCopy.detail.email} required>
              <Input
                id="externalEmail"
                type="email"
                value={externalEmail}
                onChange={(event) => setExternalEmail(event.target.value)}
                maxLength={200}
              />
            </Field>
            <Field id="externalAffiliation" label={committeeCopy.detail.affiliation}>
              <Input
                id="externalAffiliation"
                value={externalAffiliation}
                onChange={(event) => setExternalAffiliation(event.target.value)}
                maxLength={160}
              />
            </Field>
            <Field id="externalTitle" label={committeeCopy.detail.titleLabel}>
              <Input
                id="externalTitle"
                value={externalTitle}
                onChange={(event) => setExternalTitle(event.target.value)}
                maxLength={160}
              />
            </Field>
          </>
        )}

        <Field id="memberRole" label={committeeCopy.detail.role}>
          <Select
            id="memberRole"
            value={memberRole}
            onChange={(event) => setMemberRole(event.target.value)}
          >
            {ROLE_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </Select>
        </Field>
      </div>

      <div className="flex flex-col gap-2">
        <Button type="submit" variant="outline" loading={busy} className="self-start">
          {committeeCopy.detail.add}
        </Button>
        {error ? (
          <p role="alert" className="text-[12px] leading-snug text-danger">
            {error}
          </p>
        ) : null}
        {message ? (
          <p role="status" className="text-[12px] leading-snug text-success">
            {message}
          </p>
        ) : null}
        {token ? (
          <div className="space-y-1">
            <p className="text-[11px] text-ink-400">
              {committeeCopy.detail.reviewLinkHint}
            </p>
            <ReviewLink token={token} />
          </div>
        ) : null}
      </div>

      {mode === 'external' ? (
        <p className="max-w-xl text-[11px] leading-relaxed text-ink-400">
          An external reviewer does not receive an account or a portal role. They see only
          the scholar, the guide, their own committee role and the approved reports.
        </p>
      ) : null}
    </form>
  )
}
