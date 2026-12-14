import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

import { JOIN_COPY } from '@/components/onboarding/copy'

/**
 * Public `/join` form scope, pinned as invariants:
 *
 * - the tenure end date was removed from the form, its validation and the
 *   submitted payload (the `tenure_end` column stays for older applications);
 * - the institute ID document is optional, while the photograph stays required;
 * - the upload limits did not move: 2 MB photo, 10 MB ID, JPEG/PNG photo and
 *   PDF/JPEG/PNG ID.
 *
 * The behaviour itself lives in the client component and the Server Action, so
 * these assertions read the source the same way the onboarding hardening suite
 * does. The Server Action also runs its own size and magic-byte checks; the
 * `upload-limits` suite covers the Next body budget those depend on.
 */

function repoFile(relative: string): string {
  return readFileSync(
    fileURLToPath(new URL(`../../${relative}`, import.meta.url)),
    'utf8',
  )
}

const FORM = repoFile('src/components/onboarding/onboarding-form.tsx')
const ACTION = repoFile('src/server/actions/onboarding.ts')

describe('public join form — no tenure end date', () => {
  it('does not render or hold a tenure end field', () => {
    expect(FORM).not.toMatch(/tenureEnd/)
    expect(FORM).not.toContain('Position ends on')
  })

  it('does not validate, parse or store a tenure end', () => {
    expect(ACTION).not.toMatch(/tenureEnd/)
    // `tenure_end` still appears in admin/guide reads of older applications;
    // what must not come back is the write from the public submission.
    expect(ACTION).not.toMatch(/tenure_end:\s*faculty/)
  })

  it('still requires the joining date', () => {
    expect(FORM).toMatch(/<Field id="joinedOn"[^>]*required/)
    expect(ACTION).toMatch(/path:\s*\['joinedOn'\]/)
  })
})

describe('public join form — files', () => {
  it('keeps the photograph required at 2 MB', () => {
    expect(FORM).toContain('const PHOTO_MAX_BYTES = 2 * 1024 * 1024')
    expect(FORM).toMatch(/if \(!photo\) \{/)
    expect(ACTION).toContain('const PHOTO_MAX_BYTES = 2 * 1024 * 1024')
    expect(ACTION).toContain("'Attach a passport-style photograph.'")
  })

  it('accepts the ID document as optional and does not block a missing one', () => {
    expect(FORM).not.toContain('Attach your institute ID card or offer letter.')
    expect(ACTION).not.toContain('Attach your institute ID card or offer letter.')
    // An empty file input is a zero-byte entry, not a document.
    expect(ACTION).toMatch(/idFile\.size > 0 \? idFile : null/)
  })

  it('keeps the ID limits and type checks unchanged', () => {
    expect(FORM).toContain('const ID_MAX_BYTES = 10 * 1024 * 1024')
    expect(ACTION).toContain('const ID_MAX_BYTES = 10 * 1024 * 1024')
    expect(ACTION).toContain("'The ID document must be 10 MB or smaller.'")
    expect(ACTION).toContain("'The ID document must be a PDF, JPEG or PNG file.'")
    expect(ACTION).toMatch(/application\/pdf/)
  })

  it('states the requirement in the copy', () => {
    expect(JOIN_COPY.files.photo.startsWith('Required.')).toBe(true)
    expect(JOIN_COPY.files.idCard.startsWith('Optional.')).toBe(true)
    expect(JOIN_COPY.files.idCard).toContain('10 MB')
  })
})
