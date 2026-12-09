import { cn } from '@/lib/utils'

export interface CircuitMarkProps {
  className?: string
  /** Any CSS colour. Defaults to `currentColor` so the parent can tint it. */
  stroke?: string
  /** Render mirrored — used at the right end of a rule. */
  mirrored?: boolean
}

/*
 * The circuit-node motif from the CQST logotype, redrawn as a wide trace so it
 * can sit on a hairline without distortion. Always size by height (`h-* w-auto`)
 * so the 152:32 viewBox keeps its proportions.
 */
const NODES: ReadonlyArray<readonly [number, number]> = [
  [0, 16],
  [36, 16],
  [76, 16],
  [104, 16],
  [136, 16],
  [152, 16],
]

const PATHS = [
  'M0 16H36',
  'M36 16V8H76V16',
  'M76 16H104',
  'M104 16V24H136V16',
  'M136 16H152',
]

export function CircuitMark({
  className,
  stroke = 'currentColor',
  mirrored = false,
}: CircuitMarkProps) {
  return (
    <svg
      viewBox="0 0 152 32"
      fill="none"
      stroke={stroke}
      strokeWidth={1.15}
      strokeLinecap="square"
      aria-hidden="true"
      focusable="false"
      className={cn('block h-4 w-auto', mirrored && '-scale-x-100', className)}
    >
      {PATHS.map((d) => (
        <path key={d} d={d} />
      ))}
      {NODES.map(([cx, cy]) => (
        <circle key={`${cx}-${cy}`} cx={cx} cy={cy} r={2.1} />
      ))}
    </svg>
  )
}
