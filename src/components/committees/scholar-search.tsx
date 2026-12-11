'use client'

import { useState, type FormEvent } from 'react'
import { useRouter } from 'next/navigation'
import { Search } from 'lucide-react'

import { committeeCopy } from '@/components/committees/copy'
import { Button } from '@/components/ui/button'
import { Field } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Select } from '@/components/ui/select'

export interface ScholarOption {
  id: string
  name: string
  program: string
}

/**
 * Search and jump-to-scholar control for the committee register.
 *
 * The search is a plain URL parameter so the list stays a Server Component;
 * only the selector needs the router.
 */
export function ScholarSearch({
  scholars,
  initialQuery,
}: {
  scholars: readonly ScholarOption[]
  initialQuery: string
}) {
  const router = useRouter()
  const [query, setQuery] = useState(initialQuery)

  function onSearch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const params = new URLSearchParams()
    const trimmed = query.trim()
    if (trimmed) params.set('q', trimmed)
    const suffix = params.toString()
    router.push(suffix ? `/admin/committees?${suffix}` : '/admin/committees')
  }

  return (
    <div className="flex flex-col gap-4 sm:flex-row sm:items-end">
      <form onSubmit={onSearch} className="flex flex-1 items-end gap-2">
        <Field
          id="committeeSearch"
          label={committeeCopy.list.searchLabel}
          className="flex-1"
        >
          <Input
            id="committeeSearch"
            name="q"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={committeeCopy.list.searchPlaceholder}
            autoComplete="off"
          />
        </Field>
        <Button type="submit" variant="outline">
          <Search aria-hidden="true" strokeWidth={1.75} className="size-3.5" />
          {committeeCopy.list.search}
        </Button>
      </form>

      <Field
        id="committeeScholar"
        label={committeeCopy.list.selectLabel}
        className="sm:w-64"
      >
        <Select
          id="committeeScholar"
          value=""
          onChange={(event) => {
            const id = event.target.value
            if (id) router.push(`/admin/committees/${id}`)
          }}
        >
          <option value="">{committeeCopy.list.selectPlaceholder}</option>
          {scholars.map((scholar) => (
            <option key={scholar.id} value={scholar.id}>
              {scholar.name} · {scholar.program}
            </option>
          ))}
        </Select>
      </Field>
    </div>
  )
}
