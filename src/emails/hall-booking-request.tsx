import {
  ActionButton,
  DataTable,
  EmailShell,
  NoteBox,
  PORTAL_URL,
  emailStyles,
} from './components'
import { orgBranding } from '@/lib/branding'

export interface HallBookingRequestEmailProps {
  reference: string
  requesterName: string
  roomName: string
  title: string
  purpose?: string
  startsAt: string
  endsAt: string
  /** Signed confirmation URL — a GET renders a confirmation page, POST mutates. */
  actionUrl: string
  portalUrl: string
  /** Active org for the letterhead and copy; neutral "Portal" when omitted. */
  orgCode?: string | null
}

/**
 * Hall booking → office/chair. The room is held only after the decision is
 * recorded, so the mail never says the slot is confirmed.
 */
export function HallBookingRequestEmail({
  reference,
  requesterName,
  roomName,
  title,
  purpose,
  startsAt,
  endsAt,
  actionUrl,
  portalUrl,
  orgCode,
}: HallBookingRequestEmailProps) {
  const org = orgBranding(orgCode)
  const spaceLabel = org.code ? `a ${org.shortName} space` : 'a room'
  return (
    <EmailShell
      previewText={`${requesterName} requested ${roomName} for ${title}.`}
      eyebrow="Hall booking · Action required"
      heading="A hall booking is waiting for a decision"
      reference={reference}
      orgCode={orgCode}
      portalUrl={portalUrl}
    >
      <p style={emailStyles.paragraph}>Dear Chairperson,</p>
      <p style={emailStyles.paragraph}>
        <strong style={emailStyles.strong}>{requesterName}</strong> has requested{' '}
        {spaceLabel}. The slot is not held until this request is decided, and the calendar
        does not show it as confirmed.
      </p>

      <DataTable
        rows={[
          { label: 'By whom', value: requesterName },
          { label: 'Space', value: roomName, emphasis: true },
          { label: 'Booking title', value: title },
          { label: 'From', value: startsAt, mono: true },
          { label: 'To', value: endsAt, mono: true },
        ]}
      />

      {purpose ? <NoteBox label="Why — reason for booking" text={purpose} /> : null}

      <ActionButton href={actionUrl} label="Confirm or decline" />

      <p style={emailStyles.paragraph}>
        Confirming here reserves the room for the exact interval shown. Declining releases
        it immediately and notifies the requester with your note.
      </p>
      <p style={emailStyles.small}>
        Portal:{' '}
        <a href={portalUrl} style={emailStyles.link}>
          {portalUrl}
        </a>
      </p>
    </EmailShell>
  )
}

export default HallBookingRequestEmail

export const preview: HallBookingRequestEmailProps = {
  reference: 'CQST/HB/2027/0014',
  requesterName: 'Ananya Sharma',
  roomName: 'CQST Seminar Hall',
  title: 'Quantum sensing workshop — day 1',
  purpose:
    'A two-day workshop with an external speaker. Projector and whiteboard needed.',
  startsAt: 'Thu 21 Jan 2027, 09:00 IST',
  endsAt: 'Thu 21 Jan 2027, 17:00 IST',
  actionUrl: `${PORTAL_URL}/api/action?t=preview-token`,
  portalUrl: `${PORTAL_URL}/bookings/CQST-HB-2027-0014`,
  orgCode: 'CQST',
}
