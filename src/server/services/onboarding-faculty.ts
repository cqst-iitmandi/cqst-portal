import 'server-only'

import { env } from '@/lib/env'
import { escapeHtml } from '@/lib/escape-html'
import { roleLabel } from '@/lib/onboarding'
import { createAdminClient } from '@/lib/supabase/server'
import { getEmailProvider } from '@/server/email'
import { normalizeActionLink } from '@/server/email/action-link'
import { brandedEmail } from '@/server/email/brand'
import { portalAccessText } from '@/server/email/access-hint'
import { encryptField } from '@/lib/secure-fields'
import { copyPhotoToAvatars } from '@/server/services/onboarding-photo'
import { generateTemporaryPassword } from '@/server/services/temp-password'

/**
 * Faculty fast path.
 *
 * A professor whose application carries an @iitmandi.ac.in address is created
 * immediately: the public form only accepts the two IIT Mandi institute
 * domains, so the address itself is the verification. The office still checks
 * the roster in the normal flow; this path only removes the dead end where no
 * professor exists to approve anyone. The account is created with a temporary
 * password and an email that tells the person to change it after the first
 * sign-in.
 *
 * Returns false on any failure; the caller leaves the application in the
 * office queue so a person can finish it.
 */
export async function autoApproveProjectStaffApplication(
  applicationId: string,
): Promise<boolean> {
  const admin = createAdminClient()
  const { data: row } = await admin
    .from('onboarding_applications')
    .select('*')
    .eq('id', applicationId)
    .maybeSingle()

  if (!row) return false
  if (row.role_key !== 'project_staff' || row.status !== 'office_review') return false
  if (!row.email_verified_at || row.created_user_id) return false
  if (!row.institute_email.toLowerCase().endsWith('@projects.iitmandi.ac.in')) return false

  const temporaryPassword = generateTemporaryPassword()
  const created = await admin.auth.admin.createUser({
    email: row.institute_email,
    email_confirm: true,
    password: temporaryPassword,
    user_metadata: { full_name: row.full_name },
  })
  if (created.error || !created.data.user) return false

  const userId = created.data.user.id
  let orgMembershipAdded = false

  try {
    const now = new Date().toISOString()
    const today = now.slice(0, 10)
    let orgId = row.org_id
    if (!orgId) {
      const { data: unit } = await admin
        .from('org_units')
        .select('id')
        .eq('code', 'CQST')
        .maybeSingle()
      orgId = unit?.id ?? null
    }
    if (!orgId) throw new Error('CQST org is missing')

    const emergency =
      row.emergency_name || row.emergency_relation || row.emergency_phone
        ? encryptField(
            JSON.stringify({
              name: row.emergency_name,
              relation: row.emergency_relation,
              phone: row.emergency_phone,
            }),
          )
        : null

    const { error: profileError } = await admin.from('profiles').insert({
      id: userId,
      email: row.institute_email,
      full_name: row.full_name,
      display_name: row.full_name,
      personal_email: row.personal_email,
      phone_enc: encryptField(row.phone),
      address_enc: row.current_residence ? encryptField(row.current_residence) : null,
      emergency_contact_enc: emergency,
      role_title: roleLabel(row.role_key),
      department: 'CQST',
      affiliation: row.affiliation,
      affiliation_other: row.affiliation_other,
      org_id: orgId,
      roll_number: row.roll_number,
      employee_id: row.employee_id,
      joined_on: row.joined_on ?? today,
      tenure_end: row.tenure_end,
      funding_source: row.funding_source,
      group_id: row.group_id,
      group_code: row.group_code?.trim().toUpperCase() || null,
      ta_guide_id: row.ta_guide_id ?? row.guide_id,
      date_of_birth: row.date_of_birth,
      gender: row.gender === 'non_binary' ? 'other' : row.gender,
      blood_group: row.blood_group === 'unknown' ? null : row.blood_group,
      current_residence: row.current_residence,
      prior_institution: row.prior_institution,
      highest_degree: row.highest_degree,
      orcid: row.orcid,
      google_scholar: row.google_scholar,
      software_other: row.software_other,
      linux_username: row.linux_username,
      ssh_public_key: row.ssh_public_key,
      compute_tier: row.compute_tier,
      tools: row.tools,
      lab_desk: row.lab_desk,
      photo_path: row.photo_path,
      id_card_path: row.id_card_path,
      status: 'active',
      consent_at: now,
    })
    if (profileError) throw new Error(profileError.message)

    if (row.photo_path) {
      const avatar = await copyPhotoToAvatars(admin, userId, row.photo_path)
      if (avatar.path) {
        await admin.from('profiles').update({ avatar_path: avatar.path }).eq('id', userId)
      }
    }

    const { error: membershipError } = await admin.from('org_memberships').insert({
      org_id: orgId,
      user_id: userId,
      member_type: 'project_staff',
      is_primary: true,
      status: 'active',
      effective_from: today,
    })
    if (membershipError) throw new Error(membershipError.message)
    orgMembershipAdded = true

    const { error: roleError } = await admin.from('user_roles').insert({
      user_id: userId,
      role_key: row.role_key,
      granted_by: null,
    })
    if (roleError) throw new Error(roleError.message)

    if (row.guide_id) {
      const { error: guideError } = await admin
        .from('advisor_assignments')
        .insert({
          student_id: userId,
          advisor_id: row.guide_id,
          is_primary: true,
          effective_from: today,
          status: 'accepted',
          requested_by: row.guide_id,
          created_by: row.guide_id,
          responded_at: now,
        })
      if (guideError && guideError.code !== '23505') {
        throw new Error(guideError.message)
      }
    }

    const { data: updated, error: updateError } = await admin
      .from('onboarding_applications')
      .update({
        status: 'approved',
        office_decision: 'approved',
        office_note:
          'Project-staff application approved by the professor (@projects.iitmandi.ac.in).',
        decided_at: now,
        created_user_id: userId,
        provisioning_status: 'none',
      })
      .eq('id', row.id)
      .eq('status', 'office_review')
      .select('id')
      .maybeSingle()
    if (updateError || !updated) throw new Error('application update failed')

    const ref = row.ref ?? 'CQST application'
    const loginUrl = `${env.appUrl}/login`
    let actionLink: string | null = null
    try {
      const linkData = await admin.auth.admin.generateLink({
        type: 'recovery',
        email: row.institute_email,
        options: { redirectTo: `${env.appUrl}/reset-password` },
      })
      actionLink = linkData.data?.properties?.action_link
        ? normalizeActionLink(linkData.data.properties.action_link)
        : null
    } catch {
      actionLink = null
    }

    const subject = `[${ref}] Your CQST Portal project-staff account`
    const text =
      `Hello ${row.full_name},\n\n` +
      `Your professor approved your onboarding application under ${ref}.\n\n` +
      `Your project-staff account is ready.\n\n` +
      `Email: ${row.institute_email}\n` +
      `Temporary password: ${temporaryPassword}\n\n` +
      `Sign in at ${loginUrl} and change the password in Settings.\n\n` +
      (actionLink
        ? `You can also set your password with this single-use link:\n${actionLink}\n\n`
        : '') +
      portalAccessText()
    const html = brandedEmail(
      `<p>Hello ${escapeHtml(row.full_name)},</p>
       <p>Your professor approved your onboarding application under <strong>${escapeHtml(ref)}</strong>.</p>
       <p>Your project-staff account is ready.</p>
       <p><strong>Email:</strong> ${escapeHtml(row.institute_email)}</p>
       <p><strong>Temporary password:</strong>
         <code style="font-size:16px">${escapeHtml(temporaryPassword)}</code></p>
       <p><a href="${loginUrl}">Sign in</a> and change the password in Settings.</p>
       ${actionLink ? `<p>Or <a href="${actionLink}">set your password with this single-use link</a>.</p>` : ''}`,
      {
        eyebrow: 'Project-staff account approved',
        action: actionLink
          ? { label: 'Set your password', url: actionLink }
          : { label: 'Sign in', url: loginUrl },
      },
    )

    await getEmailProvider()
      .send({
        to: [{ email: row.institute_email, name: row.full_name }],
        subject,
        text,
        html,
      })
      .catch((error) => {
        console.error(
          'project-staff welcome email failed:',
          error instanceof Error ? error.message : error,
        )
      })

    await admin
      .from('audit_log')
      .insert({
        actor_id: row.guide_id,
        actor_role: 'prof',
        action: 'onboarding.auto_approve_project_staff',
        entity_type: 'onboarding_application',
        entity_id: row.id,
        before: null,
        after: { user_id: userId, email: row.institute_email },
      })
      .then(({ error }) => {
        if (error) console.error('project-staff auto-approval audit failed:', error.message)
      })

    return true
  } catch (error) {
    console.error(
      'project-staff auto-approval failed:',
      error instanceof Error ? error.message : error,
    )
    if (orgMembershipAdded) {
      try {
        await admin.from('org_memberships').delete().eq('user_id', userId)
      } catch {
        // Best-effort cleanup before deleting the auth user.
      }
    }
    await admin.auth.admin.deleteUser(userId).catch(() => {})
    return false
  }
}

