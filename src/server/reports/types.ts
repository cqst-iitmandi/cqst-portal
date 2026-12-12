import { INSTITUTE_BRAND, orgDisplayName } from '@/lib/branding'

/**
 * Institute report documents.
 *
 * One neutral model feeds both renderers: the printable React sheet used by a
 * portal page, and the `pdf-lib` renderer used by a download route. Keeping the
 * shape free of database types means a claim and a leave record can share the
 * same official layout without importing the leave module.
 */

export type ReportTone = 'approved' | 'rejected' | 'pending' | 'neutral'

export interface ReportField {
  label: string
  value: string
}

export interface ReportColumn {
  label: string
  align?: 'left' | 'right' | 'center'
}

export interface ReportTable {
  columns: ReportColumn[]
  rows: string[][]
  /** Optional emphasised final row, e.g. totals. */
  totalRow?: string[]
  emptyText?: string
}

export interface ReportParagraph {
  label?: string
  text: string
}

export interface ReportSection {
  title: string
  fields?: ReportField[]
  paragraphs?: ReportParagraph[]
  table?: ReportTable
}

export interface ReportSignature {
  title: string
  name: string
  detail?: string
  /** Short signature hash, shown as evidence. */
  signature?: string
}

export interface ReportOfficeUse {
  title: string
  table: ReportTable
  signatures: ReportSignature[]
  note?: string
}

/**
 * A sanction that exists outside the platform.
 *
 * The ordinance routes some leave types to the Dean (Academics). The platform
 * records the chair's endorsement and prints this block so the office can carry
 * the record to the external authority; it creates no account, queue or action.
 * The signature and date lines are deliberately blank.
 */
export interface ReportExternalSanction {
  /** Authority that signs, e.g. "Dean (Academics)". */
  title: string
  /** One sentence on what the platform did and did not record. */
  note: string
}

export interface ReportFooter {
  /** Full chain-head hash, wrapped by the renderer. */
  hash?: string
  /** Public verification URL. */
  verifyUrl?: string
  note?: string
}

export interface ReportDocument {
  reference: string
  formTitle: string
  subtitle: string
  /**
   * Operational org printed in the letterhead, e.g. "Centre for Quantum Science
   * and Technologies (CQST)". CQST when omitted, so a caller that has no org
   * context still prints a complete form.
   */
  orgName?: string
  /** Ordinance or form reference printed under the title. */
  ordinance?: string
  status: { label: string; tone: ReportTone }
  /** Short facts printed in the strip under the title. */
  meta: ReportField[]
  sections: ReportSection[]
  signatures: ReportSignature[]
  officeUse: ReportOfficeUse
  /**
   * External sanction block, printed only when the decision is reserved above
   * the chair (e.g. Dean (Academics)). Absent for chair-sanctioned records.
   */
  externalSanction?: ReportExternalSanction
  certification: string[]
  footer: ReportFooter
}

/** The org line printed when a document carries no explicit `orgName`. */
export const DEFAULT_ORG_NAME = orgDisplayName()

export function reportOrgName(doc: Pick<ReportDocument, 'orgName'>): string {
  return doc.orgName?.trim() || DEFAULT_ORG_NAME
}

export const INSTITUTE = {
  name: INSTITUTE_BRAND.name,
  address: 'Kamand, Himachal Pradesh 175075, India',
} as const
