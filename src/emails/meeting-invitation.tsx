import {
  ActionButton,
  DataTable,
  EmailShell,
  NoteBox,
  PORTAL_URL,
  emailStyles,
} from './components'

export interface MeetingInvitationEmailProps {
  /** Meeting reference, e.g. `CQST/MTG/2027/0007`. Omit for an ad-hoc call. */
  reference?: string
  title: string
  calledByName: string
  startsAt: string
  endsAt?: string
  location?: string
  agenda?: string
  joinUrl?: string
  /** RSVP / details page. Defaults to the portal root when omitted. */
  actionUrl?: string
  portalUrl?: string
  /** Active org for the letterhead; neutral "Portal" when omitted. */
  orgCode?: string | null
}

/**
 * Meeting invitation. One message for all invitees; the response itself is
 * recorded in the portal, never in the mail thread.
 */
export function MeetingInvitationEmail({
  reference,
  title,
  calledByName,
  startsAt,
  endsAt,
  location,
  agenda,
  joinUrl,
  actionUrl,
  portalUrl = PORTAL_URL,
  orgCode,
}: MeetingInvitationEmailProps) {
  const target = actionUrl ?? joinUrl ?? portalUrl

  return (
    <EmailShell
      previewText={`${calledByName} has called a meeting: ${title} — ${startsAt}.`}
      eyebrow="Meeting invitation"
      heading={title}
      reference={reference}
      orgCode={orgCode}
      portalUrl={portalUrl}
    >
      <p style={emailStyles.paragraph}>Dear colleague,</p>
      <p style={emailStyles.paragraph}>
        <strong style={emailStyles.strong}>{calledByName}</strong> has called a meeting
        and you are invited. Please record your response in the portal so the office has an
        accurate attendance list.
      </p>

      <DataTable
        rows={[
          { label: 'Meeting', value: title, emphasis: true },
          { label: 'Called by', value: calledByName },
          { label: 'Starts', value: startsAt, mono: true },
          ...(endsAt ? [{ label: 'Ends', value: endsAt, mono: true }] : []),
          ...(location ? [{ label: 'Venue', value: location }] : []),
        ]}
      />

      {agenda ? <NoteBox label="Agenda" text={agenda} /> : null}

      <ActionButton
        href={target}
        label={joinUrl && !actionUrl ? 'Join the meeting' : 'View and respond'}
      />

      <p style={emailStyles.small}>
        A response can be changed in the portal until the meeting starts. The office sees
        the latest recorded answer, not this message.
      </p>
    </EmailShell>
  )
}

export default MeetingInvitationEmail

export const preview: MeetingInvitationEmailProps = {
  reference: 'CQST/MTG/2027/0007',
  title: 'Monthly research group review',
  calledByName: 'Prof. Meera Iyer, Chairperson',
  startsAt: 'Tue 19 Jan 2027, 15:00 IST',
  endsAt: 'Tue 19 Jan 2027, 16:00 IST',
  location: 'Conference Room, IIT Mandi',
  agenda:
    '1. Progress reports from each group.\n2. Equipment purchase status.\n3. Conference travel approvals for the spring semester.',
  actionUrl: `${PORTAL_URL}/meetings/CQST-MTG-2027-0007`,
  portalUrl: `${PORTAL_URL}/meetings/CQST-MTG-2027-0007`,
  orgCode: 'CQST',
}
