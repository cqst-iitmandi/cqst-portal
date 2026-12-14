import {
  ActionButton,
  DataTable,
  EmailShell,
  PORTAL_URL,
  emailStyles,
} from './components'

export interface EventReminderEmailProps {
  title: string
  kind: string
  startsAt: string
  /** Human offset, e.g. "tomorrow" or "in 2 hours". */
  offsetLabel?: string
  location?: string
  joinUrl?: string
  portalUrl?: string
  /** Active org for the letterhead; neutral "Portal" when omitted. */
  orgCode?: string | null
}

/** Reminder for a talk, seminar, defence, workshop or other calendar event. */
export function EventReminderEmail({
  title,
  kind,
  startsAt,
  offsetLabel,
  location,
  joinUrl,
  portalUrl,
  orgCode,
}: EventReminderEmailProps) {
  const actionUrl = joinUrl ?? portalUrl

  return (
    <EmailShell
      previewText={`${title} — ${startsAt}${offsetLabel ? ` (${offsetLabel})` : ''}.`}
      eyebrow={offsetLabel ? `Reminder — ${offsetLabel}` : 'Reminder'}
      heading={title}
      orgCode={orgCode}
      portalUrl={portalUrl}
    >
      <p style={emailStyles.paragraph}>Hello,</p>
      <p style={emailStyles.paragraph}>
        This is a reminder for an upcoming event. Details are below.
      </p>

      <DataTable
        rows={[
          { label: 'Event', value: title, emphasis: true },
          { label: 'Kind', value: kind },
          { label: 'Starts', value: startsAt, mono: true },
          ...(location ? [{ label: 'Location', value: location }] : []),
        ]}
      />

      {actionUrl ? (
        <ActionButton
          href={actionUrl}
          label={joinUrl ? 'Join the event' : 'View the event'}
        />
      ) : null}

      <p style={emailStyles.small}>
        Reminders are sent at fixed offsets before an event. You can change them in the
        portal.
      </p>
    </EmailShell>
  )
}

export default EventReminderEmail

export const preview: EventReminderEmailProps = {
  title: 'Quantum Sensing with NV Centres',
  kind: 'Seminar',
  startsAt: 'Thu 15 Jan 2027, 11:00 IST',
  offsetLabel: 'tomorrow',
  location: 'Seminar Hall, IIT Mandi',
  portalUrl: `${PORTAL_URL}/calendar/quantum-sensing-nv`,
  orgCode: 'CQST',
}
