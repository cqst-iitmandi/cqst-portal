import { appDisplayName } from '@/lib/branding'
import { createAdminClient } from '@/lib/supabase/server'
import { escapeHtml } from '@/lib/escape-html'
import { getSession } from '@/server/auth/session'
import { hasAnyRole } from '@/lib/rbac'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const TOKEN = /^[0-9a-f]{32}$/i

const STAFF_ROLES = [
  'office',
  'chair',
  'prof',
  'resources_manager',
  'super_admin',
] as const

type TicketType = 'booking' | 'event'

/**
 * QR attendance check-in endpoint for hall booking outsider invites and
 * public/viewer event registrations.
 *
 * GET displays ticket status; POST (by staff/organizer) marks attendance.
 */
export async function GET(request: Request): Promise<Response> {
  const url = new URL(request.url)
  const type = parseType(url.searchParams.get('type'))
  const token = (url.searchParams.get('token') ?? '').trim().toLowerCase()

  if (!type) {
    return new Response('Invalid ticket type.', { status: 400 })
  }
  if (!TOKEN.test(token)) {
    return new Response('Invalid QR ticket.', { status: 400 })
  }

  const admin = createAdminClient()
  const wantsHtml = (request.headers.get('accept') ?? '').includes('text/html')

  if (type === 'booking') {
    const { data: invite } = await admin
      .from('booking_invites')
      .select('id, guest_name, invite_role, checked_in_at')
      .eq('qr_token', token)
      .maybeSingle()

    if (!invite) return new Response('Ticket not found.', { status: 404 })

    if (wantsHtml) {
      return ticketHtmlResponse({
        type: 'booking',
        token,
        guestName: invite.guest_name,
        role: invite.invite_role,
        checkedInAt: invite.checked_in_at,
      })
    }

    return noStoreJson({
      ok: true,
      type: 'booking',
      guestName: invite.guest_name,
      role: invite.invite_role,
      checkedInAt: invite.checked_in_at,
    })
  }

  const { data: reg } = await admin
    .from('event_registrations')
    .select('id, guest_name, invite_role, checked_in_at')
    .eq('qr_token', token)
    .maybeSingle()

  if (!reg) return new Response('Ticket not found.', { status: 404 })

  if (wantsHtml) {
    return ticketHtmlResponse({
      type: 'event',
      token,
      guestName: reg.guest_name ?? 'Guest',
      role: reg.invite_role,
      checkedInAt: reg.checked_in_at,
    })
  }

  return noStoreJson({
    ok: true,
    type: 'event',
    guestName: reg.guest_name,
    role: reg.invite_role,
    checkedInAt: reg.checked_in_at,
  })
}

