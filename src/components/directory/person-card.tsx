import { Badge } from '@/components/ui/badge'
import { Avatar } from '@/components/ui/avatar'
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
}

/** One directory entry: name, post, department, role keys and email. */
export function PersonCard({ person, roles }: PersonCardProps) {
  const avatarUrl =
    person.avatar_path && env.supabaseUrl
      ? `${env.supabaseUrl}/storage/v1/object/public/avatars/${person.avatar_path}`
      : undefined

  return (
    <article className="hairline flex h-full flex-col rounded-sm bg-surface p-4">
      <div className="flex items-start gap-3">
        <Avatar name={person.full_name} src={avatarUrl} size="lg" />
        <div className="min-w-0">
          <h2 className="truncate font-display text-[15px] leading-snug text-ink">
            {person.full_name}
          </h2>
          <p className="mt-0.5 truncate text-[12px] text-ink-500">
            {person.role_title ?? 'Member'}
          </p>
          {person.department ? (
            <p className="truncate text-[11px] text-ink-400">{person.department}</p>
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
