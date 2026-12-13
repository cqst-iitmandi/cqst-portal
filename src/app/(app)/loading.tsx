import { PageSkeleton } from '@/components/ui/page-skeleton'

/** Shell-preserving fallback for every app route without its own skeleton. */
export default function AppLoading() {
  return <PageSkeleton />
}
