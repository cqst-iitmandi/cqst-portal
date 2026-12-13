import type { Json } from '@/types/database'

/**
 * The supported audit writer (0060 §6).
 *
 * Before 0060 a signed-in member could insert into `audit_log` directly and the
 * BEFORE INSERT hash trigger would sign the forged row into the chain (audit 07
 * H5). 0060 revoked `insert` from `authenticated` and added
 * `public.write_audit(action, entity_type, entity_id, before, after, org_id)`,
 * which derives `actor_id = auth.uid()`, validates the actor's membership of
 * the org and stamps the org.
 *
 * Every action therefore writes audit through this module:
 *
 *   1. call `write_audit` as the signed-in user;
 *   2. only when the RPC is **absent** (a database that has not applied 0060),
 *      fall back to the legacy direct insert;
 *   3. any other failure is a failure. A missing membership or a rejected
 *      action must not silently degrade into a service-role insert, because
 *      that is exactly the untraceable write the RPC exists to prevent.
 *
 * The module is `server-only`-free and takes its clients as arguments, so the
 * ordering and the fallback rule can be unit tested without a database or a
 * Supabase bundle.
 */

export interface AuditError {
  code?: string | null
  message?: string | null
}

/** The slice of the Supabase client this module uses. */
export interface AuditClient {
  rpc(
    fn: string,
    args: Record<string, unknown>,
  ): PromiseLike<{ error: AuditError | null }>
  from(table: 'audit_log'): {
    insert(row: Record<string, unknown>): PromiseLike<{ error: AuditError | null }>
  }
}

export interface AuditRowInput {
  /** Only the legacy fallback uses it; `write_audit` derives it from the JWT. */
  actorId: string
  actorRole: string | null
  action: string
  entityType: string
  entityId: string | null
  before?: Json
  after: Json
  /**
   * The record's own org. `undefined` leaves the value to the database (the
   * actor's active org, then the default org); explicit `null` asks for a
   * platform row, which only a super_admin may append.
   */
  orgId?: string | null
}

export interface AuditClients {
  /** The request-scoped user client: the RPC derives the actor from it. */
  user: AuditClient | null
  /** Last-resort insert for a database without `write_audit`. */
  admin?: AuditClient | null
}

export function auditRpcArgs(input: AuditRowInput): Record<string, unknown> {
  return {
    p_action: input.action,
    p_entity_type: input.entityType,
    p_entity_id: input.entityId,
    p_before: input.before ?? null,
    p_after: input.after,
    p_org_id: input.orgId ?? null,
  }
}

/**
 * The legacy row. `org_id` is omitted (not null) when the caller did not name
 * one, so the 0060 guard stamps the actor's org and the 0054 policy keeps its
 * meaning. `null` is preserved because that is the platform row.
 */
export function auditInsertRow(input: AuditRowInput): Record<string, unknown> {
  return {
    actor_id: input.actorId,
    actor_role: input.actorRole,
    action: input.action,
    entity_type: input.entityType,
    entity_id: input.entityId,
    before: input.before ?? null,
    after: input.after,
    ...(input.orgId === undefined ? {} : { org_id: input.orgId }),
  }
}

/**
 * True only for "this database does not have the function", never for a
 * permission or policy denial. PostgREST answers PGRST202 (unknown function in
 * the schema cache); Postgres answers 42883 for an undefined function.
 */
export function isMissingAuditRpc(error: AuditError | null | undefined): boolean {
  if (!error) return false

  const code = (error.code ?? '').trim().toUpperCase()
  if (code === 'PGRST202' || code === '42883') return true

  const message = error.message ?? ''
  return /could not find the function|function .* does not exist|not find the function .*schema cache|schema cache/i.test(
    message,
  )
}

/**
 * Write one audit row. Returns `true` when the row was appended, `false` when
 * it was not; callers decide whether that is fatal (the platform console rolls
 * its change back, the console actions surface an audit warning).
 */
export async function writeAuditRow(
  input: AuditRowInput,
  clients: AuditClients,
): Promise<boolean> {
  if (clients.user) {
    const { error } = await clients.user.rpc('write_audit', auditRpcArgs(input))

    if (!error) return true

    if (!isMissingAuditRpc(error)) {
      console.error('write_audit failed:', error.message ?? error.code ?? 'unknown error')
      return false
    }
  }

  // The RPC is absent: this database predates 0060. Keep the old behaviour -
  // the user client first (the policy requires actor_id = auth.uid()), then the
  // service role, which the hash chain still covers.
  const row = auditInsertRow(input)
  let lastError: AuditError | null = null

  for (const client of [clients.user, clients.admin]) {
    if (!client) continue
    const { error } = await client.from('audit_log').insert(row)
    if (!error) return true
    lastError = error
  }

  console.error(
    'audit write failed without write_audit:',
    lastError?.message ?? lastError?.code ?? 'no client',
  )
  return false
}
