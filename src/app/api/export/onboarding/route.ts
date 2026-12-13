import {
  affiliationText,
  COMPUTE_TIER_LABELS,
  GENDER_LABELS,
  labelled,
  ONBOARDING_STATUS_LABELS,
  RESOURCE_LABELS,
  TOOL_LABELS,
} from '@/components/onboarding/admin-copy'
import { roleLabel } from '@/lib/onboarding'
import { createAdminClient } from '@/lib/supabase/server'
import { getSession } from '@/server/auth/session'
import {
  auditExport,
  exportErrorResponse,
  exportMetaHeaders,
  resolveExportScope,
  type ExportScope,
} from '@/server/reports/export-guard'
import {
  buildExportMeta,
  EXPORT_ROW_LIMIT,
  exportTotalLabel,
  type ExportMeta,
} from '@/server/reports/export-safety'
import type { Json } from '@/types/database'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/**
 * SpreadsheetML 2003 export of the onboarding applications of one org.
 *
 * One row per application, one column per field the office may need. Excel
 * opens the `.xls` directly with no dependency on a spreadsheet library.
 *
 * The service role is required (the office cannot read every application
 * column through RLS), so the org predicate is explicit in every query and the
 * authority is resolved once by `resolveExportScope`: signed-in, AAL2, a live
 * office/chair seat or super admin, and exactly one org.
 */

const APPLICATION_COLUMNS =
  'id, ref, status, full_name, institute_email, personal_email, phone, role_key, affiliation, affiliation_other, emergency_name, emergency_relation, emergency_phone, employee_id, academic_rank, group_name, group_code, research_domains, office_location, webpage, projects, group_admin, roll_number, joined_on, tenure_end, guide_id, co_guide_id, project_id, funding_source, date_of_birth, gender, blood_group, current_residence, prior_institution, highest_degree, orcid, google_scholar, software_other, requested_resources, linux_username, ssh_public_key, compute_tier, tools, lab_desk, safety_accepted, data_policy_accepted, email_verified_at, guide_approved_at, office_decision, office_note, decided_by, decided_at, created_user_id, provisioning_status, created_at' as const

const COLUMNS = [
  { header: 'Ref', width: 120 },
  { header: 'Status', width: 105 },
  { header: 'Full name', width: 170 },
  { header: 'Institute email', width: 210 },
  { header: 'Personal email', width: 200 },
  { header: 'Phone', width: 110 },
  { header: 'Role', width: 150 },
  { header: 'Affiliation', width: 150 },
  { header: 'Emergency contact', width: 190 },
  { header: 'Employee id', width: 105 },
  { header: 'Academic rank', width: 125 },
  { header: 'Previous institution', width: 170 },
  { header: 'Highest degree', width: 125 },
  { header: 'Group name', width: 160 },
  { header: 'Group code', width: 95 },
  { header: 'Research domains', width: 200 },
  { header: 'Office', width: 120 },
  { header: 'Webpage', width: 180 },
  { header: 'ORCID iD', width: 150 },
  { header: 'Google Scholar', width: 200 },
  { header: 'Projects', width: 240 },
  { header: 'Group admin', width: 80 },
  { header: 'Roll number', width: 105 },
  { header: 'Joined on', width: 90 },
  { header: 'Tenure ends', width: 90 },
  { header: 'Guide email', width: 200 },
  { header: 'Co-guide email', width: 200 },
  { header: 'TA guide email', width: 200 },
  { header: 'Project', width: 130 },
  { header: 'Funding source', width: 140 },
  { header: 'Date of birth', width: 100 },
  { header: 'Gender', width: 105 },
  { header: 'Blood group', width: 85 },
  { header: 'Current residence', width: 220 },
  { header: 'Requested resources', width: 200 },
  { header: 'Linux username', width: 120 },
  { header: 'SSH public key', width: 260 },
  { header: 'Compute tier', width: 105 },
  { header: 'Tools', width: 180 },
  { header: 'Other software', width: 180 },
  { header: 'Lab desk', width: 100 },
  { header: 'Declarations', width: 180 },
  { header: 'Email verified', width: 125 },
  { header: 'Guide approved', width: 125 },
  { header: 'Office decision', width: 105 },
  { header: 'Office note', width: 240 },
  { header: 'Decided by', width: 190 },
  { header: 'Decided at', width: 125 },
  { header: 'Created user email', width: 200 },
  { header: 'Provisioning status', width: 115 },
  { header: 'Created at', width: 125 },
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

function rowXml(cells: readonly string[]): string {
  return `<Row>${cells.map((cell) => textCell(cell)).join('')}</Row>`
}

function timestamp(value: string | null): string {
  if (!value) return ''
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  return date.toISOString().slice(0, 16).replace('T', ' ')
}

function projectsText(value: Json): string {
  if (!Array.isArray(value)) return ''
  const lines: string[] = []
  for (const entry of value) {
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) continue
    const code = typeof entry.code === 'string' ? entry.code.trim() : ''
    const title = typeof entry.title === 'string' ? entry.title.trim() : ''
    const agency = typeof entry.agency === 'string' ? entry.agency.trim() : ''
    if (!code && !title) continue
    lines.push([code, title, agency].filter(Boolean).join(' · '))
  }
  return lines.join('; ')
}

