import { orgBranding, orgDisplayName } from '@/lib/branding'
import { renderReportPdf } from './pdf'
import type { ReportDocument, ReportField, ReportSignature } from './types'

/**
 * Expense / contingency claim record.
 *
 * The same institute form as the leave record: header block, particulars,
 * invoice table, justification, totals and signature lines. Bank details are
 * masked here, at the edge, so a printed copy or a downloaded PDF can never
 * carry a full account number. Full details stay in the portal for authorised
 * finance staff.
 */

export type ClaimReportStatus =
  'draft' | 'submitted' | 'under_review' | 'approved' | 'rejected' | 'cancelled'

export interface ClaimReportClaimant {
  name: string
  rollNumber?: string | null
  programme?: string | null
  department?: string | null
  advisorName?: string | null
  fundingSource?: string | null
  joinedOn?: string | null
  email?: string | null
}

export interface ClaimReportAccount {
  accountHolder?: string | null
  bankName?: string | null
  accountNumber?: string | null
  ifsc?: string | null
}

export interface ClaimReportItem {
  description: string
  category: string
  amount: number
  receiptName?: string | null
}

export interface ClaimReportClaim {
  reference: string
  status: ClaimReportStatus
  statusLabel: string
  kind: 'bill' | 'contingency'
  scheme?: string | null
  title: string
  purpose?: string | null
  incurredOn: string
  submittedAt: string
  totalAmount: number
  decidedAt?: string | null
  decidedBy?: string | null
  decisionNote?: string | null
}

export interface ClaimReportProxy {
  raiserName: string
  note?: string | null
}

/** One recorded decision, as printed in the trail and the signature block. */
export interface ClaimRecordApproval {
  stage: number
  role: 'guide' | 'chair' | 'office' | 'approver'
  decision: 'approve' | 'return' | 'reject'
  actorName: string
  actorTitle?: string | null
  decidedAt: string
  comments?: string | null
}

export interface ClaimRecordInput {
  claim: ClaimReportClaim
  claimant: ClaimReportClaimant
  account?: ClaimReportAccount | null
  items: ClaimReportItem[]
  /** Every decision recorded against the claim, oldest first (0055). */
  approvals?: readonly ClaimRecordApproval[]
  /** Correction round; printed only when it is greater than one. */
  attempt?: number | null
  /** Amount approved by the office, when a decision exists. */
  sanctionedAmount?: number | null
  verifyUrl: string
  /** Active org code for the letterhead and signatory lines; CQST when omitted. */
  orgCode?: string | null
  /** Printed org line override; derived from `orgCode` when not supplied. */
  orgName?: string | null
  chainHead?: string | null
  proxy?: ClaimReportProxy | null
}

const DASH = '—'
const MASK = '\u2022'

function present(input: string | null | undefined): string {
  const trimmed = input?.trim()
  return trimmed && trimmed.length > 0 ? trimmed : DASH
}

/** `5010023456789012` → `•••• •••• 9012`; never returns the leading digits. */
export function maskAccountNumber(raw: string | null | undefined): string {
  const compact = (raw ?? '').replace(/\s+/g, '')
  if (compact.length === 0) return DASH
  if (compact.length <= 4) return MASK.repeat(4)
  const hidden = Math.min(compact.length - 4, 12)
  return `${MASK.repeat(hidden)} ${compact.slice(-4)}`
}

/** IFSC: keep the bank prefix, hide the branch code. */
export function maskIfsc(raw: string | null | undefined): string {
  const compact = (raw ?? '').replace(/\s+/g, '').toUpperCase()
  if (compact.length === 0) return DASH
  if (compact.length <= 4) return `${compact}${MASK.repeat(3)}`
  return `${compact.slice(0, 4)}${MASK.repeat(Math.max(3, compact.length - 4))}`
}

export function formatAmount(amount: number): string {
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(amount)
}

const ONES = [
  '',
  'One',
  'Two',
  'Three',
  'Four',
  'Five',
  'Six',
  'Seven',
  'Eight',
  'Nine',
  'Ten',
  'Eleven',
  'Twelve',
  'Thirteen',
  'Fourteen',
  'Fifteen',
  'Sixteen',
  'Seventeen',
  'Eighteen',
  'Nineteen',
]

const TENS = [
  '',
  '',
  'Twenty',
  'Thirty',
  'Forty',
  'Fifty',
  'Sixty',
  'Seventy',
  'Eighty',
  'Ninety',
]

function underHundred(value: number): string {
  if (value < 20) return ONES[value] ?? ''
  const tens = Math.floor(value / 10)
  const ones = value % 10
  const tail = ONES[ones] ?? ''
  return tail.length > 0 ? `${TENS[tens]} ${tail}` : (TENS[tens] ?? '')
}

