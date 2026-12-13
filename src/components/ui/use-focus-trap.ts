'use client'

import { useEffect, type RefObject } from 'react'

/**
 * Everything a browser will let a keyboard user reach inside a container.
 * Elements hidden with `display: none`/`visibility: hidden` report no client
 * rects, so they are filtered out below.
 */
const FOCUSABLE = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  'summary',
  '[tabindex]:not([tabindex="-1"])',
].join(',')

function focusableWithin(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
    (element) =>
      element.getClientRects().length > 0 &&
      !element.hasAttribute('aria-hidden') &&
      element.getAttribute('aria-hidden') !== 'true',
  )
}

/**
 * Keeps Tab/Shift+Tab inside an open dialog and restores focus to whatever
 * opened it. The previous implementation only moved focus on mount, so Tab
 * walked into the page behind an `aria-modal="true"` surface (audit 08 §14).
 *
 * Pass `active = false` while a dialog is closing with a pending action, if it
 * must stay mounted but not steal focus.
 */
export function useFocusTrap(
  containerRef: RefObject<HTMLElement | null>,
  active = true,
): void {
  useEffect(() => {
    if (!active) return
    const container = containerRef.current
    if (!container) return
    const node: HTMLElement = container

    const previouslyFocused =
      document.activeElement instanceof HTMLElement ? document.activeElement : null

    // `autoFocus` on a child has already run by the time effects fire; do not
    // yank it away. Otherwise move to the first control so Escape/Enter work.
    if (!node.contains(document.activeElement)) {
      const initial =
        node.querySelector<HTMLElement>('[autofocus]') ?? focusableWithin(node)[0]
      initial?.focus()
    }

    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== 'Tab') return

      const focusable = focusableWithin(node)
      if (focusable.length === 0) {
        event.preventDefault()
        return
      }

      const first = focusable[0]!
      const last = focusable[focusable.length - 1]!
      const current = document.activeElement

      if (!node.contains(current)) {
        event.preventDefault()
        ;(event.shiftKey ? last : first).focus()
        return
      }

      if (event.shiftKey && current === first) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && current === last) {
        event.preventDefault()
        first.focus()
      }
    }

    document.addEventListener('keydown', onKeyDown, true)

    return () => {
      document.removeEventListener('keydown', onKeyDown, true)
      // The trigger is usually still mounted; restoring focus returns the user
      // to the row/button they acted on instead of the top of the document.
      if (previouslyFocused?.isConnected) previouslyFocused.focus()
    }
  }, [active, containerRef])
}
