'use client'

import { useRouter } from 'next/navigation'
import { useState, type FormEvent } from 'react'
import { Check } from 'lucide-react'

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
  type NotificationCategoryKey,
} from '@/components/profile/options'
import { SETTINGS_COPY } from '@/components/profile/copy'
import {
  updateNotificationPreferences,
  type NotificationPreferences,
} from '@/server/actions/profile'

export interface NotificationFormProps {
  initial: NotificationPreferences
  canEdit: boolean
}

interface ToggleRowProps {
  id: string
  label: string
  hint: string
  checked: boolean
  disabled: boolean
  onChange: (checked: boolean) => void
}

function ToggleRow({ id, label, hint, checked, disabled, onChange }: ToggleRowProps) {
  return (
    <div className="flex items-start gap-3">
      <Checkbox
        id={id}
        name={id}
        checked={checked}
        disabled={disabled}
        onChange={(event) => onChange(event.target.checked)}
        aria-describedby={`${id}-hint`}
      />
      <div className="min-w-0">
        <label htmlFor={id} className="block text-[13px] font-medium text-ink">
          {label}
        </label>
        <p id={`${id}-hint`} className="mt-0.5 text-[12px] leading-relaxed text-ink-400">
          {hint}
        </p>
      </div>
    </div>
  )
}

/**
 * Digest preferences, stored in `digest_preferences` (one row per account, RLS
 * self-only). Browser push is a separate, device-scoped permission and is not
 * toggled here.
 */
export function NotificationForm({ initial, canEdit }: NotificationFormProps) {
  const router = useRouter()
  const [dailyEnabled, setDailyEnabled] = useState(initial.dailyEnabled)
  const [weeklyEnabled, setWeeklyEnabled] = useState(initial.weeklyEnabled)
  const [categories, setCategories] = useState<Record<NotificationCategoryKey, boolean>>(
    initial.categories,
  )
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null)

  function setCategory(key: NotificationCategoryKey, value: boolean) {
    setCategories((current) => ({ ...current, [key]: value }))
  }

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!canEdit) return

    setBusy(true)
    setNotice(null)

    try {
      const result = await updateNotificationPreferences({
        dailyEnabled,
        weeklyEnabled,
        categories,
      })

      setNotice({
        ok: result.ok,
        text:
          result.message ??
          (result.ok
            ? SETTINGS_COPY.notificationsSaved
            : 'Could not save your preferences.'),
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
          <CardTitle>{SETTINGS_COPY.notificationsTitle}</CardTitle>
          <CardDescription>{SETTINGS_COPY.notificationsHint}</CardDescription>
        </CardHeader>

        <CardContent className="space-y-5">
          {!canEdit ? (
            <p className="border-l-2 border-warning bg-warning-soft/40 px-3 py-2 text-[12px] leading-relaxed text-ink">
              Preferences are read-only while your account is not active.
            </p>
          ) : null}

          <div className="space-y-4">
            <ToggleRow
              id="dailyDigest"
              label={SETTINGS_COPY.daily}
              hint={SETTINGS_COPY.dailyHint}
              checked={dailyEnabled}
              disabled={!canEdit}
              onChange={setDailyEnabled}
            />
            <ToggleRow
              id="weeklyDigest"
              label={SETTINGS_COPY.weekly}
              hint={SETTINGS_COPY.weeklyHint}
              checked={weeklyEnabled}
              disabled={!canEdit}
              onChange={setWeeklyEnabled}
            />
          </div>

          <fieldset className="border-t border-line pt-4">
            <legend className="text-stamp text-ink-300">
              {SETTINGS_COPY.categories}
            </legend>
            <div className="mt-3 grid gap-4 sm:grid-cols-2">
              {NOTIFICATION_CATEGORIES.map((category) => (
                <ToggleRow
                  key={category.key}
                  id={`category-${category.key}`}
                  label={category.label}
                  hint={category.hint}
                  checked={categories[category.key]}
                  disabled={!canEdit}
                  onChange={(value) => setCategory(category.key, value)}
                />
              ))}
            </div>
          </fieldset>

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
              {SETTINGS_COPY.saveNotifications}
            </Button>
          </div>
        </CardContent>
      </Card>
    </form>
  )
}
