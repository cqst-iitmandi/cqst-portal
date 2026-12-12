import { z } from 'zod'

import { hasAnyRole } from '@/lib/rbac'
import { getSession } from '@/server/auth/session'
import {
  buildLeaveExport,
  type LeaveExportResult,
  type LeaveExportRow,
} from '@/server/actions/exports'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/**
 * Quarterly leave register export.
 *
 * SpreadsheetML 2003 (`.xls`) is deliberately chosen over a new XLSX library:
 * it is a well-documented XML format that Excel, LibreOffice and Numbers open
 * natively, and it needs no dependency outside what the project already ships.
 *
 * Access is the same as `/admin`: office, chair and super admin only. The role
 * check happens here, before the service-role query inside `buildLeaveExport`.
 */

const DATE = /^\d{4}-\d{2}-\d{2}$/

const paramsSchema = z.object({
  quarter: z.string().regex(/^[1-4]$/, 'Quarter must be 1–4.').optional(),
  year: z.string().regex(/^\d{4}$/, 'Year must be four digits.').optional(),
  from: z.string().optional(),
  to: z.string().optional(),
})

const COLUMNS = [
  { header: 'Roll', width: 90 },
  { header: 'Name', width: 190 },
  { header: 'Programme', width: 170 },
  { header: 'Department', width: 170 },
  { header: 'Guide', width: 170 },
  { header: 'Leave type', width: 120 },
  { header: 'From', width: 88 },
  { header: 'To', width: 88 },
  { header: 'Days', width: 60 },
  { header: 'Status', width: 100 },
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

function rowCells(row: LeaveExportRow): string {
  return [
    textCell(row.roll),
    textCell(row.name),
    textCell(row.programme),
    textCell(row.department),
    textCell(row.guide),
    textCell(row.leaveType),
    textCell(row.from),
    textCell(row.to),
    numberCell(row.days),
    textCell(row.status),
    textCell(row.submitted),
    textCell(row.decided),
  ].join('')
}

function workbookXml(args: {
  rows: readonly LeaveExportRow[]
  totalDays: number
  from: string
  to: string
}): string {
  const headerRow = COLUMNS.map((column) => textCell(column.header)).join('')
  const totalLabel = `Total (${args.rows.length} record${args.rows.length === 1 ? '' : 's'})`
  const totalRow = [
    textCell(totalLabel),
    ...Array.from({ length: 7 }, emptyCell),
    numberCell(args.totalDays),
    ...Array.from({ length: 3 }, emptyCell),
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
    <Title>CQST Leave Register ${escapeXml(args.from)} to ${escapeXml(args.to)}</Title>
    <Author>CQST Portal, IIT Mandi</Author>
    <Created>${new Date().toISOString()}</Created>
  </DocumentProperties>
  <ExcelWorkbook xmlns="urn:schemas-microsoft-com:office:excel">
    <ProtectStructure>False</ProtectStructure>
    <ProtectWindows>False</ProtectWindows>
  </ExcelWorkbook>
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
  <Worksheet ss:Name="Leave register">
    <Table ss:ExpandedColumnCount="${COLUMNS.length}" ss:ExpandedRowCount="${args.rows.length + 2}" x:FullColumns="1" x:FullRows="1">
      ${COLUMNS.map((column) => `<Column ss:AutoFitWidth="0" ss:Width="${column.width}"/>`).join('\n      ')}
      <Row ss:Height="24" ss:StyleID="Header">${headerRow}</Row>
      ${bodyRows}
      <Row ss:StyleID="Total">${totalRow}</Row>
    </Table>
    <WorksheetOptions xmlns="urn:schemas-microsoft-com:office:excel">
      <PageSetup>
        <Layout x:Orientation="Landscape"/>
        <PageMargins x:Bottom="0.75" x:Left="0.5" x:Right="0.5" x:Top="0.75"/>
      </PageSetup>
      <FitToPage/>
      <Print>
        <PaperSizeIndex>9</PaperSizeIndex>
        <HorizontalResolution>600</HorizontalResolution>
        <VerticalResolution>600</VerticalResolution>
      </Print>
      <Selected/>
      <FreezePanes/>
      <FrozenNoSplit/>
      <SplitHorizontal>1</SplitHorizontal>
      <TopRowBottomPane>1</TopRowBottomPane>
      <ActivePane>2</ActivePane>
      <Panes>
        <Pane><Number>3</Number></Pane>
        <Pane><Number>2</Number></Pane>
      </Panes>
      <ProtectObjects>False</ProtectObjects>
      <ProtectScenarios>False</ProtectScenarios>
    </WorksheetOptions>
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
    return new Response('Sign in to export the leave register.', { status: 401 })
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
    return new Response('Only the office, chair or a super admin may export leave records.', {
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
    return new Response(parsed.error.issues[0]?.message ?? 'Invalid export range.', {
      status: 400,
    })
  }

  let from: string
  let to: string
  let fileLabel: string

  const hasExplicitRange =
    parsed.data.from !== undefined || parsed.data.to !== undefined

  if (hasExplicitRange) {
    if (!parsed.data.from || !parsed.data.to) {
      return new Response('Provide both `from` and `to` dates, or use quarter and year.', {
        status: 400,
      })
    }
    if (!isIsoDate(parsed.data.from) || !isIsoDate(parsed.data.to)) {
      return new Response('Dates must be valid ISO YYYY-MM-DD values.', { status: 400 })
    }
    if (parsed.data.from > parsed.data.to) {
      return new Response('`from` must be on or before `to`.', { status: 400 })
    }

    from = parsed.data.from
    to = parsed.data.to
    fileLabel = `${from}-to-${to}`
  } else {
    const fallback = currentQuarter()
    const quarter = parsed.data.quarter ? Number(parsed.data.quarter) : fallback.quarter
    const year = parsed.data.year ? Number(parsed.data.year) : fallback.year
    const range = quarterRange(quarter, year)

    from = range.from
    to = range.to
    fileLabel = `Q${quarter}-${year}`
  }

  let exportData: LeaveExportResult
  try {
    exportData = await buildLeaveExport({ from, to })
  } catch (error) {
    console.error('leave export failed', error)
    return new Response('The export could not be built.', { status: 500 })
  }

  const xml = workbookXml(exportData)

  return new Response(xml, {
    status: 200,
    headers: {
      'content-type': 'application/vnd.ms-excel; charset=utf-8',
      'content-disposition': `attachment; filename="cqst-leave-${fileLabel}.xls"`,
      'cache-control': 'no-store, max-age=0',
      'x-content-type-options': 'nosniff',
    },
  })
}
