import { PageSkeleton } from '@/components/ui/page-skeleton'

export default function TasksLoading() {
  return <PageSkeleton variant="table" rows={6} />
}
