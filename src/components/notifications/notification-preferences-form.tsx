'use client'

import { useState, type FormEvent } from 'react'
import { useRouter } from 'next/navigation'
import { Check, Lock } from 'lucide-react'

import { NOTIFICATIONS_COPY } from '@/components/notifications/copy'
import { Button } from '@/components/ui/button'
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import { Checkbox } from '@/components/ui/checkbox'
import {
  NOTIFICATION_CATEGORIES,
  PREFERENCE_CATEGORY_COPY,
  type CategoryPreference,
  type NotificationCategory,
} from '@/lib/notification-policy'
import {
  updateNotificationPreferences,
  type NotificationPreferences,
} from '@/server/actions/notifications'

type ChannelKey = keyof CategoryPreference

const CHANNELS: readonly { key: ChannelKey; label: string }[] = [
  { key: 'in_app', label: NOTIFICATIONS_COPY.channelInApp },
  { key: 'push', label: NOTIFICATIONS_COPY.channelPush },
  { key: 'email', label: NOTIFICATIONS_COPY.channelEmail },
  { key: 'digest', label: NOTIFICATIONS_COPY.channelDigest },
]

const LOCKED: Readonly<Record<string, readonly ChannelKey[]>> = {
  decision: ['in_app', 'email'],
  security: ['in_app', 'email'],
}

export interface NotificationPreferencesFormProps {
  initial: NotificationPreferences
  canEdit: boolean
}

/**
 * The per-category channel matrix. Decisions and security alerts keep in-app
 * and email locked: they cannot be switched off, which the server action also
 * enforces (`updateNotificationPreferences`).
 */
export function NotificationPreferencesForm({
  initial,
  canEdit,
}: NotificationPreferencesFormProps) {
  const router = useRouter()
  const [preferences, setPreferences] = useState<NotificationPreferences>(initial)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null)

  function setChannel(category: NotificationCategory, channel: ChannelKey, value: boolean) {
    setPreferences((current) => ({
      ...current,
      [category]: { ...current[category], [channel]: value },
    }))
  }

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!canEdit) return

    setBusy(true)
    setNotice(null)

    try {
      const result = await updateNotificationPreferences({
        preferences: NOTIFICATION_CATEGORIES.map((category) => ({
          category,
          ...preferences[category],
        })),
      })

      setNotice({
        ok: result.ok,
        text: result.message ?? (result.ok ? NOTIFICATIONS_COPY.saved : 'Could not save.'),
      })
      if (result.ok) router.refresh()
    } catch {
      setNotice({ ok: false, text: 'Could not save your preferences. Try again.' })
    } finally {
      setBusy(false)
    }
  }

  return (
    <form onSubmit={onSubmit} noValidate>
      <Card>
        <CardHeader>
          <CardTitle>{NOTIFICATIONS_COPY.preferencesTitle}</CardTitle>
          <CardDescription>{NOTIFICATIONS_COPY.preferencesHint}</CardDescription>
        </CardHeader>

        <CardContent className="space-y-5">
          {!canEdit ? (
            <p className="border-l-2 border-warning bg-warning-soft/40 px-3 py-2 text-[12px] leading-relaxed text-ink">
              Preferences are read-only while your account is not active.
            </p>
          ) : null}

          <div className="overflow-x-auto">
            <table className="w-full min-w-[520px] border-collapse text-left">
              <thead>
                <tr className="border-b border-line">
                  <th scope="col" className="py-2 pr-4 text-stamp text-ink-300">
                    Category
                  </th>
                  {CHANNELS.map((channel) => (
                    <th
                      key={channel.key}
                      scope="col"
                      className="py-2 pr-4 text-stamp text-ink-300"
                    >
                      {channel.label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {PREFERENCE_CATEGORY_COPY.map((row) => {
                  const lockedChannels = LOCKED[row.key] ?? []
                  return (
                    <tr key={row.key} className="border-b border-line/70 align-top">
                      <th scope="row" className="py-3 pr-4 text-left">
                        <span className="block text-[13px] font-medium text-ink">
                          {row.label}
                        </span>
                        <span className="mt-0.5 block text-[11px] leading-relaxed text-ink-400">
                          {row.hint}
                        </span>
                      </th>
                      {CHANNELS.map((channel) => {
                        const locked = lockedChannels.includes(channel.key)
                        const id = `${row.key}-${channel.key}`
                        return (
                          <td key={channel.key} className="py-3 pr-4">
                            {locked ? (
                              <span
                                className="inline-flex items-center gap-1 text-[11px] text-ink-400"
                                title={NOTIFICATIONS_COPY.locked}
                              >
                                <Lock aria-hidden="true" className="size-3" />
                                {NOTIFICATIONS_COPY.locked}
                              </span>
                            ) : (
                              <label htmlFor={id} className="inline-flex items-center gap-2">
                                <Checkbox
                                  id={id}
                                  name={id}
                                  checked={preferences[row.key][channel.key]}
                                  disabled={!canEdit}
                                  onChange={(event) =>
                                    setChannel(row.key, channel.key, event.target.checked)
                                  }
                                  aria-label={`${row.label}: ${channel.label}`}
                                />
                              </label>
                            )}
                          </td>
                        )
                      })}
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>

          {notice ? (
            <p
              role="status"
              className={
                notice.ok
                  ? 'flex items-center gap-2 border-l-2 border-success bg-success-soft/50 px-3 py-2 text-[12px] text-success'
                  : 'border-l-2 border-danger bg-danger-soft/40 px-3 py-2 text-[12px] text-danger'
              }
            >
              {notice.ok ? <Check aria-hidden="true" className="size-3.5" /> : null}
              {notice.text}
            </p>
          ) : null}

          <div className="border-t border-line pt-4">
            <Button type="submit" variant="primary" loading={busy} disabled={!canEdit}>
              {NOTIFICATIONS_COPY.save}
            </Button>
          </div>
        </CardContent>
      </Card>
    </form>
  )
}
