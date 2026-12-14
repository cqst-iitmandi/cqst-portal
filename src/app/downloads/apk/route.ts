import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/**
 * Stream the signed Android APK.
 *
 * `public/` is not the delivery path here: Next builds a static-file manifest,
 * so an APK copied into a release after `next build` is not served. The build
 * also creates `public/downloads/CQST_Portal.apk`; this route reads the current
 * file from disk so a rebuilt APK is available without another app build.
 */
export async function GET(): Promise<Response> {
  const path =
    process.env.CQST_APK_PATH ?? join(process.cwd(), 'public', 'downloads', 'CQST_Portal.apk')
  try {
    const file = await readFile(path)
    return new Response(new Uint8Array(file), {
      headers: {
        'content-type': 'application/vnd.android.package-archive',
        'content-disposition': 'attachment; filename="CQST_Portal.apk"',
        'content-length': String(file.byteLength),
        'cache-control': 'no-cache',
      },
    })
  } catch {
    return Response.json(
      { ok: false, error: 'The Android APK is not built on this host yet.' },
      { status: 404 },
    )
  }
}
