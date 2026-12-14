/**
 * Direct-message identity — pure, deterministic and shared by the action that
 * creates a conversation and the query that renders it.
 *
 * A DM is identified by its member set, not by a name: the same two people who
 * start a conversation twice must land in the same channel. The key is a sorted,
 * de-duplicated, lower-cased id list, so it is stable regardless of the order
 * the picker sent and regardless of casing in the payload.
 */

export const DM_MAX_MEMBERS = 20

export type ChatDmKind = 'dm' | 'group_dm'
export type ChatConversationKind = 'standard' | 'private' | ChatDmKind

export interface DmMember {
  id: string
  fullName: string
}

/** Deterministic member-set key: `id|id|id`, sorted and de-duplicated. */
export function dmMemberKey(userIds: readonly string[]): string {
  const unique = new Set<string>()
  for (const id of userIds) {
    const normalised = id.trim().toLowerCase()
    if (normalised.length > 0) unique.add(normalised)
  }
  return [...unique].sort().join('|')
}

export function sameDmMemberSet(
  left: readonly string[],
  right: readonly string[],
): boolean {
  return dmMemberKey(left) === dmMemberKey(right)
}

/** Two people is a `dm`; three to twenty is a `group_dm`. */
export function dmKindFor(memberCount: number): ChatDmKind {
  return memberCount <= 2 ? 'dm' : 'group_dm'
}

export function isDmKind(kind: string | null | undefined): kind is ChatDmKind {
  return kind === 'dm' || kind === 'group_dm'
}

/**
 * The name a DM is shown under: the other people, never the caller.
 *
 * Sorted so the same conversation reads the same on every device, and capped at
 * three names plus a remainder so the sidebar row stays one line.
 */
export function dmDisplayName(
  members: readonly DmMember[],
  selfId: string,
  options: { maxNames?: number } = {},
): string {
  const maxNames = Math.max(1, options.maxNames ?? 3)
  const others = members
    .filter((member) => member.id !== selfId)
    .map((member) => member.fullName.trim())
    .filter((name) => name.length > 0)
    .sort((left, right) => left.localeCompare(right))

  if (others.length === 0) return 'Just you'
  if (others.length <= maxNames) return others.join(', ')
  return `${others.slice(0, maxNames).join(', ')} +${others.length - maxNames}`
}
