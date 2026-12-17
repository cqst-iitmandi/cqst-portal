import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { ArrowLeft } from 'lucide-react'

import {
  ANNOUNCEMENT_STATUS_LABELS,
  announcementError,
  announcementKindLabel,
  audienceLabel,
  presetFromTarget,
} from '@/components/announcements/copy'
import { announcementDate } from '@/components/announcements/format'
import { buttonVariants } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { StatusStamp, type StampVariant } from '@/components/ui/stamp'
import { orgBranding } from '@/lib/branding'
import { PLATFORM_CHANGELOG_AUTHOR } from '@/lib/changelog'
import { createClient } from '@/lib/supabase/server'
import { hasAnyRole, requirePageAccess } from '@/server/auth/guard'
import { archiveAnnouncement, publishAnnouncement } from '@/server/actions/announcements'

export const metadata: Metadata = { title: 'Announcement' }

const OVERSEERS = ['chair', 'super_admin'] as const
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function statusVariant(status: string): StampVariant {
  if (status === 'published') return 'approved'
  if (status === 'archived') return 'rejected'
  if (status === 'scheduled') return 'info'
  return 'neutral'
}

/** The body is plain text: blank lines break paragraphs, single ones do not. */
function paragraphs(body: string): string[] {
  return body
    .split(/\n{2,}/)
    .map((part) => part.trim())
    .filter((part) => part.length > 0)
}

export default async function AnnouncementDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>
  searchParams: Promise<{ error?: string }>
}) {
  const session = await requirePageAccess('/announcements')
  const [{ id }, { error }] = await Promise.all([params, searchParams])
  const org = orgBranding({ code: session.orgCode, name: session.orgName })

  if (!UUID.test(id)) notFound()

  const supabase = await createClient()
  const { data: announcement } = await supabase
    .from('announcements')
    .select(
      'id, title, body_md, kind, audience, pinned, status, published_at, expires_at, created_by',
    )
    .eq('id', id)
    .maybeSingle()

  if (!announcement) notFound()

  const [{ data: author }, { data: targets }] = await Promise.all([
    supabase
      .from('directory')
      .select('id, full_name')
      .eq('id', announcement.created_by)
      .maybeSingle(),
    supabase
      .from('announcement_targets')
      .select('target_type, target_value')
      .eq('announcement_id', announcement.id),
  ])

  const roleTarget =
    targets?.find((target) => target.target_type === 'role')?.target_value ?? null
  const audience = audienceLabel(announcement.audience, presetFromTarget(roleTarget))
  const authorLabel =
    announcement.kind === 'changelog'
      ? PLATFORM_CHANGELOG_AUTHOR
      : (author?.full_name ?? `${org.shortName} office`)

  const canManage =
    announcement.created_by === session.id || hasAnyRole(session.roles, OVERSEERS)

  const banner = announcementError(error)
  const body = paragraphs(announcement.body_md)

  return (
    <div className="space-y-7">
      <div>
        <Link
          href="/announcements"
          className="inline-flex items-center gap-1.5 rounded-xs text-[12px] font-medium text-ink-500 transition-colors duration-150 hover:text-ink"
        >
          <ArrowLeft aria-hidden="true" strokeWidth={1.75} className="size-3.5" />
          Announcements
        </Link>

        <div className="mt-3 flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0">
            <p className="text-stamp text-gold-700">
              {announcementKindLabel(announcement.kind)}
            </p>
            <h1 className="mt-2 font-display text-3xl leading-tight text-ink">
              {announcement.title}
            </h1>
            <p className="mt-1.5 text-[12px] text-ink-500">
              {authorLabel} ·{' '}
              {announcement.published_at
                ? announcementDate(announcement.published_at)
                : 'Not published'}{' '}
              · {audience}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {announcement.pinned ? (
              <StatusStamp variant="pending">Pinned</StatusStamp>
            ) : null}
            <StatusStamp variant={statusVariant(announcement.status)}>
              {ANNOUNCEMENT_STATUS_LABELS[announcement.status] ?? announcement.status}
            </StatusStamp>
          </div>
        </div>
      </div>

      {banner ? (
        <div
          role="alert"
          className="border-l-2 border-warning bg-warning-soft/50 px-4 py-3 text-[12px] leading-relaxed text-warning"
        >
          {banner}
        </div>
      ) : null}

      <div className="grid gap-6 lg:grid-cols-12">
        <div className="lg:col-span-8">
          <Card>
            <CardContent className="space-y-3">
              {body.length > 0 ? (
                body.map((part, index) => (
                  <p
                    key={index}
                    className="text-[14px] leading-relaxed whitespace-pre-line text-ink-600"
                  >
                    {part}
                  </p>
                ))
              ) : (
                <p className="text-[13px] text-ink-400">
                  This announcement has no body text.
                </p>
              )}
            </CardContent>
          </Card>
        </div>

        <div className="space-y-6 lg:col-span-4">
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Record</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              <div>
                <p className="text-stamp text-ink-400">Author</p>
                <p className="mt-1 text-[12px] text-ink-600">{authorLabel}</p>
              </div>
              <div>
                <p className="text-stamp text-ink-400">Published</p>
                <p className="mt-1 text-[12px] text-ink-600">
                  {announcement.published_at
                    ? announcementDate(announcement.published_at)
                    : 'Not published'}
                </p>
              </div>
              {announcement.expires_at ? (
                <div>
                  <p className="text-stamp text-ink-400">Expires</p>
                  <p className="mt-1 text-[12px] text-ink-600">
                    {announcementDate(announcement.expires_at)}
                  </p>
                </div>
              ) : null}
              <div>
                <p className="text-stamp text-ink-400">Audience</p>
                <p className="mt-1 text-[12px] text-ink-600">{audience}</p>
              </div>
            </CardContent>
          </Card>

          {canManage ? (
            <Card>
              <CardHeader>
                <CardTitle className="text-base">Manage</CardTitle>
              </CardHeader>
              <CardContent className="flex flex-wrap items-center gap-2">
                {announcement.status !== 'published' ? (
                  <form action={publishAnnouncement}>
                    <input type="hidden" name="id" value={announcement.id} />
                    <button
                      type="submit"
                      className={buttonVariants({ variant: 'primary', size: 'sm' })}
                    >
                      Publish
                    </button>
                  </form>
                ) : null}

                {announcement.status !== 'archived' ? (
                  <form action={archiveAnnouncement}>
                    <input type="hidden" name="id" value={announcement.id} />
                    <button
                      type="submit"
                      className={buttonVariants({ variant: 'outline', size: 'sm' })}
                    >
                      Archive
                    </button>
                  </form>
                ) : null}

                <p className="w-full text-[11px] leading-relaxed text-ink-400">
                  Archiving withdraws the item from the list without deleting it.
                </p>
              </CardContent>
            </Card>
          ) : null}
        </div>
      </div>
    </div>
  )
}
