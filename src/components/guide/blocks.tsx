import type { ReactNode } from 'react'
import Image from 'next/image'

import { cn } from '@/lib/utils'

export interface GuideFigureProps {
  src: string
  /** Intrinsic pixel width of the source image; keeps the aspect ratio stable. */
  width: number
  height: number
  alt: string
  caption: ReactNode
  sizes?: string
}

/**
 * A screenshot with the small caption block used throughout the server guide.
 * The image is served from `public/guide/server/...`, so no remote host is
 * needed and `next/image` can optimise it at build time.
 */
export function GuideFigure({
  src,
  width,
  height,
  alt,
  caption,
  sizes = '(min-width: 1024px) 46rem, 100vw',
}: GuideFigureProps) {
  return (
    <figure className="space-y-2">
      <div className="overflow-hidden rounded-sm border border-line bg-surface">
        <Image
          src={src}
          alt={alt}
          width={width}
          height={height}
          sizes={sizes}
          className="h-auto w-full"
        />
      </div>
      <figcaption className="flex flex-wrap items-baseline gap-x-2 gap-y-1 text-[11px] leading-relaxed text-ink-500">
        <span className="text-stamp text-gold-700">Screenshot</span>
        <span>{caption}</span>
      </figcaption>
    </figure>
  )
}

export interface GuideTableProps {
  columns: readonly string[]
  rows: readonly (readonly ReactNode[])[]
  /** Hide the table head when the first row already labels the columns. */
  className?: string
}

export function GuideTable({ columns, rows, className }: GuideTableProps) {
  return (
    <div
      className={cn(
        'overflow-x-auto rounded-sm border border-line bg-surface',
        className,
      )}
    >
      <table className="w-full border-collapse text-left">
        <thead className="bg-paper">
          <tr>
            {columns.map((column) => (
              <th
                key={column}
                scope="col"
                className="text-stamp px-3 py-2.5 font-normal whitespace-nowrap text-ink-400"
              >
                {column}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, rowIndex) => (
            <tr
              key={rowIndex}
              className="border-t border-line align-top first:border-t-0"
            >
              {row.map((cell, cellIndex) => (
                <td
                  key={cellIndex}
                  className={cn(
                    'px-3 py-2.5 text-[12px] leading-relaxed',
                    cellIndex === 0 ? 'font-medium text-ink' : 'text-ink-600',
                  )}
                >
                  {cell}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

export interface GuideCodeProps {
  children: string
  /** Short label above the block, e.g. "on the server". */
  label?: string
}

/** Commands are copied literally, so no syntax highlighting and no wrapping. */
export function GuideCode({ children, label }: GuideCodeProps) {
  return (
    <div className="overflow-hidden rounded-sm border border-line bg-ink">
      {label ? (
        <p className="text-stamp border-b border-ink-700 px-3 py-2 text-ink-200">
          {label}
        </p>
      ) : null}
      <pre className="overflow-x-auto px-3 py-3 text-[11px] leading-relaxed text-paper">
        <code>{children}</code>
      </pre>
    </div>
  )
}

export type GuideNoteTone = 'neutral' | 'ok' | 'warn' | 'danger'

const noteTones: Record<GuideNoteTone, string> = {
  neutral: 'border-line bg-paper',
  ok: 'border-success/40 bg-success-soft/60',
  warn: 'border-warning/40 bg-warning-soft/60',
  danger: 'border-danger/40 bg-danger-soft/60',
}

export interface GuideNoteProps {
  title: string
  tone?: GuideNoteTone
  children: ReactNode
}

export function GuideNote({ title, tone = 'neutral', children }: GuideNoteProps) {
  return (
    <div className={cn('rounded-sm border px-4 py-3.5', noteTones[tone])}>
      <p className="text-[12px] font-semibold text-ink">{title}</p>
      <div className="mt-1 space-y-2 text-[12px] leading-relaxed text-ink-600">
        {children}
      </div>
    </div>
  )
}

export interface GuideSectionProps {
  id: string
  title: string
  description?: ReactNode
  children: ReactNode
}

export function GuideSection({ id, title, description, children }: GuideSectionProps) {
  return (
    <section aria-labelledby={id} className="space-y-3">
      <div>
        <h2 id={id} className="font-display text-xl text-ink">
          {title}
        </h2>
        {description ? (
          <p className="mt-1 max-w-3xl text-[12px] leading-relaxed text-ink-500">
            {description}
          </p>
        ) : null}
      </div>
      {children}
    </section>
  )
}

/** Numbered procedure; each step may hold a command block or a note. */
export function GuideSteps({ children }: { children: ReactNode }) {
  return (
    <ol className="list-decimal space-y-3 pl-5 text-[13px] leading-relaxed text-ink-600 marker:text-[11px] marker:text-ink-300">
      {children}
    </ol>
  )
}
