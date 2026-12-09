'use client'

import { useEffect, useRef, useState, type FormEvent } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import { Search, X } from 'lucide-react'

import { Input } from '@/components/ui/input'

/**
 * Directory search.
 *
 * The URL is the source of truth: `q` is pushed as the typist pauses, so a
 * result set can be linked or revisited. The input still sits in a GET form, so
 * submitting works even before hydration.
 */
export interface DirectorySearchProps {
  initialQuery: string
}

export function DirectorySearch({ initialQuery }: DirectorySearchProps) {
  const router = useRouter()
  const searchParams = useSearchParams()
  const urlQuery = searchParams.get('q') ?? ''
  const [value, setValue] = useState(initialQuery)
  const inputRef = useRef<HTMLInputElement>(null)

  // Adopt a URL that changed underneath us (back/forward, a shared link), but
  // never overwrite what someone is typing right now.
  useEffect(() => {
    if (document.activeElement !== inputRef.current) setValue(urlQuery)
  }, [urlQuery])

  useEffect(() => {
    const trimmed = value.trim()
    if (trimmed === urlQuery) return

    const timer = window.setTimeout(() => {
      const params = new URLSearchParams(searchParams.toString())
      if (trimmed) params.set('q', trimmed)
      else params.delete('q')
      const query = params.toString()
      router.replace(query ? `/directory?${query}` : '/directory', { scroll: false })
    }, 250)

    return () => window.clearTimeout(timer)
  }, [value, urlQuery, router, searchParams])

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const trimmed = value.trim()
    const params = new URLSearchParams(searchParams.toString())
    if (trimmed) params.set('q', trimmed)
    else params.delete('q')
    const query = params.toString()
    router.replace(query ? `/directory?${query}` : '/directory', { scroll: false })
  }

  return (
    <form role="search" action="/directory" method="get" onSubmit={onSubmit}>
      <label htmlFor="directory-q" className="sr-only">
        Search the directory
      </label>
      <div className="relative">
        <Search
          aria-hidden="true"
          strokeWidth={1.75}
          className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-ink-300"
        />
        <Input
          ref={inputRef}
          id="directory-q"
          name="q"
          type="search"
          value={value}
          onChange={(event) => setValue(event.target.value)}
          placeholder="Name, role, department or email"
          maxLength={80}
          autoComplete="off"
          className="h-10 pr-10 pl-9"
        />
        {value ? (
          <button
            type="button"
            onClick={() => setValue('')}
            aria-label="Clear the search"
            className="absolute top-1/2 right-2 inline-flex size-7 -translate-y-1/2 items-center justify-center rounded-xs text-ink-300 transition-colors duration-150 hover:bg-ink-50 hover:text-ink"
          >
            <X aria-hidden="true" strokeWidth={1.75} className="size-4" />
          </button>
        ) : null}
      </div>
    </form>
  )
}
