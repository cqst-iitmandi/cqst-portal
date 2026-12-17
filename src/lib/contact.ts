/**
 * Emergency-contact helpers.
 *
 * Older onboarding code stored the three form fields as a JSON object inside
 * `emergency_contact_enc`; the profile form expects a single readable line.
 * These helpers turn either form into that line and build it from the
 * onboarding columns.
 */
export function formatEmergencyContact(raw: string | null | undefined): string | null {
  if (!raw) return null
  const value = raw.trim()
  if (!value) return null
  if (!value.startsWith('{')) return value

  try {
    const parsed = JSON.parse(value) as Record<string, unknown>
    const name = typeof parsed.name === 'string' ? parsed.name.trim() : ''
    const relation = typeof parsed.relation === 'string' ? parsed.relation.trim() : ''
    const phone = typeof parsed.phone === 'string' ? parsed.phone.trim() : ''
    return emergencyContactText(name, relation, phone) ?? value
  } catch {
    return value
  }
}

export function emergencyContactText(
  name: string | null | undefined,
  relation: string | null | undefined,
  phone: string | null | undefined,
): string | null {
  const n = (name ?? '').trim()
  const r = (relation ?? '').trim()
  const p = (phone ?? '').trim()
  if (!n && !r && !p) return null
  const person = n ? (r ? `${n} (${r})` : n) : r
  if (person && p) return `${person} — ${p}`
  return person || p || null
}
