'use client'

import { useState, type FormEvent } from 'react'
import { useRouter } from 'next/navigation'

import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Field } from '@/components/ui/field'
import { Input, Textarea } from '@/components/ui/input'
import { Select } from '@/components/ui/select'
import { createAnnouncement } from '@/server/actions/announcements'

import {
  ANNOUNCEMENT_KINDS,
  AUDIENCES,
  type AnnouncementKind,
  type AudiencePreset,
} from './copy'

interface Draft {
  title: string
  body: string
  kind: AnnouncementKind
  audience: AudiencePreset
  pinned: boolean
  state: 'draft' | 'published'
}

const INITIAL: Draft = {
  title: '',
  body: '',
  kind: 'notice',
  audience: 'all',
  pinned: false,
  state: 'draft',
}

export interface AnnouncementFormProps {
  /** Pinning is reserved for the chair and the super admin. */
  canPin: boolean
}

export function AnnouncementForm({ canPin }: AnnouncementFormProps) {
  const router = useRouter()
  const [draft, setDraft] = useState<Draft>(INITIAL)
  const [fields, setFields] = useState<Record<string, string>>({})
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  function set<K extends keyof Draft>(key: K, value: Draft[K]) {
    setDraft((current) => ({ ...current, [key]: value }))
  }

  async function onSubmit(event: FormEvent) {
    event.preventDefault()
    setError(null)
    setFields({})

    setBusy(true)
    try {
      const formData = new FormData()
      formData.set('title', draft.title)
      formData.set('body', draft.body)
      formData.set('kind', draft.kind)
      formData.set('audience', draft.audience)
      formData.set('pinned', draft.pinned ? 'on' : 'off')
      formData.set('state', draft.state)

      const result = await createAnnouncement(formData)
      if (!result.ok) {
        setError(result.message)
        setFields(result.fields ?? {})
        return
      }

      router.push(`/announcements/${result.id}`)
      router.refresh()
    } catch {
      setError('The announcement could not be saved. Try again.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <form onSubmit={onSubmit} className="space-y-6">
      <Field id="title" label="Title" required error={fields['title']}>
        <Input
          id="title"
          value={draft.title}
          onChange={(event) => set('title', event.target.value)}
          placeholder="Winter school registration closes on 13 December"
          invalid={Boolean(fields['title'])}
          required
        />
      </Field>

      <Field
        id="body"
        label="Body"
        hint="Plain text. A blank line starts a new paragraph."
        required
        error={fields['body']}
      >
        <Textarea
          id="body"
          rows={10}
          value={draft.body}
          onChange={(event) => set('body', event.target.value)}
          invalid={Boolean(fields['body'])}
          required
        />
      </Field>

      <div className="grid gap-4 sm:grid-cols-2">
        <Field id="kind" label="Kind">
          <Select
            id="kind"
            value={draft.kind}
            onChange={(event) => set('kind', event.target.value as AnnouncementKind)}
          >
            {ANNOUNCEMENT_KINDS.map((kind) => (
              <option key={kind.value} value={kind.value}>
                {kind.label}
              </option>
            ))}
          </Select>
        </Field>

        <Field
          id="audience"
          label="Audience"
          hint="Recorded for targeting; centre membership still governs access."
        >
          <Select
            id="audience"
            value={draft.audience}
            onChange={(event) => set('audience', event.target.value as AudiencePreset)}
          >
            {AUDIENCES.map((audience) => (
              <option key={audience.value} value={audience.value}>
                {audience.label}
              </option>
            ))}
          </Select>
        </Field>
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <Field id="state" label="Save as">
          <Select
            id="state"
            value={draft.state}
            onChange={(event) =>
              set('state', event.target.value === 'published' ? 'published' : 'draft')
            }
          >
            <option value="draft">Draft — staff only</option>
            <option value="published">Published — visible to the centre</option>
          </Select>
        </Field>

        <div className="flex flex-col justify-end gap-1.5">
          {canPin ? (
            <label className="inline-flex cursor-pointer items-center gap-2.5 text-[13px] text-ink">
              <Checkbox
                checked={draft.pinned}
                onChange={(event) => set('pinned', event.target.checked)}
              />
              Pin to the top of the list
            </label>
          ) : (
            <p className="text-[11px] leading-relaxed text-ink-400">
              Only the chair and the super admin may pin an announcement.
            </p>
          )}
        </div>
      </div>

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
          {draft.state === 'published' ? 'Publish' : 'Save draft'}
        </Button>
        <p className="text-[12px] text-ink-400">
          {draft.state === 'published'
            ? 'Published items are visible to every member immediately.'
            : 'Drafts stay with you until you publish them.'}
        </p>
      </div>
    </form>
  )
}
