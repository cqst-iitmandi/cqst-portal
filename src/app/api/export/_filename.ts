/**
 * Download name for a register export.
 *
 * The prefix is the exported org's own code (`x-export-org` carries the same
 * value), so a register downloaded by another tenant is not filed under this
 * deployment's name. The code is reduced to a safe slug because it lands in a
 * `content-disposition` header; an empty code falls back to `portal`.
 */
export function exportFilename(orgCode: string, kind: string, label: string): string {
  const org = (orgCode || 'portal')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
  return `${org || 'portal'}-${kind}-${label}.xls`
}