function underThousand(value: number): string {
  const hundreds = Math.floor(value / 100)
  const rest = value % 100
  const parts: string[] = []
  if (hundreds > 0) parts.push(`${ONES[hundreds]} Hundred`)
  if (rest > 0) parts.push(underHundred(rest))
  return parts.join(' ')
}

/** Indian numbering: crore, lakh, thousand, hundred. */
export function amountInWords(amount: number): string {
  if (!Number.isFinite(amount) || amount < 0) return ''
  const rupees = Math.floor(amount)
  let paise = Math.round((amount - rupees) * 100)
  let whole = rupees
  // Rounding can carry 99.995 → 100 paise; do not print "and  Paise" (audit L3).
  if (paise >= 100) {
    whole += 1
    paise = 0
  }

  if (whole === 0 && paise === 0) return 'Zero Rupees Only'

  const parts: string[] = []
  let remaining = whole

  const crore = Math.floor(remaining / 10_000_000)
  remaining %= 10_000_000
  const lakh = Math.floor(remaining / 100_000)
  remaining %= 100_000
  const thousand = Math.floor(remaining / 1_000)
  remaining %= 1_000

  if (crore > 0) parts.push(`${underThousand(crore)} Crore`)
  if (lakh > 0) parts.push(`${underThousand(lakh)} Lakh`)
  if (thousand > 0) parts.push(`${underThousand(thousand)} Thousand`)
  if (remaining > 0) parts.push(underThousand(remaining))

  const rupeeWords = parts.join(' ').replace(/\s+/g, ' ').trim()
  const paiseWords = paise > 0 ? ` and ${underHundred(paise)} Paise` : ''

  return `${rupeeWords.length > 0 ? rupeeWords : 'Zero'} Rupees${paiseWords} Only`
}

function tone(status: ClaimReportStatus): ReportDocument['status']['tone'] {
  if (status === 'approved') return 'approved'
  if (status === 'rejected' || status === 'cancelled') return 'rejected'
  if (status === 'draft') return 'neutral'
  return 'pending'
}

const APPROVAL_DECISION_LABEL: Record<ClaimRecordApproval['decision'], string> = {
  approve: 'Approved',
  return: 'Returned',
  reject: 'Rejected',
}

/** The printed name of an acting role; the office is never "the Chairperson". */
export function approvalRoleLabel(role: ClaimRecordApproval['role']): string {
  if (role === 'guide') return 'Guide'
  if (role === 'office') return 'Office'
  if (role === 'chair') return 'Chairperson'
  return 'Approver'
}

/** The acting role of a stage, for the printed trail and signature block. */
export function claimApprovalRole(
  route: 'office' | 'guide' | 'guide_chair',
  stage: number,
): ClaimRecordApproval['role'] {
  if (route === 'office') return 'office'
  if (route === 'guide') return 'guide'
  return stage >= 2 ? 'chair' : 'guide'
}

function signatureTitle(role: ClaimRecordApproval['role'], orgShortName: string): string {
  if (role === 'guide') return 'Guide / Supervisor'
  if (role === 'office') return 'Dealing Assistant / Office'
  if (role === 'chair') return `Chairperson, ${orgShortName}`
  return 'Approved by'
}

/**
 * The signature block is the evidence, so it names only people who actually
 * recorded an approve at their stage. The 0043–0054 builder printed the decider
 * on the `Chairperson` line whatever their role, left the guide blank, and
 * pre-signed "Bills verified with receipts" for the office even when no office
 * member had acted (audit H6).
 */
export function buildClaimSignatures(input: {
  claimantName: string
  approvals?: readonly ClaimRecordApproval[]
  decidedBy?: string | null
  decidedAt?: string | null
  orgShortName: string
  chainHead?: string | null
}): ReportSignature[] {
  const latest = new Map<ClaimRecordApproval['role'], ClaimRecordApproval>()
  for (const approval of input.approvals ?? []) {
    if (approval.decision === 'approve') latest.set(approval.role, approval)
  }

  const signatures: ReportSignature[] = [
    { title: 'Claimant', name: input.claimantName, detail: 'Signature & date' },
  ]

  for (const role of ['guide', 'office', 'chair', 'approver'] as const) {
    const approval = latest.get(role)
    if (!approval) continue
    signatures.push({
      title: signatureTitle(role, input.orgShortName),
      name: approval.actorName,
      detail: `${APPROVAL_DECISION_LABEL.approve} · ${approval.decidedAt}`,
    })
  }

  // A legacy row may name a decider without a trail row; print that one person
  // plainly rather than guessing a role.
  if (signatures.length === 1 && input.decidedBy) {
    signatures.push({
      title: 'Approved by',
      name: input.decidedBy,
      detail: input.decidedAt ?? 'Approved',
    })
  }

  if (input.chainHead && signatures.length > 1) {
    const last = signatures[signatures.length - 1]
    if (last) {
      signatures[signatures.length - 1] = {
        ...last,
        signature: input.chainHead.slice(0, 12),
      }
    }
  }

  return signatures
}

