import { z } from 'zod'

import { exportFilename } from '@/app/api/export/_filename'
import {
  buildClaimsExport,
  type ClaimExportResult,
  type ClaimExportRow,
} from '@/server/actions/exports'
import { exportErrorResponse, exportMetaHeaders } from '@/server/reports/export-guard'
import {
  currentQuarter,
  ExportError,
  exportTotalLabel,
  quarterRange,
  validateExportRange,
  type ExportRange,
} from '@/server/reports/export-safety'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/**
 * Claims and bills register export.
 *
 * The gate is inside `buildClaimsExport` (AAL2, seat/super-admin, org scope,
 * range rules) because the builder is a `'use server'` endpoint in its own
 * right. This handler only decides quarter-versus-custom range and lays out the
 * SpreadsheetML.
 */

const paramsSchema = z.object({
  quarter: z
    .string()
    .regex(/^[1-4]$/, 'Quarter must be 1–4.')
    .optional(),
  year: z
    .string()
    .regex(/^\d{4}$/, 'Year must be four digits.')
    .optional(),
  from: z.string().optional(),
  to: z.string().optional(),
  /** Org code or id; only needed by a platform admin naming a tenant. */
  org: z.string().trim().max(64).optional(),
})

const COLUMNS = [
  { header: 'Ref', width: 110 },
  { header: 'Claimant', width: 180 },
  { header: 'Roll', width: 90 },
  { header: 'Kind', width: 90 },
  { header: 'Scheme', width: 140 },
  { header: 'Title', width: 200 },
  { header: 'Incurred on', width: 90 },
  { header: 'Amount (INR)', width: 100 },
  { header: 'Status', width: 95 },
  { header: 'Route', width: 95 },
  { header: 'Submitted', width: 125 },
  { header: 'Decided', width: 125 },
] as const

function escapeXml(value: string): string {
  return value
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;')
}

function textCell(value: string): string {
  return `<Cell><Data ss:Type="String">${escapeXml(value)}</Data></Cell>`
}

function numberCell(value: number): string {
  return `<Cell><Data ss:Type="Number">${value}</Data></Cell>`
}

function emptyCell(): string {
  return '<Cell/>'
}

function rowCells(row: ClaimExportRow): string {
  return [
    textCell(row.ref),
    textCell(row.claimant),
    textCell(row.roll),
    textCell(row.kind),
    textCell(row.scheme),
    textCell(row.title),
    textCell(row.incurredOn),
    numberCell(row.amount),
    textCell(row.status),
    textCell(row.route),
    textCell(row.submitted),
    textCell(row.decided),
  ].join('')
}

function workbookXml(args: ClaimExportResult): string {
  const headerRow = COLUMNS.map((column) => textCell(column.header)).join('')
  const totalRow = [
    textCell(exportTotalLabel(args.meta)),
    ...Array.from({ length: 6 }, emptyCell),
    numberCell(args.totalAmount),
    ...Array.from({ length: 4 }, emptyCell),
  ].join('')

  const bodyRows = args.rows.map((row) => `<Row>${rowCells(row)}</Row>`).join('')

  return `<?xml version="1.0" encoding="UTF-8"?>
<?mso-application progid="Excel.Sheet"?>
<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet"
  xmlns:o="urn:schemas-microsoft-com:office:office"
  xmlns:x="urn:schemas-microsoft-com:office:excel"
  xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet"
  xmlns:html="http://www.w3.org/TR/REC-html40">
  <DocumentProperties xmlns="urn:schemas-microsoft-com:office:office">
    <Title>${escapeXml(`${args.meta.orgCode} Claims Register ${args.from} to ${args.to}`)}</Title>
    <Author>${escapeXml(`${args.meta.orgCode} Portal, IIT Mandi`)}</Author>
    <Created>${new Date().toISOString()}</Created>
  </DocumentProperties>
  <Styles>
    <Style ss:ID="Default" ss:Name="Normal">
      <Alignment ss:Vertical="Bottom"/>
      <Font ss:FontName="Calibri" ss:Size="11" ss:Color="#0B2545"/>
    </Style>
    <Style ss:ID="Header">
      <Alignment ss:Vertical="Center" ss:WrapText="1"/>
      <Font ss:FontName="Calibri" ss:Size="11" ss:Bold="1" ss:Color="#FFFFFF"/>
      <Interior ss:Color="#0B2545" ss:Pattern="Solid"/>
    </Style>
    <Style ss:ID="Total">
      <Borders>
        <Border ss:Position="Top" ss:LineStyle="Continuous" ss:Weight="1"/>
      </Borders>
      <Font ss:FontName="Calibri" ss:Size="11" ss:Bold="1" ss:Color="#0B2545"/>
      <Interior ss:Color="#F2F0EA" ss:Pattern="Solid"/>
    </Style>
  </Styles>
  <Worksheet ss:Name="Claims register">
    <Table ss:ExpandedColumnCount="${COLUMNS.length}" ss:ExpandedRowCount="${args.rows.length + 2}">
      ${COLUMNS.map((column) => `<Column ss:AutoFitWidth="0" ss:Width="${column.width}"/>`).join('\n      ')}
      <Row ss:Height="24" ss:StyleID="Header">${headerRow}</Row>
      ${bodyRows}
      <Row ss:StyleID="Total">${totalRow}</Row>
    </Table>
  </Worksheet>
</Workbook>`
}

function requestedRange(params: z.infer<typeof paramsSchema>): {
  range: ExportRange
  fileLabel: string
} {
  const explicit = params.from !== undefined || params.to !== undefined

  if (explicit) {
    if (!params.from || !params.to) {
      throw new ExportError('Supply both "from" and "to" as YYYY-MM-DD dates.', 400)
    }
    const range = validateExportRange(params.from, params.to)
    return { range, fileLabel: `${range.from}-to-${range.to}` }
  }

  const fallback = currentQuarter()
  const quarter = params.quarter ? Number(params.quarter) : fallback.quarter
  const year = params.year ? Number(params.year) : fallback.year
  return { range: quarterRange(quarter, year), fileLabel: `${year}-Q${quarter}` }
}

export async function GET(request: Request): Promise<Response> {
  const url = new URL(request.url)
  const parsed = paramsSchema.safeParse({
    quarter: url.searchParams.get('quarter') ?? undefined,
    year: url.searchParams.get('year') ?? undefined,
    from: url.searchParams.get('from') ?? undefined,
    to: url.searchParams.get('to') ?? undefined,
    org: url.searchParams.get('org') ?? undefined,
  })

  if (!parsed.success) {
    return new Response(parsed.error.issues[0]?.message ?? 'Invalid export parameters.', {
      status: 400,
    })
  }

  let range: ExportRange
  let fileLabel: string
  try {
    const resolved = requestedRange(parsed.data)
    range = resolved.range
    fileLabel = resolved.fileLabel
  } catch (error) {
    return exportErrorResponse(error, 'Invalid export range.')
  }

  let data: ClaimExportResult
  try {
    data = await buildClaimsExport({ ...range, org: parsed.data.org })
  } catch (error) {
    return exportErrorResponse(error, 'The claims register could not be generated.')
  }

  return new Response(workbookXml(data), {
    status: 200,
    headers: {
      'content-type': 'application/vnd.ms-excel; charset=utf-8',
      'content-disposition': `attachment; filename="${exportFilename(data.meta.orgCode, 'claims', fileLabel)}"`,
      'cache-control': 'private, no-store',
      'x-content-type-options': 'nosniff',
      'x-robots-tag': 'noindex, nofollow',
      ...exportMetaHeaders(data.meta),
    },
  })
}
