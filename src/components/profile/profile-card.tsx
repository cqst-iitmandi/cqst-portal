import Link from 'next/link'
import { ChevronRight } from 'lucide-react'

import { Avatar } from '@/components/ui/avatar'

export interface ProfileCardProps {
  fullName: string
  roleLabel: string
  /** Public URL of the profile photo; absent renders initials. */
  avatarUrl?: string | null
}

/**
 * The account entry at the foot of the rail. It replaces the old static
 * "IIT Mandi · CQST" label: the same block is now the way to /profile.
 *
 * Long names and role labels truncate, so the 256px rail never grows or wraps
 * when a title is long.
 */
export function ProfileCard({ fullName, roleLabel, avatarUrl }: ProfileCardProps) {
  return (
    <Link
      href="/profile"
      aria-label={`Your profile — ${fullName}`}
      className="group flex items-center gap-3 rounded-xs px-2 py-2 transition-colors duration-150 hover:bg-ink-50/80"
    >
      <Avatar name={fullName} src={avatarUrl ?? undefined} size="md" />

      <span className="min-w-0 flex-1">
        <span className="block truncate text-[13px] font-medium leading-tight text-ink">
          {fullName}
        </span>
        <span
          className="mt-0.5 block truncate text-[11px] leading-tight text-ink-400"
          title={roleLabel}
        >
          {roleLabel}
        </span>
      </span>

      <ChevronRight
        aria-hidden="true"
        strokeWidth={1.75}
        className="size-4 shrink-0 text-ink-300 transition-transform duration-150 group-hover:translate-x-0.5 group-hover:text-ink-500"
      />
    </Link>
  )
}
