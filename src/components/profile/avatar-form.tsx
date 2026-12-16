'use client'

import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from 'react'
import { useRouter } from 'next/navigation'
import { Check, ImageUp, Trash2 } from 'lucide-react'

import { Avatar } from '@/components/ui/avatar'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { SETTINGS_COPY } from '@/components/profile/copy'
import { AVATAR_ACCEPT, AVATAR_MAX_BYTES, isAvatarMime } from '@/lib/avatar'
import { compressPhoto } from '@/lib/photo-compress'
import { removeOwnAvatar, updateOwnAvatar } from '@/server/actions/profile'

export interface AvatarFormProps {
  fullName: string
  /** Public URL of the stored photo, or `null` to show initials. */
  avatarUrl: string | null
  canEdit: boolean
}

type Busy = 'upload' | 'remove' | null
type Notice = { ok: boolean; text: string }

/**
 * Profile-photo chooser.
 *
 * The file is sent through the server action, so the storage policy and the
 * profiles row are written with the caller's own session. The size and type are
 * checked here too: the same rules, but failing before a 2 MB request is sent.
 * A local object URL gives an instant preview; the stored photo is re-rendered
 * from the server after `router.refresh()`.
 */
export function AvatarForm({ fullName, avatarUrl, canEdit }: AvatarFormProps) {
  const router = useRouter()
  const inputRef = useRef<HTMLInputElement>(null)
  const previewRef = useRef<string | null>(null)
  const [file, setFile] = useState<File | null>(null)
  const [preview, setPreview] = useState<string | null>(null)
  const [busy, setBusy] = useState<Busy>(null)
  const [notice, setNotice] = useState<Notice | null>(null)

  // The object URL is created and revoked with the selection, so the browser
  // never holds a blob for a file the person has replaced or cleared.
  function select(next: File | null) {
    if (previewRef.current) URL.revokeObjectURL(previewRef.current)
    previewRef.current = next ? URL.createObjectURL(next) : null
    setFile(next)
    setPreview(previewRef.current)
  }

  useEffect(
    () => () => {
      if (previewRef.current) URL.revokeObjectURL(previewRef.current)
    },
    [],
  )

  function pick(event: ChangeEvent<HTMLInputElement>) {
    const picked = event.target.files?.[0] ?? null
    setNotice(null)

    if (!picked) {
      select(null)
      return
    }

    if (!isAvatarMime(picked.type)) {
      event.target.value = ''
      select(null)
      setNotice({ ok: false, text: 'The photo must be a JPEG or PNG image.' })
      return
    }

    // Large camera photos are re-encoded in the browser before upload, so the
    // 2 MB policy is enforced on the compressed file in `upload` below.
    select(picked)
  }

  async function upload(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!canEdit || busy) return

    if (!file) {
      setNotice({ ok: false, text: 'Choose a photo first.' })
      return
    }

    setBusy('upload')
    setNotice(null)

    try {
      const uploadFile = await compressPhoto(file)
      if (uploadFile.size > AVATAR_MAX_BYTES) {
        setNotice({ ok: false, text: 'The photo must be 2 MB or smaller.' })
        return
      }
      const body = new FormData()
      body.set('avatar', uploadFile)
      const result = await updateOwnAvatar(body)

      setNotice({
        ok: result.ok,
        text: result.message ?? (result.ok ? SETTINGS_COPY.photoSaved : 'Could not upload.'),
      })

      if (result.ok) {
        select(null)
        if (inputRef.current) inputRef.current.value = ''
        router.refresh()
      }
    } catch {
      setNotice({
        ok: false,
        text: 'Could not upload the photo. Check your connection and try again.',
      })
    } finally {
      setBusy(null)
    }
  }

  async function remove() {
    if (!canEdit || busy) return

    setBusy('remove')
    setNotice(null)

    try {
      const result = await removeOwnAvatar()
      setNotice({
        ok: result.ok,
        text: result.message ?? (result.ok ? SETTINGS_COPY.photoRemoved : 'Could not remove.'),
      })

      if (result.ok) {
        select(null)
        if (inputRef.current) inputRef.current.value = ''
        router.refresh()
      }
    } catch {
      setNotice({
        ok: false,
        text: 'Could not remove the photo. Check your connection and try again.',
      })
    } finally {
      setBusy(null)
    }
  }

  const disabled = !canEdit || busy !== null

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-start">
        <Avatar name={fullName} src={preview ?? avatarUrl ?? undefined} size="lg" />

        <form onSubmit={upload} className="min-w-0 flex-1 space-y-3">
          <div className="space-y-2">
            <label htmlFor="avatar" className="block text-[13px] font-medium text-ink">
              {SETTINGS_COPY.photoChoose}
            </label>
            <Input
              ref={inputRef}
              id="avatar"
              name="avatar"
              type="file"
              accept={AVATAR_ACCEPT}
              className="h-auto py-2"
              onChange={pick}
              disabled={disabled}
            />
            <p className="text-[12px] leading-relaxed text-ink-400">
              {SETTINGS_COPY.photoFormat}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button type="submit" size="sm" loading={busy === 'upload'} disabled={disabled || !file}>
              <ImageUp aria-hidden="true" strokeWidth={1.75} className="size-3.5" />
              {busy === 'upload' ? SETTINGS_COPY.photoUploading : SETTINGS_COPY.photoUpload}
            </Button>

            {avatarUrl ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={remove}
                loading={busy === 'remove'}
                disabled={disabled}
              >
                <Trash2 aria-hidden="true" strokeWidth={1.75} className="size-3.5" />
                {busy === 'remove' ? SETTINGS_COPY.photoRemoving : SETTINGS_COPY.photoRemove}
              </Button>
            ) : null}
          </div>
        </form>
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

      {!canEdit ? (
        <p className="text-[12px] leading-relaxed text-ink-400">
          {SETTINGS_COPY.photoReadOnly}
        </p>
      ) : null}
    </div>
  )
}
