import { z } from 'zod'

import { exportFilename } from '@/app/api/export/_filename'
import {
  buildLeaveExport,
  type LeaveExportResult,
  type LeaveExportRow,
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
 * Quarterly leave register export.
 *
 * SpreadsheetML 2003 (`.xls`) is deliberately chosen over a new XLSX library:
 * it is a well-documented XML format that Excel, LibreOffice and Numbers open
 * natively, and it needs no dependency outside what the project already ships.
 *
 * Authentication, AAL2, the seat check, the org scope and the range rules live
 * inside `buildLeaveExport`: this module is only the transport. The builder is
 * a `'use server'` function, so validating here alone would leave the action id
 * open to a direct POST.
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
  { header: 'Roll', width: 90 },
  { header: 'Name', width: 190 },
  { header: 'Programme', width: 170 },
  { header: 'Department', width: 170 },
  { header: 'Guide', width: 170 },
  { header: 'Leave type', width: 120 },
  { header: 'Reason / purpose', width: 260 },
  { header: 'From', width: 88 },
  { header: 'To', width: 88 },
  { header: 'Days', width: 60 },
  { header: 'Status', width: 100 },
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

function rowCells(row: LeaveExportRow): string {
  return [
    textCell(row.roll),
    textCell(row.name),
    textCell(row.programme),
    textCell(row.department),
    textCell(row.guide),
    textCell(row.leaveType),
    textCell(row.reason),
    textCell(row.from),
    textCell(row.to),
    numberCell(row.days),
    textCell(row.status),
    textCell(row.submitted),
    textCell(row.decided),
  ].join('')
}

function workbookXml(args: LeaveExportResult): string {
  const headerRow = COLUMNS.map((column) => textCell(column.header)).join('')
  const totalRow = [
    textCell(exportTotalLabel(args.meta)),
    ...Array.from({ length: 8 }, emptyCell),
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
    <Title>${escapeXml(`${args.meta.orgCode} Leave Register ${args.from} to ${args.to}`)}</Title>
    <Author>${escapeXml(`${args.meta.orgCode} Portal, IIT Mandi`)}</Author>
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

function requestedRange(params: z.infer<typeof paramsSchema>): {
  range: ExportRange
  fileLabel: string
} {
  const explicit = params.from !== undefined || params.to !== undefined

  if (explicit) {
    if (!params.from || !params.to) {
      throw new ExportError(
        'Provide both `from` and `to` dates, or use quarter and year.',
        400,
      )
    }
    const range = validateExportRange(params.from, params.to)
    return { range, fileLabel: `${range.from}-to-${range.to}` }
  }

  const fallback = currentQuarter()
  const quarter = params.quarter ? Number(params.quarter) : fallback.quarter
  const year = params.year ? Number(params.year) : fallback.year
  return { range: quarterRange(quarter, year), fileLabel: `Q${quarter}-${year}` }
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
    return new Response(parsed.error.issues[0]?.message ?? 'Invalid export range.', {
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

  let exportData: LeaveExportResult
  try {
    exportData = await buildLeaveExport({ ...range, org: parsed.data.org })
  } catch (error) {
    return exportErrorResponse(error, 'The leave register could not be built.')
  }

  return new Response(workbookXml(exportData), {
    status: 200,
    headers: {
      'content-type': 'application/vnd.ms-excel; charset=utf-8',
      'content-disposition': `attachment; filename="${exportFilename(exportData.meta.orgCode, 'leave', fileLabel)}"`,
      'cache-control': 'private, no-store',
      'x-content-type-options': 'nosniff',
      'x-robots-tag': 'noindex, nofollow',
      ...exportMetaHeaders(exportData.meta),
    },
  })
}
