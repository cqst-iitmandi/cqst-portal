import type { CSSProperties } from 'react'

import { reportFonts, reportPalette, toneColour } from './theme'
import {
  INSTITUTE,
  reportOrgName,
  type ReportDocument,
  type ReportExternalSanction,
  type ReportField,
  type ReportSection,
  type ReportSignature,
  type ReportTable as ReportTableModel,
} from './types'

/**
 * The printable institute form.
 *
 * Deliberately not Tailwind: the same component is rendered by a portal page
 * and serialised into a standalone HTML document (`renderReportHtml`), and both
 * must look identical on paper. Inline styles only; the page wrapper owns the
 * print rules.
 */

export interface ReportSheetProps {
  doc: ReportDocument
  /** PNG/JPEG data URL for the verification QR. */
  qrDataUrl?: string
}

export function ReportSheet({ doc, qrDataUrl }: ReportSheetProps) {
  return (
    <article style={styles.sheet}>
      <header style={styles.header}>
        <table
          role="presentation"
          width="100%"
          cellPadding={0}
          cellSpacing={0}
          style={styles.fullWidth}
        >
          <tbody>
            <tr>
              <td style={{ verticalAlign: 'top', paddingRight: '18px' }}>
                <table role="presentation" cellPadding={0} cellSpacing={0} style={styles.brandCell}>
                  <tbody>
                    <tr>
                      <td style={{ verticalAlign: 'top', paddingRight: '10px' }}>
                        {/* eslint-disable-next-line @next/next/no-img-element -- printed letterhead */}
                        <img
                          src="/brand/iitmandi-logo.png"
                          alt={INSTITUTE.name}
                          style={styles.instituteLogo}
                        />
                      </td>
                      <td style={{ verticalAlign: 'top' }}>
                        <div style={styles.instituteHindi} lang="hi">
                          भारतीय प्रौद्योगिकी संस्थान मण्डी
                        </div>
                        <div style={styles.instituteName}>{INSTITUTE.name}</div>
                        <div style={styles.instituteAddress}>{INSTITUTE.address}</div>
                      </td>
                    </tr>
                  </tbody>
                </table>
              </td>
              <td width={210} style={{ verticalAlign: 'top', textAlign: 'right' }}>
                {/* eslint-disable-next-line @next/next/no-img-element -- printed letterhead */}
                <img
                  src="/brand/cqst-logo.png"
                  alt={reportOrgName(doc)}
                  style={styles.orgLogo}
                />
                <div style={styles.formBox}>
                  <div style={styles.formBoxLabel}>Form</div>
                  <div style={styles.reference}>{doc.reference}</div>
                </div>
                <div
                  style={{
                    ...styles.statusStamp,
                    color: toneColour(doc.status.tone),
                    borderColor: toneColour(doc.status.tone),
                  }}
                >
                  {doc.status.label}
                </div>
              </td>
            </tr>
          </tbody>
        </table>
      </header>

      <div style={styles.ruleThick} />
      <div style={styles.ruleGold} />

      <section style={styles.titleBlock}>
        <h1 style={styles.formTitle}>{doc.formTitle}</h1>
        <p style={styles.formSubtitle}>{doc.subtitle}</p>
        {doc.ordinance ? <p style={styles.ordinance}>{doc.ordinance}</p> : null}
      </section>

      <MetaStrip fields={doc.meta} />

      {doc.sections.map((section, index) => (
        <SectionBlock key={`${section.title}-${index}`} section={section} />
      ))}

      <SignatureGrid signatures={doc.signatures} />

      <section style={{ marginTop: '18px' }}>
        <SectionHeading title={doc.officeUse.title} />
        <ReportTableView table={doc.officeUse.table} />
        <div style={styles.officeSignatures}>
          {doc.officeUse.signatures.map((signature) => (
            <div key={signature.title} style={styles.officeSignature}>
              <p style={styles.signatureTitle}>{signature.title}</p>
              <div style={styles.signatureSpace} />
              <div style={styles.signatureRule} />
              <p style={styles.signatureName}>{signature.name}</p>
              {signature.detail ? (
                <p style={styles.signatureDetail}>{signature.detail}</p>
              ) : null}
              <DigitalSignatureMark code={signature.signature} />
            </div>
          ))}
        </div>
        {doc.officeUse.note ? (
          <p style={styles.officeNote}>{doc.officeUse.note}</p>
        ) : null}
      </section>

      {doc.externalSanction ? (
        <ExternalSanctionBlock sanction={doc.externalSanction} />
      ) : null}

      <footer style={styles.footer}>
        <table
          role="presentation"
          width="100%"
          cellPadding={0}
          cellSpacing={0}
          style={styles.fullWidth}
        >
          <tbody>
            <tr>
              <td style={{ verticalAlign: 'top', paddingRight: '20px' }}>
                <p style={styles.certificationLabel}>Office Certification</p>
                {doc.certification.map((line, index) => (
                  <p key={`${line}-${index}`} style={styles.certificationLine}>
                    {line}
                  </p>
                ))}
                {doc.footer.hash ? (
                  <p style={styles.hashLine}>Chain head: {doc.footer.hash}</p>
                ) : null}
                {doc.footer.verifyUrl ? (
                  <p style={styles.verifyLine}>{doc.footer.verifyUrl}</p>
                ) : null}
                {doc.footer.note ? (
                  <p style={styles.footerNote}>{doc.footer.note}</p>
                ) : null}
              </td>
              <td width={124} style={{ verticalAlign: 'top', textAlign: 'center' }}>
                {qrDataUrl ? (
                  <>
                    {/* eslint-disable-next-line @next/next/no-img-element -- a data URL in a standalone printed document cannot go through next/image */}
                    <img
                      src={qrDataUrl}
                      alt="Scan to verify this record"
                      width={92}
                      height={92}
                      style={styles.qr}
                    />
                    <p style={styles.qrLabel}>Scan to verify</p>
                  </>
                ) : null}
              </td>
            </tr>
          </tbody>
        </table>
      </footer>
    </article>
  )
}

