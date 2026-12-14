export const dynamic = 'force-dynamic'

/** The build currently serving requests; used by the stale-tab watcher. */
export function GET(): Response {
  return Response.json(
    { buildId: process.env.NEXT_PUBLIC_BUILD_ID ?? '' },
    { headers: { 'cache-control': 'no-store' } },
  )
}
