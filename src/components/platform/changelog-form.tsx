'use client'

import { useState, type FormEvent } from 'react'
import { useRouter } from 'next/navigation'

import { Button } from '@/components/ui/button'
import { Field } from '@/components/ui/field'
import { Input, Textarea } from '@/components/ui/input'
import { publishPlatformChangelogAction } from '@/server/actions/platform'
import {
  changelogBody,
  CHANGELOG_BODY_MAX,
  CHANGELOG_TITLE_MAX,
} from '@/server/services/platform-policy'
import { platformCopy } from './copy'

const copy = platformCopy.changelog

function previewParagraphs(body: string): string[] {
  return body
    .split(/\n{2,}/)
    .map((paragraph) => paragraph.trim())
    .filter((paragraph) => paragraph.length > 0)
}

export function ChangelogForm() {
  const router = useRouter()
  const [title, setTitle] = useState('')
  const [version, setVersion] = useState('')
  const [body, setBody] = useState('')
  const [publishedAt, setPublishedAt] = useState('')
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null)

  const preview = body.trim().length > 0 ? changelogBody(version || '—', body) : ''

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setBusy(true)
    setNotice(null)

    try {
      const result = await publishPlatformChangelogAction({
        title,
        body,
        version,
        publishedAt: publishedAt.length > 0 ? new Date(publishedAt).toISOString() : null,
      })

      if (result.ok) {
        setNotice({ ok: true, text: copy.published(title.trim()) })
        setTitle('')
        setVersion('')
        setBody('')
        setPublishedAt('')
        router.refresh()
      } else {
        setNotice({ ok: false, text: result.message })
      }
    } finally {
      setBusy(false)
    }
  }

  return (
    <form onSubmit={onSubmit} className="space-y-4">
      <div className="grid gap-4 sm:grid-cols-2">
        <Field id="changelog-title" label={copy.titleLabel} hint={copy.titleHint} required>
          <Input
            id="changelog-title"
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            maxLength={CHANGELOG_TITLE_MAX}
            required
          />
        </Field>

        <Field id="changelog-version" label={copy.version} hint={copy.versionHint} required>
          <Input
            id="changelog-version"
            value={version}
            onChange={(event) => setVersion(event.target.value)}
            maxLength={24}
            placeholder="1.4.0"
            autoComplete="off"
            spellCheck={false}
            required
          />
        </Field>
      </div>

      <Field id="changelog-published" label={copy.publishedAt} hint={copy.publishedAtHint}>
        <Input
          id="changelog-published"
          type="datetime-local"
          value={publishedAt}
          onChange={(event) => setPublishedAt(event.target.value)}
        />
      </Field>

      <Field id="changelog-body" label={copy.body} hint={copy.bodyHint} required>
        <Textarea
          id="changelog-body"
          value={body}
          onChange={(event) => setBody(event.target.value)}
          maxLength={CHANGELOG_BODY_MAX}
          rows={6}
          required
        />
      </Field>

      <div className="rounded-xs border border-line bg-paper px-4 py-3">
        <p className="text-stamp text-ink-400">{copy.preview}</p>
        {preview.length === 0 ? (
          <p className="mt-2 text-[12px] text-ink-400">{copy.previewEmpty}</p>
        ) : (
          <div className="mt-2 space-y-2">
            <p className="font-display text-lg leading-snug text-ink">{title.trim() || '—'}</p>
            {previewParagraphs(preview).map((paragraph) => (
              <p
                key={paragraph}
                className="whitespace-pre-wrap text-[12px] leading-relaxed text-ink-600"
              >
                {paragraph}
              </p>
            ))}
          </div>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" size="sm" loading={busy} disabled={busy}>
          {copy.submit}
        </Button>
        {notice ? (
          <p
            role="status"
            className={notice.ok ? 'text-[12px] text-success' : 'text-[12px] text-danger'}
          >
            {notice.text}
          </p>
        ) : null}
      </div>
    </form>
  )
}
