import { CALENDAR_SOURCE_LABELS } from './copy'
import type { CalendarSource } from './types'

/**
 * One visual identity per source, in the four places a source is drawn: a
 * month cell block, a week block, the legend swatch and the agenda's left rule.
 *
 * Colour is never the only cue — every non-event source also carries a tag —
 * because the soft backgrounds differ little for a reader with low colour
 * vision.
 */
export const CALENDAR_SOURCE_STYLES: Record<
  CalendarSource,
  { block: string; dot: string; rule: string }
> = {
  event: {
    block: 'bg-ink text-paper hover:bg-ink-700',
    dot: 'bg-ink',
    rule: 'border-l-ink',
  },
  'event-draft': {
    block: 'border border-dashed border-ink-300 bg-surface text-ink-500 hover:border-ink-400',
    dot: 'border border-dashed border-ink-400 bg-surface',
    rule: 'border-l-ink-300',
  },
  meeting: {
    block: 'border border-gold bg-gold-50 text-ink hover:border-gold-600',
    dot: 'border border-gold bg-gold',
    rule: 'border-l-gold',
  },
  booking: {
    block: 'border border-line-strong bg-paper text-ink-600 hover:border-ink-400',
    dot: 'border border-ink-400 bg-paper',
    rule: 'border-l-ink-400',
  },
  'hall-blocked': {
    block: 'border border-dashed border-danger bg-danger-soft/40 text-danger',
    dot: 'border border-dashed border-danger bg-danger-soft/60',
    rule: 'border-l-danger',
  },
  holiday: {
    block: 'border border-success bg-success-soft text-success',
    dot: 'bg-success',
    rule: 'border-l-success',
  },
  academic: {
    block: 'border border-warning bg-warning-soft text-warning',
    dot: 'bg-warning',
    rule: 'border-l-warning',
  },
  office: {
    block: 'border border-info bg-info-soft text-info',
    dot: 'bg-info',
    rule: 'border-l-info',
  },
  group: {
    block: 'border border-gold-600 bg-gold-100 text-ink',
    dot: 'bg-gold-600',
    rule: 'border-l-gold-600',
  },
  personal: {
    block: 'border border-dashed border-ink-300 bg-surface text-ink',
    dot: 'border border-dashed border-ink-400 bg-surface',
    rule: 'border-l-ink-300',
  },
}

export function sourceLabel(source: CalendarSource): string {
  return CALENDAR_SOURCE_LABELS[source].legend
}

export function sourceTag(source: CalendarSource): string | null {
  return CALENDAR_SOURCE_LABELS[source].tag
}
