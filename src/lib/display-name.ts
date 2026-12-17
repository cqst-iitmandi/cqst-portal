/**
 * Pure helpers for how a member is named in the UI.
 *
 * A profile may carry a `display_name`; it is shown in listings and chrome
 * instead of the legal full name. Office staff are the exception: their
 * identity is operational, so the office always shows the full name.
 */
export function resolveDisplayName(
  fullName: string | null | undefined,
  displayName: string | null | undefined,
  options?: { roles?: readonly string[] | null; isOffice?: boolean },
): string {
  const full = (fullName ?? '').trim()
  const display = (displayName ?? '').trim()
  const office = options?.isOffice === true || (options?.roles ?? []).includes('office')
  if (office || !display) return full
  return display
}
