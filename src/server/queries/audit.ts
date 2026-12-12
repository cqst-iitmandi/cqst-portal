import 'server-only'

import { createClient } from '@/lib/supabase/server'
import type { Json } from '@/types/database'

/**
 * Read-only audit ledger for the office and chair.
 *
 * `audit_log_select` (0047) limits the caller to its own organisation, so the
 * query needs no org predicate of its own. Hash columns are selected only to
 * verify consecutive entries; they are never returned to the page and never
 * rendered.
 */

export interface AuditFilters {
  actorId?: string
  action?: string
  entityType?: string
  entityId?: string
  from?: string
  to?: string
}

export interface AuditEntryView {
  id: number
  actorId: string | null
  actorRole: string | null
  action: string
  entityType: string
  entityId: string | null
  before: Json | null
  after: Json | null
  createdAt: string
}

export type ChainStatus = 'intact' | 'broken' | 'unverified'

export interface AuditLoad {
  entries: AuditEntryView[]
  chain: {
    status: ChainStatus
    checked: number
    breaks: number
  }
}

const AUDIT_COLUMNS =
  'id, actor_id, actor_role, action, entity_type, entity_id, before, after, prev_hash, hash, created_at' as const

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const DATE = /^\d{4}-\d{2}-\d{2}$/

/** IST day bounds, matching the portal's date handling. */
function dayStart(date: string): string {
  return `${date}T00:00:00+05:30`
}

function dayEnd(date: string): string {
  return `${date}T23:59:59.999+05:30`
}

/** A `%` or `_` typed into a filter must not become a wildcard. */
function escapeLike(value: string): string {
  return value.replace(/[%_*\\]/g, '\\$&')
}

export async function loadAuditEntries(filters: AuditFilters, limit = 200): Promise<AuditLoad> {
  const supabase = await createClient()

  let query = supabase.from('audit_log').select(AUDIT_COLUMNS)

  if (filters.actorId && UUID.test(filters.actorId)) {
    query = query.eq('actor_id', filters.actorId)
  }

  const action = filters.action?.trim()
  if (action) {
    query = query.ilike('action', `%${escapeLike(action.slice(0, 80))}%`)
  }

  const entityType = filters.entityType?.trim()
  if (entityType) {
    query = query.eq('entity_type', entityType.slice(0, 60))
  }

  const entityId = filters.entityId?.trim()
  if (entityId && UUID.test(entityId)) {
    query = query.eq('entity_id', entityId)
  }

  if (filters.from && DATE.test(filters.from)) {
    query = query.gte('created_at', dayStart(filters.from))
  }

  if (filters.to && DATE.test(filters.to)) {
    query = query.lte('created_at', dayEnd(filters.to))
  }

  const { data, error } = await query
    .order('created_at', { ascending: false })
    .order('id', { ascending: false })
    .limit(limit)

  if (error || !data) {
    return { entries: [], chain: { status: 'unverified', checked: 0, breaks: 0 } }
  }

  // RLS may hide rows in the middle of the global chain. Only a pair of rows
  // with consecutive ids can be compared, so a gap is "unverified", never
  // "broken".
  const ascending = [...data].sort((a, b) => a.id - b.id)
  let checked = 0
  let breaks = 0

  for (let index = 1; index < ascending.length; index += 1) {
    const previous = ascending[index - 1]
    const current = ascending[index]
    if (!previous || !current) continue
    if (current.id !== previous.id + 1) continue
    checked += 1
    if (current.prev_hash !== previous.hash) breaks += 1
  }

  const status: ChainStatus = checked === 0 ? 'unverified' : breaks === 0 ? 'intact' : 'broken'

  return {
    entries: data.map((row) => ({
      id: row.id,
      actorId: row.actor_id,
      actorRole: row.actor_role,
      action: row.action,
      entityType: row.entity_type,
      entityId: row.entity_id,
      before: row.before,
      after: row.after,
      createdAt: row.created_at,
    })),
    chain: { status, checked, breaks },
  }
}

/** Names for the actor column; the office may read its own org's profiles. */
export async function loadAuditActorNames(
  actorIds: readonly string[],
): Promise<Map<string, string>> {
  const ids = [...new Set(actorIds.filter((id) => UUID.test(id)))]
  if (ids.length === 0) return new Map()

  const supabase = await createClient()
  const { data } = await supabase.from('profiles').select('id, full_name').in('id', ids)

  return new Map((data ?? []).map((person) => [person.id, person.full_name]))
}
