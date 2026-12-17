import { Badge } from '@/components/ui/badge'
import { Avatar } from '@/components/ui/avatar'
import { avatarPublicUrl } from '@/lib/avatar'
import { resolveDisplayName } from '@/lib/display-name'
import { env } from '@/lib/env'
import { roleLabel, type RoleKey } from '@/lib/rbac'

export interface DirectoryPerson {
  id: string
  full_name: string
  display_name: string | null
  role_title: string | null
  department: string | null
  email: string
  avatar_path: string | null
}

const SHORT_ROLE: Record<RoleKey, string> = {
  super_admin: 'Admin',
  chair: 'Chair',
  prof: 'Faculty',
  resources_manager: 'Resources mgr',
  office: 'Office',
  phd: 'PhD',
  iphd: 'iPhD',
  joint_phd: 'Joint PhD',
  mtech: 'M.Tech',
  mtech_coursework: 'M.Tech (CW)',
  btech: 'B.Tech',
  msc: 'M.Sc.',
  postdoc: 'Postdoc',
  project_staff: 'Project staff',
  intern: 'Intern',
}

export interface PersonCardProps {
  person: DirectoryPerson
  roles: readonly RoleKey[]
  /** Research group resolved from profiles.group_id / the guide's group. */
  researchGroup?: string | null
  /** Current accepted primary guide or project lead, when one is recorded. */
  advisorName?: string | null
}

/** One directory entry: name, post, department, group, role keys and email. */
export function PersonCard({
  person,
  roles,
  researchGroup,
  advisorName,
}: PersonCardProps) {
  const avatarUrl = avatarPublicUrl(env.supabaseUrl, person.avatar_path)
  const name = resolveDisplayName(person.full_name, person.display_name, { roles })
  const isProfessor = roles.includes('prof')
  const isChair = roles.includes('chair')
  const isStudent = roles.some((role) =>
    [
      'phd',
      'iphd',
      'joint_phd',
      'mtech',
      'mtech_coursework',
      'msc',
      'btech',
      'intern',
      'postdoc',
      'project_staff',
    ].includes(role),
  )
  const designation = isProfessor
    ? 'Professor / FA'
    : isChair
      ? 'Chairperson'
      : (person.role_title ?? 'Member')

  return (
    <article className="hairline flex h-full flex-col rounded-sm bg-surface p-4">
      <div className="flex items-start gap-3">
        <Avatar name={name} src={avatarUrl} size="lg" />
        <div className="min-w-0">
          <h2 className="truncate font-display text-[15px] leading-snug text-ink">
            {name}
          </h2>
          <p className="mt-0.5 truncate text-[12px] text-ink-500">{designation}</p>
          {person.role_title && person.role_title !== designation ? (
            <p className="truncate text-[11px] text-ink-400">{person.role_title}</p>
          ) : null}
          {person.department ? (
            <p className="truncate text-[11px] text-ink-400">{person.department}</p>
          ) : null}
          {researchGroup ? (
            <p className="mt-1 truncate text-[11px] text-ink-500">
              <span className="text-ink-400">Research group:</span> {researchGroup}
            </p>
          ) : null}
          {isStudent && advisorName ? (
            <p className="truncate text-[11px] text-ink-500">
              <span className="text-ink-400">Guide / FA:</span> {advisorName}
            </p>
          ) : null}
        </div>
      </div>

      {roles.length > 0 ? (
        <ul className="mt-3 flex flex-wrap gap-1" aria-label="Roles">
          {roles.map((role) => (
            <li key={role}>
              <Badge title={roleLabel(role)}>{SHORT_ROLE[role]}</Badge>
            </li>
          ))}
        </ul>
      ) : null}

      <div className="mt-auto border-t border-line pt-3">
        <a
          href={`mailto:${person.email}`}
          className="inline-block max-w-full truncate rounded-xs font-mono text-[11px] text-ink-500 transition-colors duration-150 hover:text-ink hover:underline hover:underline-offset-4"
          title={person.email}
        >
          {person.email}
        </a>
      </div>
    </article>
  )
}
