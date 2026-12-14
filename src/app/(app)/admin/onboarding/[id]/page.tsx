import type { Metadata } from 'next'
import type { ReactNode } from 'react'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { ArrowLeft, Download } from 'lucide-react'

import { canCreateRole } from '@/components/admin/permissions'
import { formatDateTime, formatDay } from '@/components/admin/format'
import { OnboardingDecisionForm } from '@/components/onboarding/admin-decision-form'
import { OnboardingEmailResend } from '@/components/onboarding/admin-resend-email'
import { OnboardingMarkVerified } from '@/components/onboarding/admin-mark-verified'
import { OnboardingReleasePanel } from '@/components/onboarding/admin-release-button'
import { OnboardingGuideResend } from '@/components/onboarding/admin-resend-guide'
import { OnboardingRemoveButton } from '@/components/onboarding/admin-remove-button'
import { OnboardingScriptPanel } from '@/components/onboarding/admin-script-panel'
import {
  affiliationText,
  COMPUTE_TIER_LABELS,
  GENDER_LABELS,
  labelled,
  onboardingAdminCopy,
  RESOURCE_LABELS,
  TOOL_LABELS,
} from '@/components/onboarding/admin-copy'
import {
  onboardingStatusLabel,
  onboardingStatusVariant,
  provisioningVariant,
} from '@/components/onboarding/status'
import { buttonVariants } from '@/components/ui/button'
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import { StatusStamp } from '@/components/ui/stamp'
import { roleLabel } from '@/lib/onboarding'
import { isRoleKey } from '@/lib/rbac'
import { createAdminClient, createClient } from '@/lib/supabase/server'
import { requirePageAccess } from '@/server/auth/guard'
import { loadOnboardingApplication } from '@/server/queries/onboarding'
import { administeredOrgIds } from '@/server/services/org-scope'
import type { Json } from '@/types/database'

export const metadata: Metadata = {
  title: 'Application · Administration',
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function DetailField({
  label,
  children,
  mono = false,
}: {
  label: string
  children: ReactNode
  mono?: boolean
}) {
  return (
    <div>
      <dt className="text-stamp text-ink-400">{label}</dt>
      <dd
        className={
          mono
            ? 'mt-1 font-mono text-[12px] leading-relaxed break-all whitespace-pre-wrap text-ink-600'
            : 'mt-1 text-[13px] leading-relaxed whitespace-pre-wrap text-ink-600'
        }
      >
        {children}
      </dd>
    </div>
  )
}

function dash(value: string | null | undefined): string {
  const trimmed = value?.trim()
  return trimmed && trimmed.length > 0 ? trimmed : '—'
}

function projectLines(value: Json): string {
  if (!Array.isArray(value)) return '—'
  const lines: string[] = []
  for (const entry of value) {
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) continue
    const code = typeof entry.code === 'string' ? entry.code.trim() : ''
    const title = typeof entry.title === 'string' ? entry.title.trim() : ''
    const agency = typeof entry.agency === 'string' ? entry.agency.trim() : ''
    if (!code && !title) continue
    lines.push(
      [code, title, agency ? `(${agency})` : '']
        .filter((part) => part.length > 0)
        .join(' · '),
    )
  }
  return lines.length > 0 ? lines.join('\n') : '—'
}

async function signedFileUrl(path: string | null): Promise<string | null> {
  if (!path) return null
  // The public form stores files in `documents`; older imports may use
  // `avatars`. Try both rather than guessing from the extension.
  const admin = createAdminClient()
  for (const bucket of ['documents', 'avatars'] as const) {
    const { data, error } = await admin.storage.from(bucket).createSignedUrl(path, 600)
    if (!error && data?.signedUrl) return data.signedUrl
  }
  return null
}

