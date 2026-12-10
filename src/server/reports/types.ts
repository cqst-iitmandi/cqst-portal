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
  /** Ordinance or form reference printed under the title. */
  ordinance?: string
  status: { label: string; tone: ReportTone }
  /** Short facts printed in the strip under the title. */
  meta: ReportField[]
  sections: ReportSection[]
  signatures: ReportSignature[]
  officeUse: ReportOfficeUse
  certification: string[]
  footer: ReportFooter
}

export const INSTITUTE = {
  name: 'Indian Institute of Technology Mandi',
  centre: 'Centre for Quantum Science and Technologies (CQST)',
  address: 'Kamand, Himachal Pradesh 175075, India',
  email: 'cqst@iitmandi.ac.in',
} as const
