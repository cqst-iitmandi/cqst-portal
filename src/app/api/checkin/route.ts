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

type TicketType = 'booking' | 'event' | 'meeting'

/**
 * QR attendance check-in endpoint for hall booking outsider invites,
 * public/viewer event registrations and meeting invitees.
 *
 * GET displays ticket status (and renders the QR image with `?image=png`);
 * POST marks attendance. Meeting attendance may only be recorded during the
 * meeting window by the organiser, the scanner they assigned, or staff.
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
  const wantsImage = url.searchParams.get('image') === 'png'

  if (wantsImage) {
    const QRCode = (await import('qrcode')).default
    const png = await QRCode.toBuffer(url.href.replace(/[?&]image=png/, ''), {
      width: 260,
      margin: 1,
    })
    return new Response(new Uint8Array(png), {
      headers: {
        'content-type': 'image/png',
        'cache-control': 'private, no-store',
      },
    })
  }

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

  if (type === 'meeting') {
    const { data: invitee } = await admin
      .from('meeting_invitees')
      .select('id, meeting_id, user_id, attended_at')
      .eq('qr_token', token)
      .maybeSingle()

    if (!invitee) return new Response('Ticket not found.', { status: 404 })

    const [{ data: meeting }, { data: profile }] = await Promise.all([
      admin
        .from('meetings')
        .select('title, starts_at, ends_at, status')
        .eq('id', invitee.meeting_id)
        .maybeSingle(),
      admin.from('profiles').select('full_name').eq('id', invitee.user_id).maybeSingle(),
    ])

    const payload = {
      ok: true,
      type: 'meeting',
      meetingId: invitee.meeting_id,
      meetingTitle: meeting?.title ?? 'Meeting',
      guestName: profile?.full_name ?? 'Invitee',
      attendedAt: invitee.attended_at,
      checkedInAt: invitee.attended_at,
    }

    if (wantsHtml) {
      return ticketHtmlResponse({
        type: 'meeting',
        token,
        guestName: payload.guestName,
        role: payload.meetingTitle,
        checkedInAt: invitee.attended_at,
      })
    }
    return noStoreJson(payload)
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

  const url = new URL(request.url)
  const type = parseType(url.searchParams.get('type'))
  const token = (url.searchParams.get('token') ?? '').trim().toLowerCase()

  if (!type) {
    return Response.json({ ok: false, error: 'Invalid ticket type.' }, { status: 400 })
  }
  if (!TOKEN.test(token)) {
    return Response.json({ ok: false, error: 'Invalid QR token.' }, { status: 400 })
  }

  if (type !== 'meeting' && !hasAnyRole(session.roles, STAFF_ROLES)) {
    return Response.json(
      { ok: false, error: 'Not authorized to record attendance.' },
      { status: 403 },
    )
  }

  const admin = createAdminClient()
  const nowIso = new Date().toISOString()

  if (type === 'meeting') {
    const { data: invitee } = await admin
      .from('meeting_invitees')
      .select('id, meeting_id, user_id, attended_at')
      .eq('qr_token', token)
      .maybeSingle()
    if (!invitee) {
      return Response.json({ ok: false, error: 'Meeting ticket not found.' }, { status: 404 })
    }

    const { data: meeting } = await admin
      .from('meetings')
      .select('id, title, starts_at, ends_at, status, called_by, scanner_id')
      .eq('id', invitee.meeting_id)
      .maybeSingle()
    if (!meeting) {
      return Response.json({ ok: false, error: 'Meeting not found.' }, { status: 404 })
    }

    const isStaff = hasAnyRole(session.roles, ['office', 'chair', 'super_admin'])
    const authorized =
      meeting.called_by === session.id || meeting.scanner_id === session.id || isStaff
    if (!authorized) {
      return Response.json(
        {
          ok: false,
          error: 'Only the organiser or the assigned scanner can mark meeting attendance.',
        },
        { status: 403 },
      )
    }

    const now = Date.now()
    const start = Date.parse(meeting.starts_at)
    const end = Date.parse(meeting.ends_at)
    if (meeting.status !== 'scheduled' || Number.isNaN(start) || Number.isNaN(end) || now < start || now > end) {
      return Response.json(
        { ok: false, error: 'Attendance can only be marked during the meeting window.' },
        { status: 409 },
      )
    }

    const { data: updated, error } = await admin
      .from('meeting_invitees')
      .update({ attended_at: nowIso, attended_by: session.id })
      .eq('id', invitee.id)
      .is('attended_at', null)
      .select('id, attended_at')
      .maybeSingle()

    if (error) {
      console.error('checkin meeting update failed', error.message)
      return Response.json({ ok: false, error: 'Could not record attendance.' }, { status: 500 })
    }

    const { data: profile } = await admin
      .from('profiles')
      .select('full_name')
      .eq('id', invitee.user_id)
      .maybeSingle()

    if (updated) {
      return Response.json({
        ok: true,
        meetingId: meeting.id,
        guestName: profile?.full_name ?? 'Invitee',
        attendedAt: updated.attended_at,
      })
    }
    return Response.json({
      ok: true,
      alreadyCheckedIn: true,
      meetingId: meeting.id,
      guestName: profile?.full_name ?? 'Invitee',
      attendedAt: invitee.attended_at,
    })
  }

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
  if (value === 'booking' || value === 'event' || value === 'meeting') return value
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
    : `<form method="POST" action="/api/checkin?type=${args.type}&token=${encodeURIComponent(args.token)}"><button type="submit">Mark attendance</button></form>`

  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(appDisplayName())} QR Ticket</title>
  <style>body{font-family:system-ui,sans-serif;background:#FBFAF7;color:#0B2545;padding:32px 16px;max-width:480px;margin:0 auto}.card{background:#fff;border:1px solid #E4E1D9;padding:24px}button{background:#C9A96E;color:#0B2545;border:0;padding:10px 18px;font-weight:600;cursor:pointer}</style></head>
  <body><div class="card"><p style="font-size:11px;letter-spacing:.12em;text-transform:uppercase;color:#A9873F">${escapeHtml(appDisplayName())} · Attendance Ticket</p>
  <h1 style="font-size:20px;margin:8px 0">${guestName}</h1>
  <p>Role: <strong>${role}</strong></p>
  <p>Status: <strong>${status}</strong></p>
  ${action}
  </div></body></html>`
}
