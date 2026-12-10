'use client'

import { Printer } from 'lucide-react'

import { Button } from '@/components/ui/button'

/**
 * Browser print trigger for the record page.
 *
 * The button lives in the `no-print` toolbar so it disappears from the sheet
 * itself; Ctrl+P still works for anyone who prefers the keyboard.
 */
export function PrintButton() {
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      onClick={() => window.print()}
      aria-label="Print this leave record"
    >
      <Printer aria-hidden="true" strokeWidth={1.75} className="size-3.5" />
      Print
    </Button>
  )
}
