import type { RoleKey } from '@/lib/rbac'

/**
 * Claim routing (migration 0022).
 *
 * Bills go to the office. A contingency claim follows the claimant's primary
 * role: faculty are decided by the office, project staff by their guide, and
 * scholars (PhD, M.Tech, postdoc) by the guide and then the chair. A proxy
 * claim uses the claimant's role, never the raiser's.
 *
 * This module is pure so the create action, the list page, the detail page and
 * the approvals queue all describe the same chain. Postgres stays the authority:
 * these labels never grant a decision on their own.
 */

export type ClaimRoute = 'office' | 'guide' | 'guide_chair'
export type ClaimKind = 'bill' | 'contingency'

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
 */
export function claimRouteFor(
  kind: ClaimKind,
  claimantRoles: readonly RoleKey[],
): ClaimRoute {
  if (kind === 'bill') return 'office'

  // Highest-ranked role wins, mirroring `SessionUser.roles` order: prof (60)
  // outranks office (40), which outranks the scholar roles (20).
  if (claimantRoles.includes('prof')) return 'office'
  if (claimantRoles.includes('project_staff')) return 'guide'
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