function yesNo(value: boolean): string {
  return value ? 'Yes' : 'No'
}

function workbookXml(rows: readonly string[][], meta: ExportMeta): string {
  const headerRow = `<Row ss:Height="24" ss:StyleID="Header">${COLUMNS.map((column) =>
    textCell(column.header),
  ).join('')}</Row>`
  const bodyRows = rows.map(rowXml).join('')
  // The footer states the count and, when it applies, that the file was capped.
  const footerRow = `<Row ss:StyleID="Total">${textCell(exportTotalLabel(meta))}</Row>`
  const title = `${meta.orgCode} onboarding applications — ${meta.generatedAt.slice(0, 10)}`

  return `<?xml version="1.0" encoding="UTF-8"?>
<?mso-application progid="Excel.Sheet"?>
<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet"
  xmlns:o="urn:schemas-microsoft-com:office:office"
  xmlns:x="urn:schemas-microsoft-com:office:excel"
  xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet"
  xmlns:html="http://www.w3.org/TR/REC-html40">
  <DocumentProperties xmlns="urn:schemas-microsoft-com:office:office">
    <Title>${escapeXml(title)}</Title>
    <Author>${escapeXml(`${meta.orgCode} Portal, IIT Mandi`)}</Author>
    <Created>${new Date().toISOString()}</Created>
  </DocumentProperties>
  <Styles>
    <Style ss:ID="Default" ss:Name="Normal">
      <Alignment ss:Vertical="Top"/>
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
  <Worksheet ss:Name="Onboarding">
    <Table ss:ExpandedColumnCount="${COLUMNS.length}" ss:ExpandedRowCount="${rows.length + 2}">
      ${COLUMNS.map((column) => `<Column ss:AutoFitWidth="0" ss:Width="${column.width}"/>`).join('\n      ')}
      ${headerRow}
      ${bodyRows}
      ${footerRow}
    </Table>
  </Worksheet>
</Workbook>`
}

interface PersonRecord {
  id: string
  email: string
  full_name: string
  ta_guide_id: string | null
}

