import { DataTable, EmailShell, PORTAL_URL, StatusLine, emailStyles } from './components'

export interface ReceiptEmailProps {
  recipientName?: string
  /** What the system recorded, e.g. "Returned for changes". */
  recorded: string
  receiptId: string
  at: string
  reference?: string
  portalUrl?: string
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
}: ReceiptEmailProps) {
  return (
    <EmailShell
      previewText={`Recorded as ${recorded} at ${at}. Receipt ${receiptId}.`}
      eyebrow="Recorded"
      heading="Your email has been recorded"
      reference={reference}
      portalUrl={portalUrl}
    >
      <p style={emailStyles.paragraph}>
        {recipientName ? `Dear ${recipientName},` : 'Hello,'}
      </p>
      <p style={emailStyles.paragraph}>
        Your message was received and entered into the CQST record. This receipt is your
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
        Keep this receipt id if you need to ask the CQST office about this message.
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
}