export async function POST(request: Request): Promise<Response> {
  const session = await getSession()
  if (!session || session.status !== 'active') {
    return Response.json({ ok: false, error: 'Sign in to check in attendees.' }, { status: 401 })
  }
  if (!hasAnyRole(session.roles, STAFF_ROLES)) {
    return Response.json(
      { ok: false, error: 'Not authorized to record attendance.' },
      { status: 403 },
    )
  }

  const url = new URL(request.url)
  const type = parseType(url.searchParams.get('type'))
  const token = (url.searchParams.get('token') ?? '').trim().toLowerCase()

  if (!type) {
    return Response.json({ ok: false, error: 'Invalid ticket type.' }, { status: 400 })
  }
  if (!TOKEN.test(token)) {
    return Response.json({ ok: false, error: 'Invalid QR token.' }, { status: 400 })
  }

  const admin = createAdminClient()
  const nowIso = new Date().toISOString()

  if (type === 'booking') {
    const { data, error } = await admin
      .from('booking_invites')
      .update({ checked_in_at: nowIso, checked_in_by: session.id })
      .eq('qr_token', token)
      .is('checked_in_at', null)
      .select('id, guest_name, checked_in_at')
      .maybeSingle()

    if (error) {
      console.error('checkin booking update failed', error.message)
      return Response.json({ ok: false, error: 'Could not record attendance.' }, { status: 500 })
    }
    if (data) return Response.json({ ok: true, ...data })

    // No row updated: either the ticket does not exist, or it was already
    // checked in. Re-read so a repeat scan is idempotent rather than a 404.
    const { data: existing } = await admin
      .from('booking_invites')
      .select('id, guest_name, checked_in_at')
      .eq('qr_token', token)
      .maybeSingle()

    if (!existing) {
      return Response.json({ ok: false, error: 'Booking ticket not found.' }, { status: 404 })
    }
    return Response.json({ ok: true, alreadyCheckedIn: true, ...existing })
  }

  const { data, error } = await admin
    .from('event_registrations')
    .update({ checked_in_at: nowIso, checked_in_by: session.id })
    .eq('qr_token', token)
    .is('checked_in_at', null)
    .select('id, guest_name, checked_in_at')
    .maybeSingle()

  if (error) {
    console.error('checkin event update failed', error.message)
    return Response.json({ ok: false, error: 'Could not record attendance.' }, { status: 500 })
  }
  if (data) return Response.json({ ok: true, ...data })

  const { data: existing } = await admin
    .from('event_registrations')
    .select('id, guest_name, checked_in_at')
    .eq('qr_token', token)
    .maybeSingle()

  if (!existing) {
    return Response.json({ ok: false, error: 'Event ticket not found.' }, { status: 404 })
  }
  return Response.json({ ok: true, alreadyCheckedIn: true, ...existing })
}

/** Only the two documented types are accepted; anything else is a 400. */
function parseType(value: string | null): TicketType | null {
  if (value === null || value === '') return 'event'
  if (value === 'booking' || value === 'event') return value
  return null
}

function noStoreJson(body: Record<string, unknown>): Response {
  return Response.json(body, { headers: { 'cache-control': 'no-store' } })
}

function ticketHtmlResponse(args: {
  type: TicketType
  token: string
  guestName: string
  role: string
  checkedInAt: string | null
}): Response {
  return new Response(renderTicketHtml(args), {
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      'x-frame-options': 'DENY',
      'referrer-policy': 'no-referrer',
      // No scripts, no remote assets: a token-scoped page cannot be turned into
      // an exfiltration surface even if a value slipped through.
      'content-security-policy':
        "default-src 'none'; style-src 'unsafe-inline'; img-src data:; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
    },
  })
}

function renderTicketHtml(args: {
  type: TicketType
  token: string
  guestName: string
  role: string
  checkedInAt: string | null
}): string {
  const guestName = escapeHtml(args.guestName)
  const role = escapeHtml(args.role.toUpperCase())
  const status = args.checkedInAt
    ? `Checked in (${escapeHtml(args.checkedInAt)})`
    : 'Not checked in yet'
  const action = args.checkedInAt
    ? ''
    : `<form method="POST" action="/api/checkin?type=${args.type}&token=${encodeURIComponent(args.token)}"><button type="submit">Mark Attendance (Staff)</button></form>`

  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(appDisplayName())} QR Ticket</title>
  <style>body{font-family:system-ui,sans-serif;background:#FBFAF7;color:#0B2545;padding:32px 16px;max-width:480px;margin:0 auto}.card{background:#fff;border:1px solid #E4E1D9;padding:24px}button{background:#C9A96E;color:#0B2545;border:0;padding:10px 18px;font-weight:600;cursor:pointer}</style></head>
  <body><div class="card"><p style="font-size:11px;letter-spacing:.12em;text-transform:uppercase;color:#A9873F">${escapeHtml(appDisplayName())} · Attendance Ticket</p>
  <h1 style="font-size:20px;margin:8px 0">${guestName}</h1>
  <p>Role: <strong>${role}</strong></p>
  <p>Status: <strong>${status}</strong></p>
  ${action}
  </div></body></html>`
}
