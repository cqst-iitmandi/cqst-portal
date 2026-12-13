'use server'

import { redirect } from 'next/navigation'
import { z } from 'zod'

import { env } from '@/lib/env'
import { createAdminClient, createClient } from '@/lib/supabase/server'
import { normalizeActionLink } from '@/server/email/action-link'
import { brandedEmail } from '@/server/email/brand'
import { queueAndSendEmail } from '@/server/email/queue'

/**
 * Authentication actions.
 *
 * Sign-in failures return a neutral message: the same text for an unknown
 * address and a wrong password, so the form cannot be used to discover who has
 * an account. The account state is checked after a successful password check,
 * because at that point the caller has already proven ownership.
 */

const credentialsSchema = z.object({
  email: z.string().trim().toLowerCase().pipe(z.email()),
  password: z.string().min(1),
})

export type SignInResult =
  | { ok: true }
  | { ok: false; message: string }

export async function signInAction(input: {
  email: string
  password: string
}): Promise<SignInResult> {
  const parsed = credentialsSchema.safeParse(input)

  if (!parsed.success) {
    return { ok: false, message: 'Enter a valid email address and password.' }
  }

  const supabase = await createClient()

  const { data, error } = await supabase.auth.signInWithPassword({
    email: parsed.data.email,
    password: parsed.data.password,
  })

  if (error || !data.user) {
    return { ok: false, message: 'Email or password is incorrect.' }
  }

  let { data: profile } = await supabase
    .from('profiles')
    .select('status')
    .eq('id', data.user.id)
    .maybeSingle()

  if (!profile) {
    try {
      const admin = createAdminClient()
      const { data: adminProfile } = await admin
        .from('profiles')
        .select('status')
        .eq('id', data.user.id)
        .maybeSingle()
      profile = adminProfile
    } catch {
      profile = null
    }
  }

  if (!profile) {
    // Auth user without a profile is a provisioning fault, not a user error.
    await supabase.auth.signOut()
    return {
      ok: false,
      message: 'Your account is not fully set up. Contact the CQST office.',
    }
  }

  if (profile.status === 'blocked' || profile.status === 'suspended') {
    await supabase.auth.signOut()
    return {
      ok: false,
      message:
        profile.status === 'blocked'
          ? 'This account is blocked. Contact the CQST office.'
          : 'This account is suspended. Contact the CQST office.',
    }
  }

  if (profile.status === 'on_hold') {
    // Allowed to sign in, but the shell will show the hold banner.
    await supabase
      .from('profiles')
      .update({ last_seen_at: new Date().toISOString() })
      .eq('id', data.user.id)
    redirect('/dashboard?held=1')
  }

  await supabase
    .from('profiles')
    .update({ last_seen_at: new Date().toISOString() })
    .eq('id', data.user.id)

  redirect('/dashboard')
}

export async function signOutAction(): Promise<void> {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()

  // A signed-out browser must stop receiving notifications: erase the endpoints
  // this account registered before the session is revoked (audit 06 M9).
  if (user?.id) {
    const { deletePushSubscriptionsForUser } = await import('@/server/push/send')
    await deletePushSubscriptionsForUser(user.id)
  }

  await supabase.auth.signOut()
  redirect('/login')
}

const emailSchema = z.string().trim().toLowerCase().pipe(z.email())

export type ResetRequestResult = { ok: true } | { ok: false; message: string }

/**
 * Always reports success, whether or not the address exists. The email itself
 * is the only place that reveals an account.
 */
export async function requestPasswordResetAction(
  email: string,
): Promise<ResetRequestResult> {
  const parsed = emailSchema.safeParse(email)
  if (!parsed.success) {
    return { ok: false, message: 'Enter a valid email address.' }
  }

  const appUrl = env.appUrl

  try {
    const admin = createAdminClient()
    const { data, error } = await admin.auth.admin.generateLink({
      type: 'recovery',
      email: parsed.data,
      options: { redirectTo: `${appUrl}/reset-password` },
    })

    const actionLink = data?.properties?.action_link
    if (!error && actionLink) {
      const link = normalizeActionLink(actionLink)
      await queueAndSendEmail({
        to: [{ email: parsed.data }],
        subject: 'Reset your CQST Portal password',
        template: 'password-reset',
        text:
          'A password reset was requested for your CQST Portal account.\n\n' +
          `Choose a new password with this single-use link:\n${link}\n\n` +
          'If you did not ask for this, ignore the message; your password is unchanged.',
        html: brandedEmail(
          `<p>A password reset was requested for your CQST Portal account.</p>
           <p><a href="${link}">Choose a new password</a> with this single-use link.</p>
           <p>If you did not ask for this, ignore the message; your password is unchanged.</p>`,
          { eyebrow: 'Account recovery', action: { label: 'Set a new password', url: link } },
        ),
      })
    }
  } catch {
    // Neutral result whether or not the address exists.
  }

  return { ok: true }
}

export type UpdatePasswordResult = { ok: true } | { ok: false; message: string }

export async function updatePasswordAction(
  password: string,
): Promise<UpdatePasswordResult> {
  if (password.length < 12) {
    return { ok: false, message: 'Use at least 12 characters.' }
  }

  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()

  if (!user) {
    return { ok: false, message: 'Your reset link has expired. Request a new one.' }
  }

  const { error } = await supabase.auth.updateUser({ password })
  if (error) {
    return { ok: false, message: 'Could not update the password. Try again.' }
  }

  redirect('/dashboard')
}
