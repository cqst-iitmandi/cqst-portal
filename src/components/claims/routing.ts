import type { RoleKey } from '@/lib/rbac'

/**
 * Claim routing (migration 0022, authority updated by 0046).
 *
 * Bills go to the office. A contingency claim follows the claimant's primary
 * role: faculty are decided by the office, project staff are decided by their
 * project PI in a single stage, and department scholars (PhD, iPhD, joint PhD,
 * M.Tech, M.Tech coursework, postdoc) by the primary guide and then the chair.
 * A proxy claim uses the claimant's role, never the raiser's.
 *
 * `guide` is the single supervised stage. For a `project_staff` claimant the
 * supervisor is the project PI (PI outranks Co-PI); for a legacy row it is the
 * primary guide. Postgres (`app.is_project_lead_of` / `app.is_primary_guide_of`)
 * is the authority — these labels never grant a decision on their own.
 */

export type ClaimRoute = 'office' | 'guide' | 'guide_chair'
export type ClaimKind = 'bill' | 'contingency'

/** True when a decision at this stage needs a live guide/PI relationship. */
export function isRelationshipStage(route: ClaimRoute, stage: number): boolean {
  return stage === 1 && (route === 'guide' || route === 'guide_chair')
}

const STAGES: Record<ClaimRoute, number> = {
  office: 1,
  guide: 1,
  guide_chair: 2,
}

/** How many stages the route holds. */
export function stageCount(route: ClaimRoute): number {
  return STAGES[route]
}

/** True when a decision at `stage` closes the claim. */
export function isFinalStage(route: ClaimRoute, stage: number): boolean {
  return stage >= STAGES[route]
}

/**
 * The chain a claim is created on. A claim that is not a bill is contingency,
 * and a contingency claimant always holds one of the routing roles (the create
 * action enforces that), so the fallback below is only reachable for a legacy
 * row whose claimant has since lost every role.
 *
 * `project_staff` deliberately maps to `guide` (one stage): migration 0046
 * makes that stage the project PI's decision, with no chair stage.
 */
export function claimRouteFor(
  kind: ClaimKind,
  claimantRoles: readonly RoleKey[],
): ClaimRoute {
  if (kind === 'bill') return 'office'

  // Highest-ranked role wins, mirroring `SessionUser.roles` order: prof (60)
  // and office (40) outrank the scholar/project roles (20). This matches
  // `app.leave_authority_route`.
  if (claimantRoles.includes('prof') || claimantRoles.includes('office')) return 'office'

  // A department-scholar role always wins over project funding, matching
  // `app.is_project_staff_member` / `app.leave_authority_route`: a JRF who is
  // also a PhD follows guide -> chair, never the PI-only stage.
  if (
    claimantRoles.some(
      (role) =>
        role === 'phd' ||
        role === 'iphd' ||
        role === 'joint_phd' ||
        role === 'mtech' ||
        role === 'mtech_coursework' ||
        role === 'postdoc',
    )
  ) {
    return 'guide_chair'
  }

  if (claimantRoles.includes('project_staff')) return 'guide'

  return 'office'
}

/** 'Office', 'Guide', 'Guide → Chair'. */
export function routeLabel(route: ClaimRoute): string {
  if (route === 'office') return 'Office'
  if (route === 'guide') return 'Guide'
  return 'Guide → Chair'
}

/** Who acts at `stage`: the office, the guide, or the chair. */
export function stageLabel(route: ClaimRoute, stage: number): string {
  if (route === 'office') return 'Office'
  if (route === 'guide') return 'Guide'
  return stage >= 2 ? 'Chair' : 'Guide'
}

/** One-line description of where a claim sits, for list rows and queues. */
export function routeSummary(route: ClaimRoute, stage: number): string {
  const total = STAGES[route]
  if (total === 1) return `${routeLabel(route)} decides`

  const current = stage >= 2 ? 2 : 1
  return `${routeLabel(route)} · stage ${current} of ${total}`
}

/** 'the office', 'the guide', 'the Chairperson' — for "Awaiting …" copy. */
export function awaitingLabel(route: ClaimRoute, stage: number): string {
  const actor = stageLabel(route, stage)
  if (actor === 'Office') return 'the office'
  if (actor === 'Chair') return 'the Chairperson'
  return 'the guide'
}

/**
 * Role-only view of who may decide a stage. The guide stage additionally needs
 * a live accepted advisor assignment, which only the database can answer, so
 * callers must still consult `canDecideClaim()` in `./data`.
 */
export function rolesMayDecideStage(
  route: ClaimRoute,
  stage: number,
  roles: readonly string[],
): boolean {
  const has = (role: RoleKey) => roles.includes(role)

  if (route === 'office') return has('office') || has('super_admin')
  if (route === 'guide_chair' && stage >= 2) return has('chair') || has('super_admin')
  // Guide stage: the advisor relationship decides, not the role alone.
  return false
}
