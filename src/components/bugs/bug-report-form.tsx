'use client'

import { useState, useTransition, type FormEvent } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'

import {
  BUG_CATEGORY_LABELS,
  BUG_CATEGORY_VALUES,
  BUG_SEVERITY_LABELS,
  BUG_SEVERITY_VALUES,
  bugCopy,
  type BugCategory,
  type BugSeverity,
} from '@/components/bugs/copy'
import { Button } from '@/components/ui/button'
import { Input, Textarea } from '@/components/ui/input'
import { createBugReportAction } from '@/server/actions/bug-reports'

export function BugReportForm({
  defaultPageUrl,
  defaultBrowserInfo,
}: {
  defaultPageUrl: string
  defaultBrowserInfo: string
}) {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [title, setTitle] = useState('')
  const [description, setDescription] = useState('')
  const [category, setCategory] = useState<BugCategory>('bug')
  const [severity, setSeverity] = useState<BugSeverity>('normal')
  // The page and user agent are read from the request headers on the server, so
  // the fields arrive prefilled without a client effect or a hydration flash.
  const [pageUrl, setPageUrl] = useState(defaultPageUrl)
  const [browserInfo, setBrowserInfo] = useState(defaultBrowserInfo)
  const [error, setError] = useState<string | null>(null)
  const [created, setCreated] = useState<{ id: string; ref: string | null } | null>(null)

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setError(null)
    setCreated(null)

    startTransition(async () => {
      const result = await createBugReportAction({
        title,
        description,
        category,
        severity,
        pageUrl,
        browserInfo,
      })

      if (!result.ok) {
        setError(result.message)
        return
      }

      setCreated({ id: result.id, ref: result.ref })
      setTitle('')
      setDescription('')
      setCategory('bug')
      setSeverity('normal')
      router.refresh()
    })
  }

  return (
    <form
      onSubmit={onSubmit}
      className="space-y-4 rounded-sm border border-line bg-surface p-5"
    >
      <h2 className="font-display text-lg text-ink">{bugCopy.list.formTitle}</h2>

      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label htmlFor="bug-category" className="mb-1 block text-[12px] font-medium text-ink">
            {bugCopy.form.category}
          </label>
          <select
            id="bug-category"
            value={category}
            onChange={(event) => setCategory(event.target.value as BugCategory)}
            className="w-full rounded-xs border border-line bg-paper px-3 py-2 text-[13px] text-ink"
          >
            {BUG_CATEGORY_VALUES.map((value) => (
              <option key={value} value={value}>
                {BUG_CATEGORY_LABELS[value]}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label htmlFor="bug-severity" className="mb-1 block text-[12px] font-medium text-ink">
            {bugCopy.form.severity}
          </label>
          <select
            id="bug-severity"
            value={severity}
            onChange={(event) => setSeverity(event.target.value as BugSeverity)}
            className="w-full rounded-xs border border-line bg-paper px-3 py-2 text-[13px] text-ink"
          >
            {BUG_SEVERITY_VALUES.map((value) => (
              <option key={value} value={value}>
                {BUG_SEVERITY_LABELS[value]}
              </option>
            ))}
          </select>
        </div>
      </div>

      <div>
        <label htmlFor="bug-title" className="mb-1 block text-[12px] font-medium text-ink">
          {bugCopy.form.title}
        </label>
        <Input
          id="bug-title"
          required
          minLength={3}
          maxLength={200}
          value={title}
          onChange={(event) => setTitle(event.target.value)}
          placeholder={bugCopy.form.titlePlaceholder}
        />
      </div>

      <div>
        <label htmlFor="bug-description" className="mb-1 block text-[12px] font-medium text-ink">
          {bugCopy.form.description}
        </label>
        <Textarea
          id="bug-description"
          required
          minLength={10}
          maxLength={8000}
          rows={5}
          value={description}
          onChange={(event) => setDescription(event.target.value)}
          placeholder={bugCopy.form.descriptionPlaceholder}
        />
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label htmlFor="bug-page" className="mb-1 block text-[12px] font-medium text-ink">
            {bugCopy.form.pageUrl}
          </label>
          <Input
            id="bug-page"
            maxLength={500}
            value={pageUrl}
            onChange={(event) => setPageUrl(event.target.value)}
            placeholder="/dashboard"
          />
          <p className="mt-1 text-[11px] text-ink-400">{bugCopy.form.pageUrlHint}</p>
        </div>

        <div>
          <label htmlFor="bug-browser" className="mb-1 block text-[12px] font-medium text-ink">
            {bugCopy.form.browserInfo}
          </label>
          <Input
            id="bug-browser"
            maxLength={500}
            value={browserInfo}
            onChange={(event) => setBrowserInfo(event.target.value)}
            placeholder="Chrome 139 on Android"
          />
          <p className="mt-1 text-[11px] text-ink-400">{bugCopy.form.browserInfoHint}</p>
        </div>
      </div>

      {error ? <p className="text-[12px] text-danger">{error}</p> : null}

      {created ? (
        <p className="rounded-xs border border-success bg-success-soft/60 px-3 py-2 text-[12px] text-ink">
          {bugCopy.form.submitted}{' '}
          <Link
            href={`/bugs/${created.id}`}
            className="font-medium underline underline-offset-4 hover:text-gold-700"
          >
            {created.ref ?? bugCopy.form.viewReport}
          </Link>
        </p>
      ) : null}

      <Button type="submit" disabled={pending}>
        {pending ? bugCopy.form.submitting : bugCopy.form.submit}
      </Button>
    </form>
  )
}
