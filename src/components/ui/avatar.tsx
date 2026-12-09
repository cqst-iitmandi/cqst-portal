import Image from 'next/image'
import { cn, initialsOf } from '@/lib/utils'

export type AvatarSize = 'sm' | 'md' | 'lg'

const sizes: Record<AvatarSize, { box: string; px: number; text: string }> = {
  sm: { box: 'size-7', px: 28, text: 'text-[10px]' },
  md: { box: 'size-9', px: 36, text: 'text-[11px]' },
  lg: { box: 'size-12', px: 48, text: 'text-[13px]' },
}

/** Only ink and gold washes — never a random rainbow. */
const tints = [
  'bg-ink-50 text-ink-600',
  'bg-gold-50 text-gold-700',
  'bg-ink-100 text-ink-700',
  'bg-gold-100 text-ink-900',
] as const

function tintFor(name: string) {
  let hash = 0
  for (let i = 0; i < name.length; i += 1) {
    hash = (hash * 31 + name.charCodeAt(i)) | 0
  }
  const index = Math.abs(hash) % tints.length
  return tints[index] ?? 'bg-ink-50 text-ink-600'
}

export interface AvatarProps {
  name: string
  src?: string
  size?: AvatarSize
  className?: string
}

export function Avatar({ name, src, size = 'md', className }: AvatarProps) {
  const dims = sizes[size]
  const base = cn(
    'shrink-0 rounded-full border border-line object-cover',
    dims.box,
    className,
  )

  if (src) {
    return (
      <Image
        src={src}
        alt={name}
        width={dims.px}
        height={dims.px}
        className={base}
      />
    )
  }

  return (
    <span
      aria-hidden="true"
      title={name}
      className={cn(
        'inline-flex select-none items-center justify-center font-mono font-medium uppercase tracking-wide',
        base,
        dims.text,
        tintFor(name),
      )}
    >
      {initialsOf(name)}
    </span>
  )
}