function MetaStrip({ fields }: { fields: ReportField[] }) {
  if (fields.length === 0) return null
  const rows: ReportField[][] = []
  for (let index = 0; index < fields.length; index += 3) {
    rows.push(fields.slice(index, index + 3))
  }

  return (
    <table
      role="presentation"
      width="100%"
      cellPadding={0}
      cellSpacing={0}
      style={styles.metaStrip}
    >
      <tbody>
        {rows.map((row, rowIndex) => (
          <tr key={`meta-${rowIndex}`}>
            {row.map((field) => (
              <td key={field.label} style={styles.metaCell}>
                <div style={styles.metaLabel}>{field.label}</div>
                <div style={styles.metaValue}>{field.value}</div>
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  )
}

function SectionBlock({ section }: { section: ReportSection }) {
  return (
    <section style={{ marginTop: '16px', breakInside: 'avoid' }}>
      <SectionHeading title={section.title} />
      {section.fields && section.fields.length > 0 ? (
        <FieldGrid fields={section.fields} />
      ) : null}
      {section.paragraphs?.map((paragraph, index) => (
        <div key={`${paragraph.label ?? 'text'}-${index}`} style={styles.paragraphBlock}>
          {paragraph.label ? (
            <p style={styles.paragraphLabel}>{paragraph.label}</p>
          ) : null}
          <p style={styles.paragraphText}>{paragraph.text}</p>
        </div>
      ))}
      {section.table ? <ReportTableView table={section.table} /> : null}
    </section>
  )
}

function SectionHeading({ title }: { title: string }) {
  return (
    <div style={styles.sectionHeading}>
      <span style={styles.sectionHeadingText}>{title}</span>
    </div>
  )
}

function FieldGrid({ fields }: { fields: ReportField[] }) {
  const rows: ReportField[][] = []
  for (let index = 0; index < fields.length; index += 2) {
    rows.push(fields.slice(index, index + 2))
  }

  return (
    <table
      role="presentation"
      width="100%"
      cellPadding={0}
      cellSpacing={0}
      style={styles.fieldTable}
    >
      <tbody>
        {rows.map((row, rowIndex) => (
          <tr key={`fields-${rowIndex}`}>
            {row.map((field) => (
              <Pair key={field.label} field={field} />
            ))}
            {row.length === 1 ? <td style={styles.fieldCell} /> : null}
          </tr>
        ))}
      </tbody>
    </table>
  )
}

function Pair({ field }: { field: ReportField }) {
  return (
    <td style={styles.fieldCell}>
      <div style={styles.fieldLabel}>{field.label}</div>
      <div style={styles.fieldValue}>{field.value}</div>
    </td>
  )
}

function ReportTableView({ table }: { table: ReportTableModel }) {
  const columnCount = table.columns.length

  return (
    <table
      role="presentation"
      width="100%"
      cellPadding={0}
      cellSpacing={0}
      style={styles.dataTable}
    >
      <thead>
        <tr>
          {table.columns.map((column) => (
            <th
              key={column.label}
              style={{
                ...styles.dataHeaderCell,
                textAlign: column.align ?? 'left',
              }}
            >
              {column.label}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {table.rows.length === 0 ? (
          <tr>
            <td colSpan={columnCount} style={styles.dataEmptyCell}>
              {table.emptyText ?? 'Nothing recorded.'}
            </td>
          </tr>
        ) : (
          table.rows.map((row, rowIndex) => (
            <tr key={`row-${rowIndex}`}>
              {table.columns.map((column, columnIndex) => (
                <td
                  key={`${column.label}-${columnIndex}`}
                  style={{
                    ...styles.dataCell,
                    textAlign: column.align ?? 'left',
                  }}
                >
                  {row[columnIndex] ?? ''}
                </td>
              ))}
            </tr>
          ))
        )}
        {table.totalRow ? (
          <tr>
            {table.totalRow.map((cell, index) => (
              <td
                key={`total-${index}`}
                style={{
                  ...styles.dataTotalCell,
                  textAlign: table.columns[index]?.align ?? 'left',
                }}
              >
                {cell}
              </td>
            ))}
          </tr>
        ) : null}
      </tbody>
    </table>
  )
}

function SignatureGrid({ signatures }: { signatures: ReportSignature[] }) {
  if (signatures.length === 0) return null
  return (
    <section style={{ marginTop: '20px', breakInside: 'avoid' }}>
      <SectionHeading title="Signatures" />
      <div style={styles.signatureGrid}>
        {signatures.map((signature) => (
          <SignatureBox key={signature.title} signature={signature} />
        ))}
      </div>
    </section>
  )
}

function DigitalSignatureMark({ code }: { code?: string }) {
  if (!code) return null
  return (
    <div style={styles.digitalSignature}>
      <span style={styles.digitalSignatureBadge}>✓ Digitally signed</span>
      <span style={styles.signatureHash}>sig:{code}</span>
    </div>
  )
}

function SignatureBox({ signature }: { signature: ReportSignature }) {
  return (
    <div style={styles.signatureBox}>
      <p style={styles.signatureTitle}>{signature.title}</p>
      <div style={styles.signatureSpace} />
      <div style={styles.signatureRule} />
      <p style={styles.signatureName}>{signature.name}</p>
      {signature.detail ? <p style={styles.signatureDetail}>{signature.detail}</p> : null}
      <DigitalSignatureMark code={signature.signature} />
    </div>
  )
}

/**
 * The external-sanction block. It is printed only when the record's
 * `sanctioning_authority` is above the chair; the platform records the chair's
 * endorsement, not the external signature. The lines stay blank on purpose so
 * the office can attach the approval it receives.
 */
function ExternalSanctionBlock({ sanction }: { sanction: ReportExternalSanction }) {
  return (
    <section style={{ marginTop: '18px', breakInside: 'avoid' }}>
      <SectionHeading title="External Sanction" />
      <div style={styles.externalSanction}>
        <div>
          <p style={styles.externalSanctionTitle}>{sanction.title}</p>
          <p style={styles.externalSanctionNote}>{sanction.note}</p>
        </div>
        <div style={styles.externalSanctionSignature}>
          <div style={styles.signatureSpace} />
          <div style={styles.signatureRule} />
          <p style={styles.signatureName}>Signature</p>
          <p style={styles.signatureDetail}>Date</p>
        </div>
      </div>
    </section>
  )
}

const hairline = `1px solid ${reportPalette.line}`

const styles: Record<string, CSSProperties> = {
  sheet: {
    width: '100%',
    maxWidth: '820px',
    margin: '0 auto',
    padding: '30px 34px 26px',
    backgroundColor: reportPalette.surface,
    color: reportPalette.ink,
    fontFamily: reportFonts.sans,
    fontSize: '12px',
    lineHeight: 1.5,
    boxSizing: 'border-box',
  },
  header: { borderBottom: `2px solid ${reportPalette.navy}`, paddingBottom: '12px' },
  fullWidth: { width: '100%', borderCollapse: 'collapse' },
  brandCell: { borderCollapse: 'collapse' },
  instituteLogo: { display: 'block', height: '58px', width: 'auto', objectFit: 'contain' },
  orgLogo: { display: 'block', height: '46px', width: 'auto', objectFit: 'contain', marginBottom: '6px' },
  instituteHindi: {
    fontFamily: reportFonts.sans,
    fontSize: '10px',
    letterSpacing: '0.04em',
    color: reportPalette.inkSoft,
  },
  instituteName: {
    marginTop: '3px',
    fontFamily: reportFonts.display,
    fontSize: '21px',
    fontWeight: 700,
    lineHeight: 1.2,
    color: reportPalette.navy,
  },
  instituteCentre: {
    marginTop: '3px',
    fontSize: '12.5px',
    fontWeight: 600,
    color: reportPalette.ink,
  },
  digitalSignature: {
    marginTop: '4px',
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: '4px',
  },
  digitalSignatureBadge: {
    display: 'inline-block',
    padding: '1px 5px',
    border: `1px solid ${reportPalette.success}`,
    borderRadius: '2px',
    fontFamily: reportFonts.mono,
    fontSize: '7px',
    fontWeight: 600,
    letterSpacing: '0.06em',
    textTransform: 'uppercase',
    color: reportPalette.success,
  },
  instituteAddress: {
    marginTop: '2px',
    fontSize: '10px',
    color: reportPalette.inkMuted,
  },
  formBox: {
    display: 'inline-block',
    minWidth: '160px',
    padding: '7px 10px',
    textAlign: 'left',
    backgroundColor: reportPalette.cream,
    border: hairline,
    borderLeft: `3px solid ${reportPalette.gold}`,
  },
  formBoxLabel: {
    fontFamily: reportFonts.mono,
    fontSize: '8px',
    letterSpacing: '0.16em',
    textTransform: 'uppercase',
    color: reportPalette.inkSoft,
  },
  reference: {
    marginTop: '3px',
    fontFamily: reportFonts.mono,
    fontSize: '11px',
    letterSpacing: '0.06em',
    color: reportPalette.navy,
  },
  statusStamp: {
    display: 'inline-block',
    marginTop: '7px',
    padding: '4px 10px',
    border: '1.5px solid',
    fontFamily: reportFonts.mono,
    fontSize: '9px',
    fontWeight: 700,
    letterSpacing: '0.18em',
    textTransform: 'uppercase',
  },
  ruleThick: {
    height: '3px',
    marginTop: '8px',
    backgroundColor: reportPalette.gold,
  },
  ruleGold: { height: '1px', backgroundColor: reportPalette.navy },
  titleBlock: { padding: '16px 0 2px', textAlign: 'center' },
  formTitle: {
    margin: 0,
    fontFamily: reportFonts.display,
    fontSize: '17px',
    fontWeight: 700,
    letterSpacing: '0.1em',
    textTransform: 'uppercase',
    color: reportPalette.navy,
  },
  formSubtitle: {
    margin: '5px 0 0',
    fontSize: '11.5px',
    color: reportPalette.inkMuted,
  },
  ordinance: {
    margin: '3px 0 0',
    fontFamily: reportFonts.mono,
    fontSize: '8.5px',
    letterSpacing: '0.03em',
    color: reportPalette.inkSoft,
  },
  metaStrip: {
    width: '100%',
    marginTop: '14px',
    borderCollapse: 'collapse',
    borderTop: hairline,
    borderBottom: hairline,
    backgroundColor: reportPalette.paper,
  },
  metaCell: {
    padding: '7px 10px',
    verticalAlign: 'top',
    borderRight: hairline,
  },
  metaLabel: {
    fontFamily: reportFonts.mono,
    fontSize: '8px',
    letterSpacing: '0.1em',
    textTransform: 'uppercase',
    color: reportPalette.inkSoft,
  },
  metaValue: {
    marginTop: '2px',
    fontSize: '11px',
    fontWeight: 600,
    color: reportPalette.ink,
  },
  sectionHeading: {
    padding: '5px 9px',
    backgroundColor: reportPalette.paper,
    borderLeft: `3px solid ${reportPalette.gold}`,
    borderTop: hairline,
    borderBottom: hairline,
  },
  sectionHeadingText: {
    fontFamily: reportFonts.mono,
    fontSize: '9px',
    fontWeight: 700,
    letterSpacing: '0.14em',
    textTransform: 'uppercase',
    color: reportPalette.navy,
  },
  fieldTable: {
    width: '100%',
    borderCollapse: 'collapse',
    borderBottom: hairline,
  },
  fieldCell: {
    width: '50%',
    padding: '6px 10px 6px 9px',
    verticalAlign: 'top',
    borderRight: hairline,
    borderBottom: hairline,
  },
  fieldLabel: {
    fontFamily: reportFonts.mono,
    fontSize: '8px',
    letterSpacing: '0.08em',
    textTransform: 'uppercase',
    color: reportPalette.inkSoft,
  },
  fieldValue: {
    marginTop: '2px',
    fontSize: '11.5px',
    color: reportPalette.ink,
    whiteSpace: 'pre-wrap',
  },
  paragraphBlock: { padding: '7px 10px 3px' },
  paragraphLabel: {
    margin: '0 0 2px',
    fontFamily: reportFonts.mono,
    fontSize: '8px',
    letterSpacing: '0.1em',
    textTransform: 'uppercase',
    color: reportPalette.inkSoft,
  },
  paragraphText: {
    margin: 0,
    fontSize: '11.5px',
    lineHeight: 1.55,
    color: reportPalette.ink,
    whiteSpace: 'pre-wrap',
  },
  dataTable: {
    width: '100%',
    marginTop: '2px',
    borderCollapse: 'collapse',
    borderBottom: hairline,
  },
  dataHeaderCell: {
    padding: '6px 8px',
    backgroundColor: reportPalette.navy,
    color: reportPalette.surface,
    fontFamily: reportFonts.mono,
    fontSize: '8px',
    fontWeight: 700,
    letterSpacing: '0.08em',
    textTransform: 'uppercase',
    borderRight: `1px solid ${reportPalette.navyDeep}`,
  },
  dataCell: {
    padding: '6px 8px',
    fontSize: '11px',
    verticalAlign: 'top',
    borderRight: hairline,
    borderBottom: hairline,
  },
  dataEmptyCell: {
    padding: '10px 8px',
    fontSize: '11px',
    color: reportPalette.inkSoft,
    borderBottom: hairline,
  },
  dataTotalCell: {
    padding: '7px 8px',
    fontSize: '11.5px',
    fontWeight: 700,
    backgroundColor: reportPalette.paper,
    borderRight: hairline,
    borderBottom: hairline,
  },
  signatureGrid: {
    display: 'grid',
    gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',
    gap: '8px',
    marginTop: '6px',
  },
  signatureBox: {
    padding: '8px 9px 7px',
    border: hairline,
    minHeight: '86px',
    boxSizing: 'border-box',
  },
  signatureTitle: {
    margin: 0,
    fontFamily: reportFonts.mono,
    fontSize: '8px',
    fontWeight: 700,
    letterSpacing: '0.08em',
    textTransform: 'uppercase',
    color: reportPalette.inkMuted,
  },
  signatureSpace: { height: '34px' },
  signatureRule: { height: '1px', backgroundColor: reportPalette.inkSoft },
  signatureName: {
    margin: '3px 0 0',
    fontSize: '10.5px',
    fontWeight: 600,
    color: reportPalette.ink,
  },
  signatureDetail: {
    margin: '1px 0 0',
    fontSize: '8.5px',
    lineHeight: 1.4,
    color: reportPalette.inkMuted,
  },
  signatureHash: {
    margin: '2px 0 0',
    fontFamily: reportFonts.mono,
    fontSize: '7.5px',
    color: reportPalette.inkSoft,
    wordBreak: 'break-all',
  },
  officeSignatures: {
    display: 'grid',
    gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
    gap: '20px',
    marginTop: '18px',
  },
  officeSignature: { paddingTop: '2px' },
  officeNote: {
    margin: '10px 0 0',
    fontSize: '9px',
    color: reportPalette.inkMuted,
  },
  externalSanction: {
    display: 'grid',
    gridTemplateColumns: 'minmax(0, 1.6fr) minmax(0, 1fr)',
    gap: '24px',
    padding: '10px 10px 8px',
    border: hairline,
    borderLeft: `3px solid ${reportPalette.navy}`,
    backgroundColor: reportPalette.paper,
  },
  externalSanctionTitle: {
    margin: 0,
    fontSize: '11.5px',
    fontWeight: 700,
    color: reportPalette.navy,
  },
  externalSanctionNote: {
    margin: '3px 0 0',
    fontSize: '9.5px',
    lineHeight: 1.5,
    color: reportPalette.inkMuted,
  },
  externalSanctionSignature: { paddingTop: '2px' },
  footer: {
    marginTop: '22px',
    paddingTop: '12px',
    borderTop: `2px solid ${reportPalette.navy}`,
  },
  certificationLabel: {
    margin: '0 0 4px',
    fontFamily: reportFonts.mono,
    fontSize: '8px',
    fontWeight: 700,
    letterSpacing: '0.12em',
    textTransform: 'uppercase',
    color: reportPalette.ink,
  },
  certificationLine: {
    margin: '0 0 3px',
    fontSize: '9.5px',
    lineHeight: 1.5,
    color: reportPalette.inkMuted,
  },
  hashLine: {
    margin: '5px 0 0',
    fontFamily: reportFonts.mono,
    fontSize: '8px',
    lineHeight: 1.4,
    color: reportPalette.inkSoft,
    wordBreak: 'break-all',
  },
  verifyLine: {
    margin: '3px 0 0',
    fontFamily: reportFonts.mono,
    fontSize: '8px',
    color: reportPalette.inkMuted,
    wordBreak: 'break-all',
  },
  footerNote: {
    margin: '4px 0 0',
    fontSize: '8.5px',
    lineHeight: 1.45,
    color: reportPalette.inkSoft,
  },
  qr: { display: 'block', margin: '0 auto' },
  qrLabel: {
    margin: '3px 0 0',
    fontFamily: reportFonts.mono,
    fontSize: '7.5px',
    letterSpacing: '0.1em',
    textTransform: 'uppercase',
    color: reportPalette.inkSoft,
  },
}
