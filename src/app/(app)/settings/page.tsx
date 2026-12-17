import type { Metadata } from 'next'
import type { ReactNode } from 'react'
import Link from 'next/link'
import { ArrowUpRight } from 'lucide-react'

import { buttonVariants } from '@/components/ui/button'
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import { StatusStamp } from '@/components/ui/stamp'
import { ChangePasswordForm } from '@/components/auth/change-password-form'
import { AvatarForm } from '@/components/profile/avatar-form'
import { SETTINGS_COPY } from '@/components/profile/copy'
import { NotificationPreferencesForm } from '@/components/notifications/notification-preferences-form'
import { avatarPublicUrl } from '@/lib/avatar'
import { env } from '@/lib/env'
import { requirePageAccess } from '@/server/auth/guard'
import { readOwnAvatarPath, signOutEverywhereAction } from '@/server/actions/profile'
import { readNotificationPreferences } from '@/server/actions/notifications'

export const metadata: Metadata = { title: 'Settings' }

function SettingRow({
  label,
  hint,
  children,
}: {
  label: string
  hint?: string
  children: ReactNode
}) {
  return (
    <div className="flex flex-col gap-2 px-5 py-4 sm:flex-row sm:items-center sm:justify-between sm:gap-6">
      <div className="min-w-0">
        <p className="text-[13px] font-medium text-ink">{label}</p>
        {hint ? (
          <p className="mt-0.5 text-[12px] leading-relaxed text-ink-400">{hint}</p>
        ) : null}
      </div>
      <div className="min-w-0 shrink-0 sm:text-right">{children}</div>
    </div>
  )
}

export default async function SettingsPage() {
  const session = await requirePageAccess('/settings')
  const [preferences, avatarPath] = await Promise.all([
    readNotificationPreferences(),
    readOwnAvatarPath(),
  ])
  const avatarUrl = avatarPublicUrl(env.supabaseUrl, avatarPath) ?? null

  return (
    <div className="space-y-7">
      <header className="border-b border-line pb-6">
        <p className="text-stamp text-gold-700">{SETTINGS_COPY.eyebrow}</p>
        <div className="mt-2 flex flex-wrap items-baseline justify-between gap-x-6 gap-y-2">
          <h1 className="font-display text-3xl leading-tight text-ink">
            {SETTINGS_COPY.title}
          </h1>
          <Link
            href="/profile"
            className="inline-flex items-center gap-1 rounded-xs text-[12px] font-medium text-ink-500 transition-colors duration-150 hover:text-ink"
          >
            {SETTINGS_COPY.profileLink}
            <ArrowUpRight aria-hidden="true" strokeWidth={1.75} className="size-3.5" />
          </Link>
        </div>
        <p className="mt-1.5 max-w-xl text-[13px] leading-relaxed text-ink-500">
          {SETTINGS_COPY.intro}
        </p>
      </header>

      <div className="grid gap-6 xl:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)] xl:items-start">
        <Card className="xl:col-span-2">
          <CardHeader>
            <CardTitle>{SETTINGS_COPY.photoTitle}</CardTitle>
            <CardDescription>{SETTINGS_COPY.photoHint}</CardDescription>
          </CardHeader>
          <CardContent>
            <AvatarForm
              fullName={session.displayName}
              avatarUrl={avatarUrl}
              canEdit={session.status === 'active'}
            />
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>{SETTINGS_COPY.securityTitle}</CardTitle>
          </CardHeader>

          <CardContent className="divide-y divide-line p-0">
            <SettingRow label={SETTINGS_COPY.email}>
              <span className="break-all font-mono text-[12px] text-ink-500">
                {session.email}
              </span>
            </SettingRow>

            <SettingRow label={SETTINGS_COPY.role}>
              <span className="text-[13px] text-ink">{session.roleLabel}</span>
            </SettingRow>

            <SettingRow label={SETTINGS_COPY.org}>
              <span className="text-[13px] text-ink">
                {session.orgName ?? SETTINGS_COPY.orgNone}
              </span>
            </SettingRow>

            {session.orgs.length > 0 ? (
              // The seat is the authority, not the portal role (audit 01 H2).
              // Showing both stops a transferred-out holder from reading their
              // lingering `office` role as if it still carried the seat.
              <SettingRow label={SETTINGS_COPY.seat} hint={SETTINGS_COPY.seatHint}>
                <span className="inline-flex flex-wrap items-center justify-end gap-2">
                  <StatusStamp variant={session.isOrgOffice ? 'approved' : 'neutral'}>
                    {`${SETTINGS_COPY.seatOffice} · ${
                      session.isOrgOffice ? SETTINGS_COPY.seatHeld : SETTINGS_COPY.seatNotHeld
                    }`}
                  </StatusStamp>
                  <StatusStamp variant={session.isOrgChair ? 'approved' : 'neutral'}>
                    {`${SETTINGS_COPY.seatChair} · ${
                      session.isOrgChair ? SETTINGS_COPY.seatHeld : SETTINGS_COPY.seatNotHeld
                    }`}
                  </StatusStamp>
                </span>
              </SettingRow>
            ) : null}

            <SettingRow label={SETTINGS_COPY.password} hint={SETTINGS_COPY.passwordHint}>
              <div className="flex flex-col items-start gap-2">
                <ChangePasswordForm />
                <Link
                  href="/forgot-password"
                  className="rounded-xs text-[12px] text-ink-500 underline decoration-line underline-offset-4 transition-colors duration-150 hover:text-ink"
                >
                  Forgot your password?
                </Link>
              </div>
            </SettingRow>

            <SettingRow
              label={SETTINGS_COPY.mfa}
              hint={session.mfaRequired ? SETTINGS_COPY.mfaRequiredHint : undefined}
            >
              <span className="inline-flex flex-wrap items-center gap-2">
                <StatusStamp
                  variant={
                    session.mfaEnrolled
                      ? 'approved'
                      : session.mfaRequired
                        ? 'pending'
                        : 'neutral'
                  }
                >
                  {session.mfaEnrolled
                    ? SETTINGS_COPY.mfaOn
                    : session.mfaRequired
                      ? SETTINGS_COPY.mfaRequired
                      : SETTINGS_COPY.mfaOff}
                </StatusStamp>
                <Link
                  href="/mfa"
                  className="rounded-xs text-[12px] text-ink-500 underline decoration-line underline-offset-4 transition-colors duration-150 hover:text-ink"
                >
                  {SETTINGS_COPY.mfaLink}
                </Link>
              </span>
            </SettingRow>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>{SETTINGS_COPY.sessionsTitle}</CardTitle>
            <CardDescription>{SETTINGS_COPY.sessionsHint}</CardDescription>
          </CardHeader>

          <CardContent className="space-y-3">
            <form action={signOutEverywhereAction}>
              <button
                type="submit"
                className={buttonVariants({ variant: 'danger', size: 'sm' })}
              >
                {SETTINGS_COPY.signOutEverywhere}
              </button>
            </form>
            <p className="text-[11px] text-ink-400">{SETTINGS_COPY.signOutNote}</p>
          </CardContent>
        </Card>

        <div id="notifications" className="xl:col-span-2">
          <NotificationPreferencesForm
            initial={preferences}
            canEdit={session.status === 'active'}
          />
        </div>
      </div>
    </div>
  )
}
