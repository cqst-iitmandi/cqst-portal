import { Badge } from '@/components/ui/badge'

export interface InstituteRecordData {
  personalEmail: string | null
  employeeId: string | null
  academicRank: string | null
  affiliation: string
  affiliationOther: string | null
  researchDomains: string[]
  officeLocation: string | null
  webpage: string | null
  groupCode: string | null
  linuxUsername: string | null
  computeTier: string | null
  tools: string[]
  labDesk: string | null
  priorInstitution: string | null
  highestDegree: string | null
  orcid: string | null
  googleScholar: string | null
  softwareOther: string | null
  tenureEnd: string | null
  groupAdmin: boolean
  currentResidence: string | null
  taGuideName: string | null
}

/**
 * Display names for the stored `profiles.affiliation` values. These label a
 * database enum, not the active tenant: `cqst` is the stored value that means
 * "this centre", so it keeps its own name rather than inheriting another org's.
 */
const AFFILIATION_LABELS: Record<string, string> = {
  cqst: 'CQST',
  sps: 'School of Physical Sciences',
  scee: 'SCEE',
  smss: 'SMSS',
  other: 'Other',
}

const COMPUTE_LABELS: Record<string, string> = {
  cpu: 'CPU node',
  gpu: 'GPU node',
  high_memory: 'High-memory node',
}

function formatDate(value: string | null): string | null {
  if (!value) return null
  const date = new Date(`${value.slice(0, 10)}T00:00:00Z`)
  return Number.isNaN(date.getTime())
    ? value
    : date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
}

/**
 * The institute-side record captured by onboarding. It is read-only here; the
 * office owns corrections, which keeps the approved record auditable.
 */
export function InstituteRecord({ data }: { data: InstituteRecordData }) {
  const affiliation =
    data.affiliation === 'other'
      ? (data.affiliationOther ?? 'Other affiliation')
      : (AFFILIATION_LABELS[data.affiliation] ?? data.affiliation)

  const rows: Array<[string, string | null]> = [
    ['Personal email', data.personalEmail],
    ['Employee / staff ID', data.employeeId],
    ['Academic rank', data.academicRank],
    ['Highest degree', data.highestDegree],
    ['Previous institution', data.priorInstitution],
    ['Affiliation', affiliation],
    ['Group code', data.groupCode],
    ['Office / lab', data.officeLocation],
    ['Lab / desk', data.labDesk],
    ['Tenure ends', formatDate(data.tenureEnd)],
    ['TA guide', data.taGuideName],
    ['Residence', data.currentResidence],
    ['Linux username', data.linuxUsername],
    ['Compute tier', data.computeTier ? (COMPUTE_LABELS[data.computeTier] ?? data.computeTier) : null],
    ['Webpage', data.webpage],
    ['ORCID iD', data.orcid],
    ['Google Scholar', data.googleScholar],
    ['Other software', data.softwareOther],
  ].filter(([, value]) => Boolean(value)) as Array<[string, string]>

  return (
    <section className="rounded-sm border border-line bg-surface p-4">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line pb-3">
        <h2 className="text-[13px] font-semibold text-ink">Institute record</h2>
        {data.groupAdmin ? <Badge className="border-gold-300 bg-gold-50 text-gold-700">Group admin</Badge> : null}
      </div>

      <dl className="mt-3 space-y-2.5">
        {rows.length === 0 ? (
          <p className="text-[12px] text-ink-400">
            Nothing recorded yet. The office completes this record when an application is approved.
          </p>
        ) : (
          rows.map(([label, value]) => (
            <div key={label} className="grid grid-cols-[132px_minmax(0,1fr)] gap-3 text-[12px]">
              <dt className="text-ink-400">{label}</dt>
              <dd className="min-w-0 break-words text-ink">{value}</dd>
            </div>
          ))
        )}
      </dl>

      {data.researchDomains.length > 0 ? (
        <div className="mt-4 border-t border-line pt-3">
          <p className="text-[11px] uppercase tracking-wide text-ink-400">Research domains</p>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {data.researchDomains.map((domain) => (
              <Badge key={domain}>{domain}</Badge>
            ))}
          </div>
        </div>
      ) : null}

      {data.tools.length > 0 ? (
        <div className="mt-4 border-t border-line pt-3">
          <p className="text-[11px] uppercase tracking-wide text-ink-400">Tools & software</p>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {data.tools.map((tool) => (
              <Badge key={tool} className="border-info/30 bg-info-soft text-info">
                {tool}
              </Badge>
            ))}
          </div>
        </div>
      ) : null}
    </section>
  )
}
