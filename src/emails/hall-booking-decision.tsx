import {
  ActionButton,
  DataTable,
  EmailShell,
  NoteBox,
  PORTAL_URL,
  StatusLine,
  emailStyles,
} from './components'

export type HallBookingDecision = 'confirmed' | 'rejected' | 'cancelled'

export interface HallBookingDecisionEmailProps {
  reference: string
  requesterName: string
  roomName: string
  title: string
  startsAt: string
  endsAt: string
  decision: HallBookingDecision
  decidedBy: string
  decidedAt?: string
  decisionNote?: string
  /** Booking page on the portal. */
  recordUrl: string
  portalUrl: string
  /** Active org for the letterhead; neutral "Portal" when omitted. */
  orgCode?: string | null
}

const COPY: Record<
  HallBookingDecision,
  {
    eyebrow: string
    heading: string
    status: string
    tone: 'success' | 'danger' | 'warning'
    body: string
  }
> = {
  confirmed: {
    eyebrow: 'Booking confirmed',
    heading: 'Your hall booking is confirmed',
    status: 'Confirmed',
    tone: 'success',
    body: 'The room is reserved for the interval below. Please leave it as you found it and inform the office if your plans change.',
  },
  rejected: {
    eyebrow: 'Booking decision',
    heading: 'Your hall booking was declined',
    status: 'Declined',
    tone: 'danger',
    body: 'The request could not be accommodated. The reason recorded by the approver appears below.',
  },
  cancelled: {
    eyebrow: 'Booking cancelled',
    heading: 'Your hall booking was cancelled',
    status: 'Cancelled',
    tone: 'warning',
    body: 'The reservation has been released. If this was not expected, contact the office that manages bookings.',
  },
}

/** Decision for a hall booking request, sent to the requester. */
export function HallBookingDecisionEmail({
  reference,
  requesterName,
  roomName,
  title,
  startsAt,
  endsAt,
  decision,
  decidedBy,
  decidedAt,
  decisionNote,
  recordUrl,
  portalUrl,
  orgCode,
}: HallBookingDecisionEmailProps) {
  const copy = COPY[decision]

  return (
    <EmailShell
      previewText={`${copy.status}: ${roomName} for ${title}.`}
      eyebrow={copy.eyebrow}
      heading={copy.heading}
      reference={reference}
      orgCode={orgCode}
      portalUrl={portalUrl}
    >
      <p style={emailStyles.paragraph}>Dear {requesterName},</p>

      <StatusLine label="Booking" value={copy.status} tone={copy.tone} />

      <p style={emailStyles.paragraph}>{copy.body}</p>

      <DataTable
        rows={[
          { label: 'Space', value: roomName, emphasis: true },
          { label: 'Purpose', value: title },
          { label: 'From', value: startsAt, mono: true },
          { label: 'To', value: endsAt, mono: true },
          { label: 'Decided by', value: decidedBy },
          ...(decidedAt ? [{ label: 'Decided at', value: decidedAt, mono: true }] : []),
        ]}
      />

      {decisionNote ? (
        <NoteBox label="Note from the approver" text={decisionNote} />
      ) : null}

      <ActionButton href={recordUrl} label="View the booking" />

      <p style={emailStyles.small}>
        Portal:{' '}
        <a href={portalUrl} style={emailStyles.link}>
          {portalUrl}
        </a>
      </p>
    </EmailShell>
  )
}

export default HallBookingDecisionEmail

export const preview: HallBookingDecisionEmailProps = {
  reference: 'CQST/HB/2027/0014',
  requesterName: 'Ananya Sharma',
  roomName: 'CQST Seminar Hall',
  title: 'Quantum sensing workshop — day 1',
  startsAt: 'Thu 21 Jan 2027, 09:00 IST',
  endsAt: 'Thu 21 Jan 2027, 17:00 IST',
  decision: 'confirmed',
  decidedBy: 'Prof. Meera Iyer, Chairperson',
  decidedAt: '09 Dec 2026, 11:20 IST',
  decisionNote: 'Approved. The projector is booked with the room.',
  recordUrl: `${PORTAL_URL}/bookings/CQST-HB-2027-0014`,
  portalUrl: `${PORTAL_URL}/bookings/CQST-HB-2027-0014`,
  orgCode: 'CQST',
}
