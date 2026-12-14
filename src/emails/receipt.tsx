import { DataTable, EmailShell, PORTAL_URL, StatusLine, emailStyles } from './components'
import { orgBranding } from '@/lib/branding'

export interface ReceiptEmailProps {
  recipientName?: string
  /** What the system recorded, e.g. "Returned for changes". */
  recorded: string
  receiptId: string
  at: string
  reference?: string
  portalUrl?: string
  /** Active org for the letterhead and copy; neutral "Portal" when omitted. */
  orgCode?: string | null
}

/**
 * Acknowledges a captured reply. Receipts are themselves stored messages
 * (PLAN §4.1.4 step 8), so this template is deliberately factual: what was
 * recorded, when, and under which receipt id.
 */
export function ReceiptEmail({
  recipientName,
  recorded,
  receiptId,
  at,
  reference,
  portalUrl,
  orgCode,
}: ReceiptEmailProps) {
  const org = orgBranding(orgCode)
  const recordLabel = org.code ? `the ${org.shortName} record` : 'the portal record'
  const officeLabel = org.code ? `the ${org.shortName} office` : 'your office'
  return (
    <EmailShell
      previewText={`Recorded as ${recorded} at ${at}. Receipt ${receiptId}.`}
      eyebrow="Recorded"
      heading="Your email has been recorded"
      reference={reference}
      orgCode={orgCode}
      portalUrl={portalUrl}
    >
      <p style={emailStyles.paragraph}>
        {recipientName ? `Dear ${recipientName},` : 'Hello,'}
      </p>
      <p style={emailStyles.paragraph}>
        Your message was received and entered into {recordLabel}. This receipt is your
        evidence that it arrived; the message itself, its headers and its hash are
        preserved.
      </p>

      <StatusLine label="Captured as" value={recorded} tone="ink" />

      <DataTable
        rows={[
          { label: 'Recorded as', value: recorded, emphasis: true },
          { label: 'Recorded at', value: at, mono: true },
          { label: 'Receipt', value: receiptId, mono: true },
          ...(reference ? [{ label: 'Reference', value: reference, mono: true }] : []),
        ]}
      />

      <p style={emailStyles.paragraph}>
        A reply can apply a reversible action such as a return for changes. A final
        approval or a rejection is never applied from free text alone — it always needs a
        signed confirmation.
      </p>
      <p style={emailStyles.small}>
        Keep this receipt id if you need to ask {officeLabel} about this message.
      </p>
    </EmailShell>
  )
}

export default ReceiptEmail

export const preview: ReceiptEmailProps = {
  recipientName: 'Prof. R. Venkatesan',
  recorded: 'Returned for changes',
  receiptId: 'EML-2026-000123',
  at: '09 Dec 2026, 14:32 IST',
  reference: 'CQST/LV/2026/0042',
  portalUrl: `${PORTAL_URL}/leave/CQST-LV-2026-0042`,
  orgCode: 'CQST',
}
