import { z } from 'zod'

import { hasAnyRole } from '@/lib/rbac'
import { getSession } from '@/server/auth/session'
import {
  buildClaimsExport,
  type ClaimExportResult,
  type ClaimExportRow,
} from '@/server/actions/exports'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const DATE = /^\d{4}-\d{2}-\d{2}$/

const paramsSchema = z.object({
  quarter: z.string().regex(/^[1-4]$/, 'Quarter must be 1–4.').optional(),
  year: z.string().regex(/^\d{4}$/, 'Year must be four digits.').optional(),
  from: z.string().optional(),
  to: z.string().optional(),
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

function isIsoDate(value: string): boolean {
  if (!DATE.test(value)) return false
  const date = new Date(`${value}T00:00:00Z`)
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value
}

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

function workbookXml(args: {
  rows: readonly ClaimExportRow[]
  totalAmount: number
  from: string
  to: string
}): string {
  const headerRow = COLUMNS.map((column) => textCell(column.header)).join('')
  const totalLabel = `Total (${args.rows.length} record${args.rows.length === 1 ? '' : 's'})`
  const totalRow = [
    textCell(totalLabel),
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
    <Title>CQST Claims Register ${escapeXml(args.from)} to ${escapeXml(args.to)}</Title>
    <Author>CQST Portal, IIT Mandi</Author>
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

function currentQuarter(): { quarter: number; year: number } {
  const now = new Date()
  return {
    quarter: Math.floor(now.getUTCMonth() / 3) + 1,
    year: now.getUTCFullYear(),
  }
}

function quarterRange(quarter: number, year: number): { from: string; to: string } {
  const start = new Date(Date.UTC(year, (quarter - 1) * 3, 1))
  const end = new Date(Date.UTC(year, quarter * 3, 0))
  return {
    from: start.toISOString().slice(0, 10),
    to: end.toISOString().slice(0, 10),
  }
}

export async function GET(request: Request): Promise<Response> {
  const session = await getSession()

  if (!session) {
    return new Response('Sign in to export the claims register.', { status: 401 })
  }
  if (session.status === 'blocked' || session.status === 'suspended') {
    return new Response('This account cannot export records.', { status: 403 })
  }
  if (session.mfaRequired && session.aal !== 'aal2') {
    return new Response('Complete two-factor authentication before exporting.', {
      status: 403,
    })
  }
  if (!hasAnyRole(session.roles, ['super_admin', 'chair', 'office'])) {
    return new Response('Only the office, chair or a super admin may export bills.', {
      status: 403,
    })
  }

  const url = new URL(request.url)
  const parsed = paramsSchema.safeParse({
    quarter: url.searchParams.get('quarter') ?? undefined,
    year: url.searchParams.get('year') ?? undefined,
    from: url.searchParams.get('from') ?? undefined,
    to: url.searchParams.get('to') ?? undefined,
  })

  if (!parsed.success) {
    return new Response(parsed.error.issues[0]?.message ?? 'Invalid export parameters.', {
      status: 400,
    })
  }

  const { quarter, year, from, to } = parsed.data
  let range: { from: string; to: string }
  let filename: string

  if (from || to) {
    if (!from || !to || !isIsoDate(from) || !isIsoDate(to)) {
      return new Response('Supply both "from" and "to" as YYYY-MM-DD dates.', {
        status: 400,
      })
    }
    if (to < from) {
      return new Response('"to" must be on or after "from".', { status: 400 })
    }
    range = { from, to }
    filename = `cqst-claims-${from}-to-${to}.xls`
  } else {
    const defaults = currentQuarter()
    const q = quarter ? Number(quarter) : defaults.quarter
    const y = year ? Number(year) : defaults.year
    range = quarterRange(q, y)
    filename = `cqst-claims-${y}-Q${q}.xls`
  }

  let data: ClaimExportResult
  try {
    data = await buildClaimsExport(range)
  } catch (error) {
    console.error('claims export failed:', error instanceof Error ? error.message : error)
    return new Response('The export could not be generated.', { status: 500 })
  }

  const xml = workbookXml(data)

  return new Response(xml, {
    status: 200,
    headers: {
      'content-type': 'application/vnd.ms-excel; charset=utf-8',
      'content-disposition': `attachment; filename="${filename}"`,
      'cache-control': 'private, no-store',
      'x-robots-tag': 'noindex, nofollow',
    },
  })
}
