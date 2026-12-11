/**
 * Supabase's admin `generateLink` builds the action URL against the auth
 * service's `API_EXTERNAL_URL`, which on this on-prem stack is the loopback
 * address (`127.0.0.1:54321`). A person opening the email on another machine
 * would hit their own computer. Rewrite only the origin to the public Supabase
 * URL; the token and redirect stay untouched.
 */
import { env } from '@/lib/env'

export function normalizeActionLink(actionLink: string): string {
  try {
    const raw = env.supabaseUrl ?? process.env.NEXT_PUBLIC_SUPABASE_URL
    if (!raw) return actionLink
    const link = new URL(actionLink)
    const publicUrl = new URL(raw)
    if (link.hostname === '127.0.0.1' || link.hostname === 'localhost') {
      link.protocol = publicUrl.protocol
      link.hostname = publicUrl.hostname
      link.port = publicUrl.port
    }
    return link.toString()
  } catch {
    return actionLink
  }
}
