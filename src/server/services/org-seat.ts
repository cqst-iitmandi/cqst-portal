/**
 * Who may move which seat.
 *
 * Pure on purpose: no `server-only`, no database. The action, the form and the
 * unit test all read this one rule, and Postgres re-checks the same rule in
 * `public.transfer_chair()` / `public.transfer_org_seat()` — the database is the
 * authority (PLAN §5.3), this is the honest hint that keeps the UI and the
 * refusal sentence in step with it.
 *
 * The rule (0071, multi-org audit M1):
 *   - the platform super_admin may move either seat in any org;
 *   - the live chair of the org may move the chair seat, and may also move the
 *     office seat;
 *   - the live office of the org may move the office seat **only**. The chair is
 *     the chair's to move: an office that could install a chair would be able to
 *     mint authority above its own.
 *
 * Precedence and seat resolution stay in `@/lib/authority` (`hasChairAuthority`,
 * `hasOfficeAuthority`); this module only answers the transfer question.
 */

export type SeatRole = 'office' | 'chair'

/** The authority facts for the org whose seat is about to move. */
export interface SeatTransferActor {
  /** Platform-global role, outside the org plane. */
  isSuperAdmin: boolean
  /** A live office seat in that org (or the transitional legacy bridge). */
  isOrgOffice: boolean
  /** A live chair seat in that org (or the transitional legacy bridge). */
  isOrgChair: boolean
}

/**
 * The sentence an office user sees when it reaches for the chair seat, and the
 * one the action returns when the database refuses. One wording, so the UI and
 * the refusal never disagree.
 */
export const CHAIR_TRANSFER_DENIAL =
  'The chair seat can only be transferred by the current Chairperson of that organisation or the platform administrator.'

export const OFFICE_TRANSFER_DENIAL =
  'Only the office or Chairperson of that organisation, or the platform administrator, may transfer a seat.'

/** The denial sentence for a refused transfer, keyed by the seat asked for. */
export function seatTransferDenial(role: SeatRole): string {
  return role === 'chair' ? CHAIR_TRANSFER_DENIAL : OFFICE_TRANSFER_DENIAL
}

/**
 * May this actor move this seat? Mirrors `transfer_chair` (chair: chair or
 * super_admin) and `transfer_org_seat` (office: office, chair or super_admin).
 */
export function mayTransferSeat(actor: SeatTransferActor, role: SeatRole): boolean {
  if (actor.isSuperAdmin) return true
  if (role === 'chair') return actor.isOrgChair
  return actor.isOrgOffice || actor.isOrgChair
}

/**
 * The seats an actor may offer in the transfer form. The office user is not
 * shown a chair control it cannot use (0071 §3), rather than being shown one
 * that fails on submit.
 */
export function transferableSeats(actor: SeatTransferActor): readonly SeatRole[] {
  const seats: SeatRole[] = []
  if (mayTransferSeat(actor, 'office')) seats.push('office')
  if (mayTransferSeat(actor, 'chair')) seats.push('chair')
  return seats
}
