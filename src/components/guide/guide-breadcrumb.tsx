import Link from 'next/link'

export interface GuideBreadcrumbItem {
  label: string
  /** Omitted on the last item: the current page is text, not a link. */
  href?: string
}

/**
 * One breadcrumb for the guide tree: `/guide → /guide/server → sub-page`.
 *
 * Every level links to its parent exactly once, and the current page carries
 * `aria-current="page"`. Sub-pages used to repeat the parent link in the body
 * and again in the footer, which made "where does this go back to" ambiguous.
 */
export function GuideBreadcrumb({ items }: { items: readonly GuideBreadcrumbItem[] }) {
  return (
    <nav aria-label="Breadcrumb" className="text-[12px] font-medium">
      <ol className="flex flex-wrap items-center gap-1.5 text-ink-500">
        {items.map((item, index) => (
          <li key={`${item.label}-${index}`} className="flex items-center gap-1.5">
            {index > 0 ? (
              <span aria-hidden="true" className="text-ink-300">
                /
              </span>
            ) : null}
            {item.href ? (
              <Link href={item.href} className="hover:text-ink">
                {item.label}
              </Link>
            ) : (
              <span aria-current="page" className="text-ink">
                {item.label}
              </span>
            )}
          </li>
        ))}
      </ol>
    </nav>
  )
}