export async function GET(request: Request): Promise<Response> {
  const url = new URL(request.url)

  let scope: ExportScope
  try {
    scope = await resolveExportScope(await getSession(), url.searchParams.get('org'))
  } catch (error) {
    return exportErrorResponse(error, 'The onboarding export could not be generated.')
  }

  const admin = createAdminClient()
  const {
    data: applications,
    error,
    count,
  } = await admin
    .from('onboarding_applications')
    .select(APPLICATION_COLUMNS, { count: 'exact' })
    // `org_id` (0045) is in the curated row type now, so the tenant predicate is
    // a typed `.eq()` rather than a string-named filter.
    .eq('org_id', scope.orgId)
    .order('created_at', { ascending: false })
    .order('id', { ascending: true })
    .limit(EXPORT_ROW_LIMIT)

  if (error) {
    console.error(
      'onboarding export query failed:',
      error.code ?? 'unknown',
      error.message,
    )
    return new Response('The onboarding export could not be generated.', { status: 500 })
  }

  const personIds = [
    ...new Set(
      (applications ?? []).flatMap((row) =>
        [row.guide_id, row.co_guide_id, row.decided_by, row.created_user_id].filter(
          (value): value is string => Boolean(value),
        ),
      ),
    ),
  ]

  let people: PersonRecord[] = []
  if (personIds.length > 0) {
    const { data } = await admin
      .from('profiles')
      .select('id, email, full_name, ta_guide_id')
      .in('id', personIds)
      .eq('org_id', scope.orgId)
    people = data ?? []
  }

  const personById = new Map(people.map((person) => [person.id, person]))
  const emailOf = (id: string | null): string =>
    id ? (personById.get(id)?.email ?? '') : ''

  const rows = (applications ?? []).map((row) => {
    const emergency = [row.emergency_name, row.emergency_relation, row.emergency_phone]
      .filter((value): value is string => Boolean(value && value.trim().length > 0))
      .join(' / ')

    const createdUser = row.created_user_id
      ? personById.get(row.created_user_id)
      : undefined
    const taGuideEmail = createdUser?.ta_guide_id
      ? (personById.get(createdUser.ta_guide_id)?.email ?? '')
      : ''

    return [
      row.ref ?? row.id,
      ONBOARDING_STATUS_LABELS[row.status] ?? row.status,
      row.full_name,
      row.institute_email,
      row.personal_email,
      row.phone,
      roleLabel(row.role_key),
      affiliationText(row.affiliation, row.affiliation_other),
      emergency,
      row.employee_id ?? '',
      row.academic_rank ?? '',
      row.prior_institution ?? '',
      row.highest_degree ?? '',
      row.group_name ?? '',
      row.group_code ?? '',
      row.research_domains.join(', '),
      row.office_location ?? '',
      row.webpage ?? '',
      row.orcid ?? '',
      row.google_scholar ?? '',
      projectsText(row.projects),
      yesNo(row.group_admin),
      row.roll_number ?? '',
      row.joined_on ?? '',
      row.tenure_end ?? '',
      emailOf(row.guide_id),
      emailOf(row.co_guide_id),
      taGuideEmail,
      row.project_id ?? '',
      row.funding_source ?? '',
      row.date_of_birth ?? '',
      labelled(GENDER_LABELS, row.gender),
      row.blood_group ?? '',
      row.current_residence ?? '',
      row.requested_resources
        .map((resource) => labelled(RESOURCE_LABELS, resource))
        .join(', '),
      row.linux_username ?? '',
      row.ssh_public_key ?? '',
      labelled(COMPUTE_TIER_LABELS, row.compute_tier),
      row.tools.map((tool) => labelled(TOOL_LABELS, tool)).join(', '),
      row.software_other ?? '',
      row.lab_desk ?? '',
      `Safety: ${yesNo(row.safety_accepted)}; Data policy: ${yesNo(row.data_policy_accepted)}`,
      timestamp(row.email_verified_at),
      timestamp(row.guide_approved_at),
      row.office_decision ?? '',
      row.office_note ?? '',
      personById.get(row.decided_by ?? '')?.full_name ?? '',
      timestamp(row.decided_at),
      createdUser?.email ?? '',
      row.provisioning_status,
      timestamp(row.created_at),
    ]
  })

  const meta = buildExportMeta({
    orgId: scope.orgId,
    orgCode: scope.orgCode,
    rows: rows.length,
    totalRows: count,
  })

  await auditExport(scope, {
    action: 'export.onboarding',
    format: 'spreadsheetml',
    from: null,
    to: null,
    rows: meta.rows,
    totalRows: meta.totalRows,
    truncated: meta.truncated,
    limit: meta.limit,
  })

  const filename = `${scope.orgCode.toLowerCase()}-onboarding-${meta.generatedAt.slice(0, 10)}.xls`

  return new Response(workbookXml(rows, meta), {
    status: 200,
    headers: {
      'content-type': 'application/vnd.ms-excel; charset=utf-8',
      'content-disposition': `attachment; filename="${filename}"`,
      'cache-control': 'private, no-store',
      'x-robots-tag': 'noindex, nofollow',
      ...exportMetaHeaders(meta),
    },
  })
}
