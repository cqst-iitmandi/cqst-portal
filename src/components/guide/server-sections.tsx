import Link from 'next/link'
import {
  ChevronRight,
  Code,
  Cpu,
  FolderSync,
  Layers,
  LifeBuoy,
  Monitor,
  NotebookPen,
  ScrollText,
  ServerCog,
  SquareTerminal,
  type LucideIcon,
} from 'lucide-react'

export interface ServerSection {
  href: string
  title: string
  description: string
  icon: LucideIcon
  group: ServerSectionGroup
}

export type ServerSectionGroup =
  'Getting connected' | 'Daily work' | 'Editors and GUI' | 'Rules and reference'

const GROUP_ORDER: readonly ServerSectionGroup[] = [
  'Getting connected',
  'Daily work',
  'Editors and GUI',
  'Rules and reference',
]

/**
 * The single source of truth for the server-guide section index and the
 * previous/next footer. Adding a page here wires it into both surfaces.
 */
export const SERVER_SECTIONS: readonly ServerSection[] = [
  {
    href: '/guide/server/ssh',
    title: 'SSH access',
    description: 'OpenSSH and PuTTY, first login, host-key warning, key versus password.',
    icon: SquareTerminal,
    group: 'Getting connected',
  },
  {
    href: '/guide/server/files',
    title: 'Files and backups',
    description:
      'SCP, rsync, the folder layout, and getting your results off the machine.',
    icon: FolderSync,
    group: 'Getting connected',
  },
  {
    href: '/guide/server/jupyter',
    title: 'Jupyter notebooks',
    description:
      'A Python environment in your home, reached through an SSH tunnel on port 8888.',
    icon: NotebookPen,
    group: 'Daily work',
  },
  {
    href: '/guide/server/tmux',
    title: 'Long jobs',
    description: 'tmux, screen and nohup so a dropped Wi-Fi cannot kill a run.',
    icon: Layers,
    group: 'Daily work',
  },
  {
    href: '/guide/server/gpu',
    title: 'GPU and fair use',
    description: 'The RTX A1000, the 96 / 22 / 1 caps, and the Pueue cpu and gpu queues.',
    icon: Cpu,
    group: 'Daily work',
  },
  {
    href: '/guide/server/vscode',
    title: 'VS Code Remote-SSH',
    description: 'Edit, run and debug on the server from your laptop.',
    icon: Code,
    group: 'Editors and GUI',
  },
  {
    href: '/guide/server/rustdesk',
    title: 'GUI access (RustDesk)',
    description: 'When the physical desktop is allowed, and how to request a session.',
    icon: Monitor,
    group: 'Editors and GUI',
  },
  {
    href: '/guide/server/rules',
    title: 'House rules',
    description: 'Fair use, prohibited services, confidentiality and account sharing.',
    icon: ScrollText,
    group: 'Rules and reference',
  },
  {
    href: '/guide/server/troubleshooting',
    title: 'Troubleshooting',
    description: 'Symptom, cause and fix for the failures people actually hit.',
    icon: LifeBuoy,
    group: 'Rules and reference',
  },
  {
    href: '/guide/server/specs',
    title: 'Specifications',
    description: 'Live hardware, software versions, queues and what is not installed.',
    icon: ServerCog,
    group: 'Rules and reference',
  },
]

/** Responsive card grid used as the section index on the overview page. */
export function ServerSectionIndex({ current }: { current?: string }) {
  return (
    <div className="space-y-6">
      {GROUP_ORDER.map((group) => {
        const sections = SERVER_SECTIONS.filter((section) => section.group === group)
        if (sections.length === 0) return null

        return (
          <div key={group} className="space-y-3">
            <p className="text-stamp text-ink-400">{group}</p>
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
              {sections.map((section) => {
                const Icon = section.icon

                return (
                  <Link
                    key={section.href}
                    href={section.href}
                    aria-current={current === section.href ? 'page' : undefined}
                    className="group flex items-start gap-3 rounded-sm border border-line bg-surface px-4 py-3.5 transition-colors duration-150 hover:border-line-strong hover:bg-paper"
                  >
                    <span className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-xs border border-line bg-paper text-gold-700">
                      <Icon aria-hidden="true" className="size-4" strokeWidth={1.75} />
                    </span>
                    <span className="min-w-0">
                      <span className="flex items-center gap-1 text-[13px] font-semibold text-ink">
                        {section.title}
                        <ChevronRight
                          aria-hidden="true"
                          className="size-3.5 shrink-0 text-ink-300 transition-transform duration-150 group-hover:translate-x-0.5"
                        />
                      </span>
                      <span className="mt-0.5 block text-[12px] leading-relaxed text-ink-500">
                        {section.description}
                      </span>
                    </span>
                  </Link>
                )
              })}
            </div>
          </div>
        )
      })}
    </div>
  )
}

/**
 * Previous/next footer shared by every server-guide subpage.
 *
 * The way back to the overview lives in the page breadcrumb, so this footer
 * carries the onward link only — one route to `/guide/server` per screen.
 */
export function ServerSectionFooter({ current }: { current: string }) {
  const index = SERVER_SECTIONS.findIndex((section) => section.href === current)
  if (index === -1) return null
  const next = SERVER_SECTIONS[(index + 1) % SERVER_SECTIONS.length]
  if (!next || next.href === current) return null

  return (
    <div className="flex justify-end border-t border-line pt-5 text-[12px]">
      <Link
        href={next.href}
        className="inline-flex items-center gap-1 font-medium text-gold-700 hover:text-ink"
      >
        Next: {next.title}
        <ChevronRight aria-hidden="true" className="size-3.5" />
      </Link>
    </div>
  )
}
