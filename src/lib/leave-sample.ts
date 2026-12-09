import type {
  Balance,
  LeaveStatus,
  LeaveTypeKey,
} from '@/server/services/leave-policy'

/**
 * Sample data for the UI phase.
 *
 * Shaped exactly like the rows the queries will return, so replacing this with
 * a Supabase read is a one-file change. No component imports a database client.
 */

export interface LeaveRow {
  id: string
  reference: string
  leaveType: LeaveTypeKey
  startsOn: string
  endsOn: string
  days: number
  status: LeaveStatus
  submittedAt: string
  decidedAt?: string
  decidedBy?: string
  reason: string
}

export const LEAVE_BALANCE: Balance = {
  entitled: 30,
  used: 9,
  pending: 3.5,
  carryForward: 0,
}

export const MY_REQUESTS: readonly LeaveRow[] = [
  {
    id: '1',
    reference: 'CQST/LV/2026/0041',
    leaveType: 'casual',
    startsOn: '2026-12-18',
    endsOn: '2026-12-20',
    days: 3,
    status: 'chair_review',
    submittedAt: '2026-12-09T05:42:00Z',
    reason: 'Family function in Kochi; returning the evening of the 20th.',
  },
  {
    id: '2',
    reference: 'CQST/LV/2026/0039',
    leaveType: 'duty',
    startsOn: '2026-12-05',
    endsOn: '2026-12-06',
    days: 2,
    status: 'approved',
    submittedAt: '2026-11-28T10:15:00Z',
    decidedAt: '2026-11-29T04:20:00Z',
    decidedBy: 'Chairperson',
    reason: 'Attending the quantum sensing workshop at IISc.',
  },
  {
    id: '3',
    reference: 'CQST/LV/2026/0036',
    leaveType: 'medical',
    startsOn: '2026-11-12',
    endsOn: '2026-11-13',
    days: 2,
    status: 'approved',
    submittedAt: '2026-11-11T13:05:00Z',
    decidedAt: '2026-11-11T16:40:00Z',
    decidedBy: 'Chairperson',
    reason: 'Viral fever, advised rest by the campus medical centre.',
  },
  {
    id: '4',
    reference: 'CQST/LV/2026/0033',
    leaveType: 'vacation',
    startsOn: '2026-10-02',
    endsOn: '2026-10-04',
    days: 3,
    status: 'rejected',
    submittedAt: '2026-09-26T06:30:00Z',
    decidedAt: '2026-09-27T03:10:00Z',
    decidedBy: 'Chairperson',
    reason: 'Travel home for the semester break.',
  },
  {
    id: '5',
    reference: 'CQST/LV/2026/0030',
    leaveType: 'half_day',
    startsOn: '2026-09-14',
    endsOn: '2026-09-14',
    days: 0.5,
    status: 'completed',
    submittedAt: '2026-09-12T09:00:00Z',
    decidedAt: '2026-09-12T11:30:00Z',
    decidedBy: 'Faculty Advisor',
    reason: 'Medical appointment at the district hospital.',
  },
]

export interface ApprovalRow extends LeaveRow {
  requesterName: string
  requesterDesignation: string
  requesterRoll?: string
  stage: 1 | 2
}

export const APPROVAL_QUEUE: readonly ApprovalRow[] = [
  {
    id: 'a1',
    reference: 'CQST/LV/2026/0041',
    leaveType: 'casual',
    startsOn: '2026-12-18',
    endsOn: '2026-12-20',
    days: 3,
    status: 'chair_review',
    submittedAt: '2026-12-09T05:42:00Z',
    reason: 'Family function in Kochi; returning the evening of the 20th.',
    requesterName: 'Rohan Iyer',
    requesterDesignation: 'PhD Scholar',
    requesterRoll: 'D24118',
    stage: 2,
  },
  {
    id: 'a2',
    reference: 'CQST/LV/2026/0040',
    leaveType: 'medical',
    startsOn: '2026-12-11',
    endsOn: '2026-12-12',
    days: 2,
    status: 'advisor_review',
    submittedAt: '2026-12-08T14:10:00Z',
    reason: 'Recovering from a dental procedure; certificate attached.',
    requesterName: 'Kabir Menon',
    requesterDesignation: 'Project Staff',
    stage: 1,
  },
  {
    id: 'a3',
    reference: 'CQST/LV/2026/0038',
    leaveType: 'duty',
    startsOn: '2027-01-05',
    endsOn: '2027-01-09',
    days: 5,
    status: 'advisor_review',
    submittedAt: '2026-12-08T06:00:00Z',
    reason: 'Presenting at the winter school in Bengaluru; invitation letter attached.',
    requesterName: 'Ananya Rao',
    requesterDesignation: 'PhD Scholar',
    requesterRoll: 'D23104',
    stage: 1,
  },
]

export interface CorrespondenceItem {
  id: string
  receipt: string
  direction: 'in' | 'out'
  from: string
  subject: string
  at: string
}

export const CORRESPONDENCE: readonly CorrespondenceItem[] = [
  {
    id: 'c1',
    receipt: 'EML-2026-000482',
    direction: 'out',
    from: 'CQST Portal',
    subject: 'Leave request forwarded to the Chairperson',
    at: '9 Dec, 11:13',
  },
  {
    id: 'c2',
    receipt: 'EML-2026-000479',
    direction: 'in',
    from: 'meera.krishnan@iitmandi.ac.in',
    subject: 'Re: [CQST/LV/2026/0041] Leave request — action required',
    at: '9 Dec, 11:12',
  },
  {
    id: 'c3',
    receipt: 'EML-2026-000476',
    direction: 'out',
    from: 'CQST Portal',
    subject: '[CQST/LV/2026/0041] Leave request — action required',
    at: '9 Dec, 11:13',
  },
]

export const TIMELINE = [
  {
    id: 's1',
    label: 'Request submitted',
    actor: 'Rohan Iyer',
    actorRole: 'PhD Scholar',
    at: '9 Dec, 11:12',
    state: 'done' as const,
    hash: 'a3f91c42',
  },
  {
    id: 's2',
    label: 'Advisor recommendation',
    actor: 'Prof. Meera Krishnan',
    actorRole: 'Faculty Advisor',
    at: '9 Dec, 14:05',
    state: 'done' as const,
    note: 'Recommended. Coursework is up to date and the lab schedule is covered.',
    hash: '7b2e04d9',
  },
  {
    id: 's3',
    label: 'Chairperson decision',
    actor: 'Prof. Arvind Sharma',
    actorRole: 'Chairperson',
    at: 'Awaiting decision',
    state: 'current' as const,
  },
  {
    id: 's4',
    label: 'Recorded and notified',
    at: 'On approval',
    state: 'upcoming' as const,
  },
] as const

export const STATUS_LABELS: Record<LeaveStatus, string> = {
  draft: 'Draft',
  submitted: 'Submitted',
  advisor_review: 'With advisor',
  chair_review: 'With chair',
  approved: 'Approved',
  rejected: 'Rejected',
  returned: 'Returned',
  withdrawn: 'Withdrawn',
  active: 'On leave',
  completed: 'Completed',
  cancelled: 'Cancelled',
}

export function formatRange(startsOn: string, endsOn: string) {
  const fmt = (iso: string) => {
    const d = new Date(`${iso}T00:00:00Z`)
    return Number.isNaN(d.getTime())
      ? iso
      : d.toLocaleDateString('en-GB', {
          day: 'numeric',
          month: 'short',
          timeZone: 'UTC',
        })
  }
  return startsOn === endsOn ? fmt(startsOn) : `${fmt(startsOn)} – ${fmt(endsOn)}`
}