export async function autoApproveFacultyApplication(
  applicationId: string,
): Promise<boolean> {
  const admin = createAdminClient()
  const { data: row } = await admin
    .from('onboarding_applications')
    .select('*')
    .eq('id', applicationId)
    .maybeSingle()

  if (!row) return false
  if (row.role_key !== 'prof' || row.status !== 'office_review') return false
  if (!row.email_verified_at || row.created_user_id) return false

  const domain = row.institute_email.split('@')[1]?.toLowerCase() ?? ''
  if (domain !== 'iitmandi.ac.in') return false

  const temporaryPassword = generateTemporaryPassword()
  const created = await admin.auth.admin.createUser({
    email: row.institute_email,
    email_confirm: true,
    password: temporaryPassword,
    user_metadata: { full_name: row.full_name },
  })
  if (created.error || !created.data.user) return false

  const userId = created.data.user.id
  let groupId: string | null = null

  try {
    const now = new Date().toISOString()
    const today = now.slice(0, 10)
    let orgId = row.org_id
    if (!orgId) {
      const { data: unit } = await admin
        .from('org_units')
        .select('id')
        .eq('code', 'CQST')
        .maybeSingle()
      orgId = unit?.id ?? null
    }
    if (!orgId) throw new Error('CQST org is missing')

    const groupCode = row.group_code?.trim().toUpperCase() || null

    const { error: profileError } = await admin.from('profiles').upsert(
      {
        id: userId,
        email: row.institute_email,
        full_name: row.full_name,
        display_name: row.full_name,
        personal_email: row.personal_email,
        phone_enc: encryptField(row.phone),
        employee_id: row.employee_id,
        academic_rank: row.academic_rank,
        role_title: 'Professor / Faculty Advisor',
        department: 'CQST',
        affiliation: row.affiliation,
        affiliation_other: row.affiliation_other,
        org_id: orgId,
        research_domains: row.research_domains ?? [],
        office_location: row.office_location,
        webpage: row.webpage,
        group_code: groupCode,
        group_admin: row.group_admin,
        highest_degree: row.highest_degree,
        orcid: row.orcid,
        google_scholar: row.google_scholar,
        software_other: row.software_other,
        photo_path: row.photo_path,
        status: 'active',
        group_id: null,
        consent_at: now,
      },
      { onConflict: 'id' },
    )
    if (profileError) throw new Error(profileError.message)

    if (row.photo_path) {
      const avatar = await copyPhotoToAvatars(admin, userId, row.photo_path)
      if (avatar.path) {
        const { error: avatarError } = await admin
          .from('profiles')
          .update({ avatar_path: avatar.path })
          .eq('id', userId)
        if (avatarError) {
          console.error('faculty avatar update failed:', avatarError.message)
        }
      }
    }

    const { error: membershipError } = await admin.from('org_memberships').insert({
      org_id: orgId,
      user_id: userId,
      member_type: 'faculty',
      is_primary: true,
      status: 'active',
      effective_from: today,
    })
    if (membershipError) throw new Error(membershipError.message)

    const { error: roleError } = await admin.from('user_roles').insert({
      user_id: userId,
      role_key: 'prof',
      granted_by: null,
    })
    if (roleError) throw new Error(roleError.message)

    if (row.group_name?.trim()) {
      const base = row.group_name.trim()
      const candidates: Array<[string, string | null]> = [
        [base, groupCode],
        [`${base} (${userId.slice(0, 8)})`, null],
      ]
      for (const [name, code] of candidates) {
        const { data: group } = await admin
          .from('prof_groups')
          .insert({
            org_id: orgId,
            name,
            code,
            advisor_id: userId,
            description: code ? `Group code ${code}` : null,
          })
          .select('id')
          .single()
        if (group) {
          groupId = group.id
          await admin.from('profiles').update({ group_id: groupId }).eq('id', userId)
          break
        }
      }
    }

    const projects = Array.isArray(row.projects) ? row.projects : []
    for (const entry of projects) {
      if (!entry || typeof entry !== 'object') continue
      const project = entry as { code?: unknown; title?: unknown; agency?: unknown }
      const code = typeof project.code === 'string' ? project.code.trim() : ''
      const title = typeof project.title === 'string' ? project.title.trim() : ''
      if (!code || !title) continue
      const { data: existing } = await admin
        .from('projects')
        .select('id')
        .eq('code', code)
        .eq('org_id', orgId)
        .maybeSingle()
      if (existing) continue
      await admin.from('projects').insert({
        code,
        title,
        agency:
          typeof project.agency === 'string' && project.agency.trim()
            ? project.agency.trim()
            : null,
        pi_id: userId,
        org_id: orgId,
        status: 'active',
      })
    }

    const { data: updated, error: updateError } = await admin
      .from('onboarding_applications')
      .update({
        status: 'approved',
        office_decision: 'approved',
        office_note: 'Faculty auto-approved from an IIT Mandi institute address.',
        decided_at: now,
        created_user_id: userId,
        provisioning_status: 'none',
      })
      .eq('id', row.id)
      .eq('status', 'office_review')
      .select('id')
      .maybeSingle()
    if (updateError || !updated) throw new Error('application update failed')

    const ref = row.ref ?? 'CQST application'
    const loginUrl = `${env.appUrl}/login`
    let actionLink: string | null = null
    try {
      const linkData = await admin.auth.admin.generateLink({
        type: 'recovery',
        email: row.institute_email,
        options: { redirectTo: `${env.appUrl}/reset-password` },
      })
      actionLink = linkData.data?.properties?.action_link
        ? normalizeActionLink(linkData.data.properties.action_link)
        : null
    } catch {
      actionLink = null
    }

    const subject = `[${ref}] Your CQST Portal professor account`
    const text =
      `Hello ${row.full_name},\n\n` +
      `We received your onboarding application under ${ref}.\n\n` +
      `Your professor account is ready.\n\n` +
      `Email: ${row.institute_email}\n` +
      `Temporary password: ${temporaryPassword}\n\n` +
      `Sign in at ${loginUrl} and change the password in Settings.\n\n` +
      (actionLink
        ? `You can also set your password with this single-use link:\n${actionLink}\n\n`
        : '') +
      portalAccessText()
    const html = brandedEmail(
      `<p>Hello ${escapeHtml(row.full_name)},</p>
       <p>We received your onboarding application under <strong>${escapeHtml(ref)}</strong>.</p>
       <p>Your professor account is ready.</p>
       <p><strong>Email:</strong> ${escapeHtml(row.institute_email)}</p>
       <p><strong>Temporary password:</strong>
         <code style="font-size:16px">${escapeHtml(temporaryPassword)}</code></p>
       <p><a href="${loginUrl}">Sign in</a> and change the password in Settings.</p>
       ${actionLink ? `<p>Or <a href="${actionLink}">set your password with this single-use link</a>.</p>` : ''}`,
      {
        eyebrow: 'Faculty account approved',
        action: actionLink
          ? { label: 'Set your password', url: actionLink }
          : { label: 'Sign in', url: loginUrl },
      },
    )

    await getEmailProvider()
      .send({
        to: [{ email: row.institute_email, name: row.full_name }],
        subject,
        text,
        html,
      })
      .catch((error) => {
        console.error('faculty welcome email failed:', error instanceof Error ? error.message : error)
      })

    await admin
      .from('audit_log')
      .insert({
        actor_id: null,
        actor_role: 'system',
        action: 'onboarding.auto_approve_faculty',
        entity_type: 'onboarding_application',
        entity_id: row.id,
        before: null,
        after: { user_id: userId, email: row.institute_email, group_id: groupId },
      })
      .then(({ error }) => {
        if (error) console.error('faculty auto-approval audit failed:', error.message)
      })

    return true
  } catch (error) {
    console.error(
      'faculty auto-approval failed:',
      error instanceof Error ? error.message : error,
    )
    if (groupId) {
      try {
        await admin.from('prof_groups').delete().eq('id', groupId)
      } catch {
        // Best-effort cleanup.
      }
    }
    await admin.auth.admin.deleteUser(userId).catch(() => {})
    return false
  }
}
