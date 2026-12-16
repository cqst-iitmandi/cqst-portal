import 'server-only'

import type { createAdminClient } from '@/lib/supabase/server'

const AVATAR_MIME: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
}

/**
 * Copy the private onboarding photograph into the public avatars bucket.
 *
 * The application keeps `photo_path` (the record copy in `documents`); the
 * directory only ever sees `<uid>/avatar.<ext>` in the public bucket. The
 * service client is used so the download never depends on a storage policy.
 * Shared by the office approval path and the faculty auto-approval path.
 */
export async function copyPhotoToAvatars(
  admin: ReturnType<typeof createAdminClient>,
  userId: string,
  photoPath: string,
): Promise<{ path: string | null; warning: string | null }> {
  const extension = photoPath.split('.').pop()?.toLowerCase() ?? ''
  const contentType = AVATAR_MIME[extension]

  if (!contentType) {
    return {
      path: null,
      warning:
        'The photograph has an unsupported extension; no directory avatar was created.',
    }
  }

  try {
    const { data: file, error: downloadError } = await admin.storage
      .from('documents')
      .download(photoPath)

    if (downloadError || !file) {
      return {
        path: null,
        warning: 'The photograph could not be read, so no directory avatar was created.',
      }
    }

    const target = `${userId}/avatar.${extension}`
    const { error: uploadError } = await admin.storage
      .from('avatars')
      .upload(target, file, { contentType, upsert: true })

    if (uploadError) {
      return {
        path: null,
        warning: 'The directory avatar could not be uploaded.',
      }
    }

    return { path: target, warning: null }
  } catch {
    return { path: null, warning: 'The directory avatar could not be created.' }
  }
}
