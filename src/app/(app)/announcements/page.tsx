import type { Metadata } from 'next'
import Link from 'next/link'
import { Megaphone, Plus } from 'lucide-react'

import { AnnouncementRow } from '@/components/announcements/announcement-row'
import { announcementError } from '@/components/announcements/copy'
import { announcementDate } from '@/components/announcements/format'
import { buttonVariants } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { CircuitRule } from '@/components/ui/circuit-rule'
import { EmptyState } from '@/components/ui/empty-state'
import { StatusStamp } from '@/components/ui/stamp'
import { orgBranding } from '@/lib/branding'
import { PLATFORM_CHANGELOG_AUTHOR } from '@/lib/changelog'
import { createClient } from '@/lib/supabase/server'
import { hasAnyRole, requirePageAccess } from '@/server/auth/guard'
import { publishAnnouncement } from '@/server/actions/announcements'
import { pluralise } from '@/lib/utils'

export const metadata: Metadata = { title: 'Announcements' }

const PUBLISHERS = ['prof', 'chair', 'office', 'resources_manager', 'super_admin'] as const

export default async function AnnouncementsPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string }>
}) {
  const session = await requirePageAccess('/announcements')
  const { error } = await searchParams
  const org = orgBranding({ code: session.orgCode, name: session.orgName })

  const canPublish = hasAnyRole(session.roles, PUBLISHERS)
  const banner = announcementError(error)

  const supabase = await createClient()

  // `announcements_select` already hides drafts, future items and expired
  // items from everyone except their author and the office, so the list does
  // not repeat those predicates.
  const { data: published } = await supabase
    .from('announcements')
    .select('id, title, body_md, kind, pinned, published_at, created_by')
    .eq('status', 'published')
    .order('pinned', { ascending: false })
    .order('published_at', { ascending: false, nullsFirst: false })
    .limit(60)

  let drafts: Array<{ id: string; title: string; created_at: string }> = []
  if (canPublish) {
    const { data } = await supabase
      .from('announcements')
      .select('id, title, created_at')
      .eq('status', 'draft')
      .eq('created_by', session.id)
      .order('created_at', { ascending: false })
      .limit(20)

    drafts = data ?? []
  }

  const items = published ?? []
  const authorIds = [...new Set(items.map((item) => item.created_by))]

  const authors =
    authorIds.length > 0
      ? ((await supabase.from('directory').select('id, full_name').in('id', authorIds))
          .data ?? [])
      : []

  const authorName = (id: string) =>
    authors.find((author) => author.id === id)?.full_name ?? `${org.shortName} office`

  return (
    <div className="space-y-7">
      <header className="flex flex-col gap-5 border-b border-line pb-6 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="text-stamp text-gold-700">Correspondence</p>
          <h1 className="mt-2 font-display text-3xl leading-tight text-ink">
            Announcements
          </h1>
          <p className="mt-1.5 max-w-xl text-[13px] leading-relaxed text-ink-500">
            Notices, news and urgent items from the office and the faculty. Pinned items
            stay at the top.
          </p>
        </div>

        {canPublish ? (
          <Link
            href="/announcements/new"
            className={buttonVariants({ variant: 'primary', size: 'md' })}
          >
            <Plus aria-hidden="true" strokeWidth={1.75} className="size-4" />
            Publish an announcement
          </Link>
        ) : null}
      </header>

      {banner ? (
        <div
          role="alert"
          className="border-l-2 border-warning bg-warning-soft/50 px-4 py-3 text-[12px] leading-relaxed text-warning"
        >
          {banner}
        </div>
      ) : null}

      {drafts.length > 0 ? (
        <section aria-labelledby="drafts" className="space-y-3">
          <div className="flex items-end justify-between gap-4">
            <div>
              <h2 id="drafts" className="font-display text-lg leading-tight text-ink">
                Your drafts
              </h2>
              <p className="mt-1 text-[12px] text-ink-500">
                Only you and the office can see these until they are published.
              </p>
            </div>
            <StatusStamp variant="neutral">
              {pluralise(drafts.length, 'draft')}
            </StatusStamp>
          </div>

          <Card>
            <CardContent className="divide-y divide-line px-0 py-0">
              {drafts.map((draft) => (
                <div
                  key={draft.id}
                  className="flex flex-wrap items-center gap-3 px-5 py-3"
                >
                  <div className="min-w-0 flex-1">
                    <Link
                      href={`/announcements/${draft.id}`}
                      className="rounded-xs text-[13px] font-medium text-ink hover:underline hover:underline-offset-4"
                    >
                      {draft.title}
                    </Link>
                    <p className="mt-0.5 text-[11px] text-ink-400">
                      Saved {announcementDate(draft.created_at)}
                    </p>
                  </div>

                  <StatusStamp variant="neutral">Draft</StatusStamp>

                  <form action={publishAnnouncement}>
                    <input type="hidden" name="id" value={draft.id} />
                    <button
                      type="submit"
                      className={buttonVariants({ variant: 'outline', size: 'sm' })}
                    >
                      Publish
                    </button>
                  </form>
                </div>
              ))}
            </CardContent>
          </Card>
        </section>
      ) : null}

      {items.length === 0 ? (
        <Card>
          <EmptyState
            icon={<Megaphone aria-hidden="true" className="size-4" />}
            title="No announcements yet"
            description="When the centre publishes a notice, it appears here."
            action={
              canPublish ? (
                <Link
                  href="/announcements/new"
                  className={buttonVariants({ variant: 'outline', size: 'sm' })}
                >
                  Publish an announcement
                </Link>
              ) : undefined
            }
          />
        </Card>
      ) : (
        <Card>
          {items.map((item, index) => (
            <AnnouncementRow
              key={item.id}
              item={item}
              author={
                item.kind === 'changelog'
                  ? PLATFORM_CHANGELOG_AUTHOR
                  : authorName(item.created_by)
              }
              last={index === items.length - 1}
            />
          ))}
        </Card>
      )}

      <CircuitRule label={`${org.shortName} · IIT Mandi`} />
    </div>
  )
}