export function buildClaimRecordDocument(input: ClaimRecordInput): ReportDocument {
  const { claim, claimant, account, items } = input
  const org = orgBranding(input.orgCode)
  const orgName = input.orgName?.trim() || orgDisplayName(org.code)
  const sanctioned =
    typeof input.sanctionedAmount === 'number' ? input.sanctionedAmount : null

  const claimantFields: ReportField[] = [
    { label: 'Name of claimant', value: claimant.name },
    { label: 'Roll / Employee number', value: present(claimant.rollNumber) },
    { label: 'Programme / Role', value: present(claimant.programme) },
    { label: 'School / Department', value: present(claimant.department) },
    { label: 'Guide / Supervisor', value: present(claimant.advisorName) },
    { label: 'Funding source', value: present(claimant.fundingSource) },
    { label: 'Date of joining', value: present(claimant.joinedOn) },
    { label: 'Institute email', value: present(claimant.email) },
  ]

  const accountFields: ReportField[] = account
    ? [
        {
          label: 'Account holder',
          value: present(account.accountHolder ?? claimant.name),
        },
        { label: 'Bank', value: present(account.bankName) },
        { label: 'Account number', value: maskAccountNumber(account.accountNumber) },
        { label: 'IFSC', value: maskIfsc(account.ifsc) },
      ]
    : [{ label: 'Remittance account', value: 'Not provided on this claim' }]

  const invoiceRows = items.map((item, index) => [
    String(index + 1),
    item.description,
    item.category.replace(/_/g, ' '),
    present(item.receiptName),
    formatAmount(item.amount),
  ])

  const claimedTotal = items.reduce((total, item) => total + item.amount, 0)
  const total = claim.totalAmount > 0 ? claim.totalAmount : claimedTotal
  const effectiveSanctioned = sanctioned ?? (claim.status === 'approved' ? total : null)

  const approvals = [...(input.approvals ?? [])]
  const finalApproval = [...approvals]
    .reverse()
    .find((approval) => approval.decision === 'approve')
  const decidedBy = finalApproval?.actorName ?? claim.decidedBy?.trim() ?? null
  const decidedByLine =
    decidedBy === null
      ? DASH
      : finalApproval !== undefined
        ? `${decidedBy} (${approvalRoleLabel(finalApproval.role)})`
        : decidedBy

  const signatures = buildClaimSignatures({
    claimantName: claimant.name,
    approvals,
    decidedBy: claim.decidedBy ?? null,
    decidedAt: claim.decidedAt ?? null,
    orgShortName: org.shortName,
    chainHead: input.chainHead ?? null,
  })

  const officeSignatures = signatures.filter(
    (signature) =>
      signature.title.startsWith('Dealing Assistant') ||
      signature.title.startsWith('Chairperson') ||
      signature.title === 'Approved by',
  )

  const trailRows = approvals.map((approval) => [
    String(approval.stage),
    approvalRoleLabel(approval.role),
    APPROVAL_DECISION_LABEL[approval.decision],
    approval.actorName,
    approval.decidedAt,
    present(approval.comments ?? null),
  ])

  const certification: string[] = [
    `Certified that the bills listed above have been verified against the receipts held in the ${org.shortName} Portal and that the expenditure was incurred for the stated purpose.`,
    ...(effectiveSanctioned !== null
      ? [
          `Sanctioned amount: ${formatAmount(effectiveSanctioned)} (${amountInWords(effectiveSanctioned)}).`,
        ]
      : ['No reimbursement has been sanctioned yet.']),
  ]
  if (input.proxy) {
    certification.push(
      `Entered by ${input.proxy.raiserName} on behalf of the claimant.${
        input.proxy.note ? ` Note: "${input.proxy.note}"` : ''
      }`,
    )
  }

  return {
    reference: claim.reference,
    formTitle:
      claim.kind === 'contingency'
        ? 'Contingency / Expense Claim Form'
        : 'Reimbursement Bill Form',
    subtitle: `${orgName} — expense and contingency claim record`,
    orgName,
    ordinance: 'SRIC / Institute financial rules — receipts required for every line',
    status: { label: claim.statusLabel, tone: tone(claim.status) },
    meta: [
      { label: 'Claim', value: claim.kind === 'contingency' ? 'Contingency' : 'Bill' },
      { label: 'Incurred on', value: claim.incurredOn },
      { label: 'Submitted', value: claim.submittedAt },
      ...((input.attempt ?? 1) > 1
        ? [{ label: 'Attempt', value: String(input.attempt) }]
        : []),
      { label: 'Items', value: String(items.length) },
      { label: 'Claimed', value: formatAmount(total) },
      {
        label: 'Sanctioned',
        value:
          effectiveSanctioned === null ? 'Pending' : formatAmount(effectiveSanctioned),
      },
    ],
    sections: [
      { title: 'Claimant Particulars', fields: claimantFields },
      {
        title: 'Remittance Account (masked)',
        fields: accountFields,
        paragraphs: [
          {
            label: 'Privacy',
            text: 'Account details are masked on every printed copy. The full number is visible only to authorised finance staff inside the portal.',
          },
        ],
      },
      {
        title: 'Claim Particulars',
        fields: [
          { label: 'Title', value: claim.title },
          { label: 'Scheme / project', value: present(claim.scheme) },
          { label: 'Date of expenditure', value: claim.incurredOn },
          { label: 'Status', value: claim.statusLabel },
          { label: 'Decision', value: claim.decidedAt ?? 'Pending' },
          { label: 'Decided by', value: decidedByLine },
        ],
      },
      {
        title: 'Justification',
        paragraphs: [
          { label: 'Purpose / justification', text: claim.purpose ?? 'Not recorded.' },
          ...(claim.decisionNote
            ? [{ label: 'Decision note', text: claim.decisionNote }]
            : []),
        ],
      },
      {
        title: 'Bills and Invoices',
        table: {
          columns: [
            { label: 'S. No.' },
            { label: 'Particulars' },
            { label: 'Category' },
            { label: 'Receipt' },
            { label: 'Amount', align: 'right' },
          ],
          rows: invoiceRows,
          totalRow: ['', '', '', 'Total claimed', formatAmount(total)],
          emptyText: 'No bill has been recorded.',
        },
      },
      ...(trailRows.length > 0
        ? [
            {
              title: 'Approval Trail',
              table: {
                columns: [
                  { label: 'Stage' },
                  { label: 'Role' },
                  { label: 'Decision' },
                  { label: 'Decided by' },
                  { label: 'Date' },
                  { label: 'Remarks' },
                ],
                rows: trailRows,
                emptyText: 'No decision has been recorded.',
              },
            },
          ]
        : []),
      {
        title: 'Totals',
        fields: [
          { label: 'Amount claimed', value: formatAmount(total) },
          {
            label: 'Amount sanctioned',
            value:
              effectiveSanctioned === null
                ? 'Pending'
                : formatAmount(effectiveSanctioned),
          },
          {
            label: 'Amount in words',
            value: amountInWords(effectiveSanctioned ?? total),
          },
          {
            label: 'Amount payable',
            value:
              effectiveSanctioned === null
                ? 'Pending sanction'
                : formatAmount(effectiveSanctioned),
          },
        ],
      },
    ],
    signatures,
    officeUse: {
      title: 'For Office Use',
      table: {
        columns: [
          { label: 'Amount claimed' },
          { label: 'Amount sanctioned' },
          { label: 'Remarks' },
        ],
        rows: [
          [
            formatAmount(total),
            effectiveSanctioned === null ? 'Pending' : formatAmount(effectiveSanctioned),
            claim.decisionNote ?? DASH,
          ],
        ],
      },
      signatures:
        officeSignatures.length > 0
          ? officeSignatures
          : [
              {
                title: `${org.shortName} Office`,
                name: 'Pending verification',
                detail: 'No office member has acted on this claim',
              },
            ],
      note: `Reimbursement is released only after the sanction recorded above is signed by the ${org.shortName} authority named on this form and matched against the portal ledger.`,
    },
    certification,
    footer: {
      ...(input.chainHead ? { hash: input.chainHead } : {}),
      verifyUrl: input.verifyUrl,
      note: 'The verification seal is a zero-PII check of the recorded claim.',
    },
  }
}

/** A4 PDF bytes for a claim record. */
export async function renderClaimRecordPdf(
  input: ClaimRecordInput,
  qrPng?: Uint8Array,
): Promise<Uint8Array> {
  return renderReportPdf(buildClaimRecordDocument(input), qrPng)
}

export type { ReportDocument }