export default async function AdminOnboardingApplicationPage({
  params,
}: {
  params: Promise<{ id: string }>
}) {
  const session = await requirePageAccess('/admin/onboarding')
  const { id } = await params

  if (!UUID_PATTERN.test(id)) notFound()

  const copy = onboardingAdminCopy.detail
  const supabase = await createClient()

  // The detail read uses the service-role client, so it must narrow by the orgs
  // this actor administers; RLS is not in the path. A platform super-admin
  // stays org-less and sees every application.
  const administered = administeredOrgIds(session.orgs)
  const { row } = await loadOnboardingApplication(id, {
    orgIds: session.isSuperAdmin
      ? undefined
      : administered.length > 0
        ? administered
        : undefined,
  })

  if (!row) notFound()

  const personIds = [
    row.guide_id,
    row.co_guide_id,
    row.ta_guide_id,
    row.decided_by,
    row.created_user_id,
  ].filter((value): value is string => Boolean(value))

  const [{ data: provisioning }, { data: people }] = await Promise.all([
    supabase
      .from('server_provisioning')
      .select('linux_username, status, compute_tier, script, applied_at')
      .eq('application_id', row.id)
      .maybeSingle(),
    personIds.length > 0
      ? supabase
          .from('profiles')
          .select('id, full_name, email, ta_guide_id')
          .in('id', [...new Set(personIds)])
      : Promise.resolve({
          data: [] as Array<{
            id: string
            full_name: string
            email: string
            ta_guide_id: string | null
          }>,
        }),
  ])

  const personById = new Map((people ?? []).map((person) => [person.id, person]))
  const guide = row.guide_id ? personById.get(row.guide_id) : undefined
  const coGuide = row.co_guide_id ? personById.get(row.co_guide_id) : undefined
  const taGuide = row.ta_guide_id ? personById.get(row.ta_guide_id) : undefined
  const decider = row.decided_by ? personById.get(row.decided_by) : undefined
  const createdUser = row.created_user_id
    ? personById.get(row.created_user_id)
    : undefined

  const [photoUrl, idCardUrl] = await Promise.all([
    signedFileUrl(row.photo_path),
    signedFileUrl(row.id_card_path),
  ])

  const isFaculty = row.role_key === 'prof'
  const ready =
    row.status === 'office_review' &&
    row.office_decision === null &&
    row.email_verified_at !== null
  // A released or expired row is closed even though it carries no office
  // decision; without this the page told the office to wait for a decision that
  // could never arrive (M13).
  const closedByStatus =
    row.status === 'rejected' || row.status === 'withdrawn' || row.status === 'expired'
  const decided = row.office_decision !== null || closedByStatus
  const decisionLabel =
    row.office_decision === 'approved'
      ? 'Approved'
      : row.office_decision === 'rejected'
        ? 'Rejected'
        : onboardingStatusLabel(row.status)
  const decisionVariant = row.office_decision === 'approved' ? 'approved' : 'rejected'

  // The action enforces this too; showing it here avoids an approval the
  // viewer's rank cannot complete.
  const canApproveRole =
    isRoleKey(row.role_key) &&
    (row.role_key === 'super_admin'
      ? session.roles.includes('super_admin')
      : canCreateRole(session.roles, row.role_key))
  const approveBlockedReason = canApproveRole
    ? undefined
    : `Your role cannot approve a ${roleLabel(row.role_key)} application. A chairperson or super admin must decide this one.`

  return (
    <div className="space-y-7">
      <div>
        <Link
          href="/admin/onboarding"
          className="inline-flex items-center gap-1.5 rounded-xs text-[12px] font-medium text-ink-500 transition-colors duration-150 hover:text-ink"
        >
          <ArrowLeft aria-hidden="true" strokeWidth={1.75} className="size-3.5" />
          {copy.back}
        </Link>

        <div className="mt-3 flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0">
            <p className="font-mono text-[11px] tracking-wide text-ink-400">
              {copy.eyebrow}
            </p>
            <h1 className="mt-1 font-display text-3xl leading-tight text-ink">
              {row.full_name}
            </h1>
            <p className="mt-1 font-mono text-[12px] text-ink-500">
              {row.ref ?? row.id.slice(0, 8)} · {roleLabel(row.role_key)}
            </p>

            <div className="mt-3 flex flex-wrap items-center gap-1.5">
              <StatusStamp variant={onboardingStatusVariant(row.status)}>
                {onboardingStatusLabel(row.status)}
              </StatusStamp>
              <StatusStamp variant={row.email_verified_at ? 'approved' : 'pending'}>
                {row.email_verified_at
                  ? copy.emailVerified
                  : copy.emailVerified + ': pending'}
              </StatusStamp>
              {row.guide_id ? (
                <StatusStamp variant={row.guide_approved_at ? 'approved' : 'pending'}>
                  {row.guide_approved_at ? copy.guideApproved : copy.guide + ': pending'}
                </StatusStamp>
              ) : null}
              {decided ? (
                <StatusStamp variant={decisionVariant}>{decisionLabel}</StatusStamp>
              ) : null}
            </div>
          </div>

          <a
            href="/api/export/onboarding"
            className={buttonVariants({ variant: 'outline', size: 'sm' })}
          >
            <Download aria-hidden="true" strokeWidth={1.75} className="size-3.5" />
            Download Excel
          </a>
        </div>
      </div>

      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_21rem]">
        <div className="space-y-5">
          <Card>
            <CardHeader>
              <CardTitle>{copy.identity}</CardTitle>
            </CardHeader>
            <CardContent>
              <dl className="grid gap-x-6 gap-y-4 sm:grid-cols-2">
                <DetailField label={copy.fullName}>{row.full_name}</DetailField>
                <DetailField label={copy.ref} mono>
                  {row.ref ?? '—'}
                </DetailField>
                <DetailField label={copy.instituteEmail} mono>
                  {row.institute_email}
                </DetailField>
                <DetailField label={copy.personalEmail} mono>
                  {row.personal_email}
                </DetailField>
                <DetailField label={copy.phone} mono>
                  {row.phone}
                </DetailField>
                <DetailField label={copy.role}>{roleLabel(row.role_key)}</DetailField>
                <DetailField label={copy.affiliation}>
                  {affiliationText(row.affiliation, row.affiliation_other)}
                </DetailField>
                <DetailField label={copy.createdAt}>
                  {formatDateTime(row.created_at)}
                </DetailField>
              </dl>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>{copy.roleBranch}</CardTitle>
              <CardDescription>
                {isFaculty
                  ? 'Faculty appointment and research group.'
                  : 'Scholar or staff placement.'}
              </CardDescription>
            </CardHeader>
            <CardContent>
              {isFaculty ? (
                <dl className="grid gap-x-6 gap-y-4 sm:grid-cols-2">
                  <DetailField label={copy.employeeId} mono>
                    {dash(row.employee_id)}
                  </DetailField>
                  <DetailField label={copy.academicRank}>
                    {dash(row.academic_rank)}
                  </DetailField>
                  <DetailField label={copy.groupName}>{dash(row.group_name)}</DetailField>
                  <DetailField label={copy.groupCode} mono>
                    {dash(row.group_code)}
                  </DetailField>
                  <DetailField label={copy.researchDomains}>
                    {row.research_domains.length > 0
                      ? row.research_domains.join(', ')
                      : '—'}
                  </DetailField>
                  <DetailField label={copy.officeLocation}>
                    {dash(row.office_location)}
                  </DetailField>
                  <DetailField label={copy.webpage} mono>
                    {dash(row.webpage)}
                  </DetailField>
                  <DetailField label={copy.orcid} mono>
                    {dash(row.orcid)}
                  </DetailField>
                  <DetailField label={copy.googleScholar} mono>
                    {dash(row.google_scholar)}
                  </DetailField>
                  <DetailField label={copy.groupAdmin}>
                    {row.group_admin ? 'Yes' : 'No'}
                  </DetailField>
                  <DetailField label={copy.projects}>
                    {projectLines(row.projects)}
                  </DetailField>
                </dl>
              ) : (
                <dl className="grid gap-x-6 gap-y-4 sm:grid-cols-2">
                  <DetailField label={copy.rollNumber} mono>
                    {dash(row.roll_number)}
                  </DetailField>
                  <DetailField label={copy.joinedOn}>
                    {formatDay(row.joined_on)}
                  </DetailField>
                  <DetailField label={copy.tenureEnd}>
                    {formatDay(row.tenure_end)}
                  </DetailField>
                  <DetailField label={copy.fundingSource}>
                    {dash(row.funding_source)}
                  </DetailField>
                  <DetailField label={copy.priorInstitution}>
                    {dash(row.prior_institution)}
                  </DetailField>
                  <DetailField label={copy.highestDegree}>
                    {dash(row.highest_degree)}
                  </DetailField>
                  <DetailField label={copy.orcid} mono>
                    {dash(row.orcid)}
                  </DetailField>
                  <DetailField label={copy.googleScholar} mono>
                    {dash(row.google_scholar)}
                  </DetailField>
                  <DetailField label={copy.guide}>
                    {guide ? `${guide.full_name} (${guide.email})` : '—'}
                  </DetailField>
                  <DetailField label={copy.coGuide}>
                    {coGuide ? `${coGuide.full_name} (${coGuide.email})` : '—'}
                  </DetailField>
                  <DetailField label={copy.taGuide}>
                    {taGuide ? `${taGuide.full_name} (${taGuide.email})` : '—'}
                  </DetailField>
                  <DetailField label={copy.project} mono>
                    {dash(row.project_id)}
                  </DetailField>
                  <DetailField label={copy.groupCode} mono>
                    {dash(row.group_code)}
                  </DetailField>
                  <DetailField label={copy.groupAdmin}>
                    {row.group_admin ? 'Yes' : 'No'}
                  </DetailField>
                </dl>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>{copy.personal}</CardTitle>
            </CardHeader>
            <CardContent>
              <dl className="grid gap-x-6 gap-y-4 sm:grid-cols-2">
                <DetailField label={copy.dateOfBirth}>
                  {formatDay(row.date_of_birth)}
                </DetailField>
                <DetailField label={copy.gender}>
                  {labelled(GENDER_LABELS, row.gender)}
                </DetailField>
                <DetailField label={copy.bloodGroup}>{dash(row.blood_group)}</DetailField>
                <DetailField label={copy.residence}>
                  {dash(row.current_residence)}
                </DetailField>
                <DetailField label={copy.emergencyName}>
                  {dash(row.emergency_name)}
                </DetailField>
                <DetailField label={copy.emergencyRelation}>
                  {dash(row.emergency_relation)}
                </DetailField>
                <DetailField label={copy.emergencyPhone} mono>
                  {dash(row.emergency_phone)}
                </DetailField>
              </dl>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>{copy.resources}</CardTitle>
            </CardHeader>
            <CardContent>
              <dl className="grid gap-x-6 gap-y-4 sm:grid-cols-2">
                <DetailField label={copy.requestedResources}>
                  {row.requested_resources.length > 0
                    ? row.requested_resources
                        .map((resource) => labelled(RESOURCE_LABELS, resource))
                        .join(', ')
                    : '—'}
                </DetailField>
                <DetailField label={copy.computeTier}>
                  {labelled(COMPUTE_TIER_LABELS, row.compute_tier)}
                </DetailField>
                <DetailField label={copy.linuxUsername} mono>
                  {dash(row.linux_username)}
                </DetailField>
                <DetailField label={copy.labDesk}>{dash(row.lab_desk)}</DetailField>
                <DetailField label={copy.tools}>
                  {row.tools.length > 0
                    ? row.tools.map((tool) => labelled(TOOL_LABELS, tool)).join(', ')
                    : '—'}
                </DetailField>
                <DetailField label={copy.softwareOther}>
                  {dash(row.software_other)}
                </DetailField>
                <DetailField label={copy.sshPublicKey} mono>
                  {dash(row.ssh_public_key)}
                </DetailField>
              </dl>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>{copy.files}</CardTitle>
            </CardHeader>
            <CardContent>
              <dl className="grid gap-x-6 gap-y-4 sm:grid-cols-2">
                <DetailField label={copy.photo}>
                  {photoUrl ? (
                    <a
                      href={photoUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="text-ink underline decoration-gold underline-offset-4"
                    >
                      {copy.openFile}
                    </a>
                  ) : (
                    copy.noFile
                  )}
                </DetailField>
                <DetailField label={copy.idCard}>
                  {idCardUrl ? (
                    <a
                      href={idCardUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="text-ink underline decoration-gold underline-offset-4"
                    >
                      {copy.openFile}
                    </a>
                  ) : (
                    copy.noFile
                  )}
                </DetailField>
              </dl>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>{copy.declarations}</CardTitle>
            </CardHeader>
            <CardContent>
              <dl className="grid gap-x-6 gap-y-4 sm:grid-cols-2">
                <DetailField label={copy.safety}>
                  <StatusStamp variant={row.safety_accepted ? 'approved' : 'neutral'}>
                    {row.safety_accepted ? copy.accepted : copy.notAccepted}
                  </StatusStamp>
                </DetailField>
                <DetailField label={copy.dataPolicy}>
                  <StatusStamp
                    variant={row.data_policy_accepted ? 'approved' : 'neutral'}
                  >
                    {row.data_policy_accepted ? copy.accepted : copy.notAccepted}
                  </StatusStamp>
                </DetailField>
              </dl>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>{copy.verification}</CardTitle>
            </CardHeader>
            <CardContent>
              <dl className="grid gap-x-6 gap-y-4 sm:grid-cols-2">
                <DetailField label={copy.emailVerified}>
                  {row.email_verified_at ? formatDateTime(row.email_verified_at) : '—'}
                </DetailField>
                <DetailField label={copy.guideApproved}>
                  {row.guide_approved_at ? formatDateTime(row.guide_approved_at) : '—'}
                </DetailField>
                <DetailField label={copy.guideLink}>
                  {row.guide_token
                    ? row.guide_token_expires_at
                      ? `Valid until ${formatDateTime(row.guide_token_expires_at)}`
                      : 'Issued without an expiry; resend to renew'
                    : '—'}
                </DetailField>
                <DetailField label={copy.guideNote}>{dash(row.guide_note)}</DetailField>
                <DetailField label={copy.provisioningStatus}>
                  <StatusStamp variant={provisioningVariant(row.provisioning_status)}>
                    {row.provisioning_status}
                  </StatusStamp>
                </DetailField>
                <DetailField label={copy.createdUser} mono>
                  {createdUser ? createdUser.email : '—'}
                </DetailField>
                <DetailField label={copy.createdAt}>
                  {formatDateTime(row.created_at)}
                </DetailField>
              </dl>
            </CardContent>
          </Card>

          {provisioning?.script ? (
            <Card>
              <CardHeader>
                <CardTitle>{onboardingAdminCopy.script.title}</CardTitle>
                <CardDescription>
                  {onboardingAdminCopy.script.description}
                </CardDescription>
              </CardHeader>
              <CardContent>
                <OnboardingScriptPanel
                  script={provisioning.script}
                  reference={row.ref ?? row.id.slice(0, 8)}
                />
              </CardContent>
            </Card>
          ) : null}
        </div>

        <div className="space-y-5">
          <Card>
            <CardHeader>
              <CardTitle>{copy.decision}</CardTitle>
              <CardDescription>
                {decided
                  ? onboardingAdminCopy.decision.finalised
                  : ready
                    ? onboardingAdminCopy.decision.approveDescription
                    : onboardingAdminCopy.decision.notReady}
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              {decided ? (
                <dl className="space-y-3">
                  <DetailField label={copy.officeDecision}>
                    <StatusStamp variant={decisionVariant}>{decisionLabel}</StatusStamp>
                  </DetailField>
                  <DetailField label={copy.officeNote}>
                    {dash(row.office_note)}
                  </DetailField>
                  <DetailField label={copy.decidedBy}>
                    {decider ? decider.full_name : '—'}
                  </DetailField>
                  <DetailField label={copy.decidedAt}>
                    {row.decided_at ? formatDateTime(row.decided_at) : '—'}
                  </DetailField>
                </dl>
              ) : ready ? (
                <OnboardingDecisionForm
                  applicationId={row.id}
                  canApprove={canApproveRole}
                  approveBlockedReason={approveBlockedReason}
                />
              ) : (
                <p className="text-[12px] leading-relaxed text-ink-500">
                  The application moves here once the applicant verifies their email and
                  the guide approves.
                </p>
              )}
            </CardContent>
          </Card>

          {row.status === 'guide_pending' && row.office_decision === null ? (
            <Card>
              <CardHeader>
                <CardTitle>{onboardingAdminCopy.resend.title}</CardTitle>
              </CardHeader>
              <CardContent>
                <OnboardingGuideResend
                  applicationId={row.id}
                  hasGuide={row.guide_id !== null}
                />
              </CardContent>
            </Card>
          ) : null}

          {row.status === 'email_verification' || row.status === 'approved' ? (
            <Card>
              <CardHeader>
                <CardTitle>Resend applicant email</CardTitle>
                <CardDescription>
                  {row.status === 'email_verification'
                    ? 'Send a fresh six-digit verification code.'
                    : 'Send a fresh single-use link to set the password. The account password is unchanged until the link is used.'}
                </CardDescription>
              </CardHeader>
              <CardContent>
                <OnboardingEmailResend
                  applicationId={row.id}
                  label={
                    row.status === 'email_verification'
                      ? 'Resend verification code'
                      : 'Resend sign-in link'
                  }
                  description={
                    row.status === 'email_verification'
                      ? `Goes to ${row.institute_email}. The previous code is replaced.`
                      : `Goes to ${row.institute_email}. Use this if the welcome mail is pending or missing.`
                  }
                />
                {row.status === 'email_verification' ? (
                  <div className="mt-5 border-t border-line pt-4">
                    <OnboardingMarkVerified applicationId={row.id} />
                  </div>
                ) : null}
              </CardContent>
            </Card>
          ) : null}

          <OnboardingReleasePanel
            applicationId={row.id}
            reference={row.ref ?? row.id.slice(0, 8)}
            status={row.status}
          />

          {session.roles.includes('super_admin') ? (
            <Card>
              <CardHeader>
                <CardTitle>{onboardingAdminCopy.remove.title}</CardTitle>
                <CardDescription>
                  {onboardingAdminCopy.remove.description}
                </CardDescription>
              </CardHeader>
              <CardContent>
                <OnboardingRemoveButton
                  applicationId={row.id}
                  reference={row.ref ?? row.id.slice(0, 8)}
                />
              </CardContent>
            </Card>
          ) : null}
        </div>
      </div>
    </div>
  )
}
