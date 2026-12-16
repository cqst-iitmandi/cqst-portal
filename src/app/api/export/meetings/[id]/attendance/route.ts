import { createAdminClient } from '@/lib/supabase/server'
import { hasAnyRole } from '@/lib/rbac'
import { getSession } from '@/server/auth/session'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const COLUMNS = [
  { header: 'Ref', width: 140 },
  { header: 'Meeting', width: 220 },
  { header: 'Starts', width: 145 },
  { header: 'Ends', width: 145 },
  { header: 'Attendee', width: 190 },
  { header: 'Email', width: 220 },
  { header: 'RSVP', width: 90 },
  { header: 'Attendance', width: 100 },
  { header: 'Marked at', width: 145 },
  { header: 'Marked by', width: 180 },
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

function cell(value: string): string {
  return `<Cell><Data ss:Type="String">${escapeXml(value)}</Data></Cell>`
}

function stamp(value: string | null): string {
  if (!value) return ''
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  return date
    .toLocaleString('en-IN', {
      timeZone: 'Asia/Kolkata',
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    })
    .replace(/,/g, '')
}

function workbook(rows: readonly string[][]): string {
  const header = `<Row ss:Height="24" ss:StyleID="Header">${COLUMNS.map((column) => cell(column.header)).join('')}</Row>`
  const body = rows
    .map((row) => `<Row>${row.map((value) => cell(value)).join('')}</Row>`)
    .join('')
  return `<?xml version="1.0" encoding="UTF-8"?>
<?mso-application progid="Excel.Sheet"?>
<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet"
  xmlns:o="urn:schemas-microsoft-com:office:office"
  xmlns:x="urn:schemas-microsoft-com:office:excel"
  xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet"
  xmlns:html="http://www.w3.org/TR/REC-html40">
  <Styles>
    <Style ss:ID="Default" ss:Name="Normal">
      <Alignment ss:Vertical="Top"/>
      <Font ss:FontName="Calibri" ss:Size="11" ss:Color="#0B2545"/>
    </Style>
    <Style ss:ID="Header">
      <Alignment ss:Vertical="Center"/>
      <Font ss:FontName="Calibri" ss:Size="11" ss:Bold="1" ss:Color="#FFFFFF"/>
      <Interior ss:Color="#0B2545" ss:Pattern="Solid"/>
    </Style>
  </Styles>
  <Worksheet ss:Name="Attendance">
    <Table ss:ExpandedColumnCount="${COLUMNS.length}" ss:ExpandedRowCount="${rows.length + 1}">
      ${COLUMNS.map((column) => `<Column ss:AutoFitWidth="0" ss:Width="${column.width}"/>`).join('\n      ')}
      ${header}
      ${body}
    </Table>
  </Worksheet>
</Workbook>`
}

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  const session = await getSession()
  if (!session || session.status !== 'active') {
    return new Response('Sign in to export meeting attendance.', { status: 401 })
  }

  const { id } = await context.params
  if (!UUID.test(id)) return new Response('Meeting not found.', { status: 404 })

  const admin = createAdminClient()
  const { data: meeting } = await admin
    .from('meetings')
    .select('id, ref, title, starts_at, ends_at, status, called_by, scanner_id, org_id')
    .eq('id', id)
    .maybeSingle()
  if (!meeting) return new Response('Meeting not found.', { status: 404 })

  const isStaff = hasAnyRole(session.roles, ['office', 'chair', 'super_admin'])
  const allowed =
    meeting.called_by === session.id || meeting.scanner_id === session.id || isStaff
  if (!allowed) {
    return new Response('You cannot export this meeting attendance.', { status: 403 })
  }
  if (meeting.status !== 'completed') {
    return new Response('Complete the meeting before exporting attendance.', { status: 409 })
  }

  const { data: invitees } = await admin
    .from('meeting_invitees')
    .select('id, user_id, response, attended_at, attended_by')
    .eq('meeting_id', meeting.id)
    .order('created_at', { ascending: true })

  const rowsData = invitees ?? []
  const profileIds = [
    ...new Set([
      ...rowsData.map((row) => row.user_id),
      ...rowsData
        .map((row) => row.attended_by)
        .filter((value): value is string => Boolean(value)),
    ]),
  ]
  const { data: profiles } =
    profileIds.length > 0
      ? await admin
          .from('profiles')
          .select('id, full_name, email')
          .in('id', profileIds)
      : { data: [] as Array<{ id: string; full_name: string; email: string }> }
  const profileById = new Map((profiles ?? []).map((person) => [person.id, person] as const))

  const rows = rowsData.map((row) => {
    const person = profileById.get(row.user_id)
    const marker = row.attended_by ? profileById.get(row.attended_by) : undefined
    return [
      meeting.ref ?? meeting.id.slice(0, 8),
      meeting.title,
      stamp(meeting.starts_at),
      stamp(meeting.ends_at),
      person?.full_name ?? 'Member',
      person?.email ?? '',
      row.response,
      row.attended_at ? 'Present' : 'Absent',
      stamp(row.attended_at),
      marker?.full_name ?? '',
    ]
  })

  const filename = `${(meeting.ref ?? `meeting-${meeting.id.slice(0, 8)}`)
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .toLowerCase()}-attendance.xls`

  return new Response(workbook(rows), {
    status: 200,
    headers: {
      'content-type': 'application/vnd.ms-excel; charset=utf-8',
      'content-disposition': `attachment; filename="${filename}"`,
      'cache-control': 'private, no-store',
      'x-robots-tag': 'noindex, nofollow',
    },
  })
}
