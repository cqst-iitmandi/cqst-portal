import type { Metadata } from 'next'

import {
  CreateResourceForm,
  RequestResourceForm,
  ResourceAccessEditor,
  ResourceCredentialList,
  ResourceCredentialManager,
  ResourceDecisionButtons,
  type ManagedCredential,
  type ResourceCredentialView,
} from '@/components/resources/resources-client'
import { StatusStamp } from '@/components/ui/stamp'
import { hasAnyRole, isRoleKey, roleLabel } from '@/lib/rbac'
import { decryptField } from '@/lib/secure-fields'
import { createClient } from '@/lib/supabase/server'
import { requirePageAccess } from '@/server/auth/guard'

export const metadata: Metadata = { title: 'Resources' }

function decryptCredential(value: string | null): string | null {
  if (!value) return null
  if (!value.startsWith('v1.')) return value
  return decryptField(value)
}

export default async function ResourcesPage() {
  const session = await requirePageAccess('/resources')
  const supabase = await createClient()

  const isManager =
    hasAnyRole(session.roles, ['resources_manager', 'chair', 'super_admin']) ||
    session.isOrgChair ||
    session.isSuperAdmin

  const [{ data: resources }, { data: credentialRows }, { data: requests }] =
    await Promise.all([
      supabase
        .from('resources')
        .select(
          'id, code, name, category, description, resource_url, access_scope, allowed_roles, requires_approval, active',
        )
        .order('name', { ascending: true })
        .limit(100),
      supabase
        .from('resource_credentials')
        .select(
          'id, resource_id, label, allowed_roles, username_enc, password_enc, host, port, notes, temporary',
        )
        .order('created_at', { ascending: true })
        .limit(300),
      supabase
        .from('resource_requests')
        .select('id, resource_id, requester_id, purpose, starts_at, ends_at, status')
        .order('created_at', { ascending: false })
        .limit(50),
    ])

  const visibleResources = resources ?? []
  const visibleRequests = requests ?? []

  // Decrypt after the user-scoped read: RLS has already removed credential
  // sets that do not belong to this member's role.
  const credentialViews = new Map<string, ResourceCredentialView[]>()
  for (const row of credentialRows ?? []) {
    const view: ResourceCredentialView = {
      id: row.id,
      label: row.label,
      allowedRoles: row.allowed_roles ?? [],
      username: decryptCredential(row.username_enc),
      password: decryptCredential(row.password_enc),
      host: row.host,
      port: row.port,
      notes: row.notes,
      temporary: row.temporary ?? false,
    }
    const list = credentialViews.get(row.resource_id) ?? []
    list.push(view)
    credentialViews.set(row.resource_id, list)
  }

  return (
    <div className="space-y-8">
      <header className="border-b border-line pb-6">
        <p className="text-stamp text-gold-700">Role-based &amp; shared infrastructure</p>
        <h1 className="mt-2 font-display text-3xl leading-tight text-ink">Resources</h1>
        <p className="mt-1.5 max-w-2xl text-[13px] text-ink-500">
          Common, role-based, and user-specific centre equipment, servers, and software
          managed by the Resources Manager. Login credentials are shown only to the roles
          allowed to use each resource.
        </p>
      </header>

      {isManager ? <CreateResourceForm /> : null}
      {session.status === 'active' ? (
        <RequestResourceForm
          resources={visibleResources
            .filter((r) => r.active)
            .map((r) => ({ id: r.id, name: r.name, code: r.code }))}
        />
      ) : null}

      <section className="space-y-3">
        <h2 className="font-display text-xl text-ink">
          Accessible resources ({visibleResources.length})
        </h2>
        {visibleResources.length === 0 ? (
          <p className="rounded-sm border border-line bg-surface p-6 text-[13px] text-ink-400">
            No resources have been published yet.
          </p>
        ) : null}
        <div className="grid gap-3 md:grid-cols-2">
          {visibleResources.map((r) => {
            const credentials = credentialViews.get(r.id) ?? []
            const managed: ManagedCredential[] = credentials.map((cred) => ({
              id: cred.id,
              label: cred.label,
              allowedRoles: cred.allowedRoles,
              username: cred.username,
              host: cred.host,
              port: cred.port,
              notes: cred.notes,
              hasPassword: Boolean(cred.password),
              temporary: cred.temporary,
            }))
            return (
              <div key={r.id} className="rounded-sm border border-line bg-surface p-4">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <p className="font-mono text-[11px] text-ink-400">
                      {r.code} · {r.category} · {r.access_scope.replace('_', ' ')}
                    </p>
                    <h3 className="mt-0.5 font-display text-base text-ink">{r.name}</h3>
                  </div>
                  <StatusStamp variant={r.requires_approval ? 'pending' : 'approved'}>
                    {r.requires_approval ? 'Approval req.' : 'Direct'}
                  </StatusStamp>
                </div>
                {r.description ? (
                  <p className="mt-2 whitespace-pre-line text-[12px] leading-relaxed text-ink-500">
                    {r.description}
                  </p>
                ) : null}
                {r.access_scope === 'role_based' && (r.allowed_roles ?? []).length > 0 ? (
                  <p className="mt-2 text-[11px] text-ink-400">
                    Visible to:{' '}
                    {(r.allowed_roles ?? [])
                      .map((role) => (isRoleKey(role) ? roleLabel(role) : role))
                      .join(', ')}
                  </p>
                ) : null}
                {r.resource_url ? (
                  <p className="mt-2">
                    <a
                      href={r.resource_url}
                      target="_blank"
                      rel="noreferrer"
                      className="text-[12px] font-medium text-ink underline"
                    >
                      Open resource link
                    </a>
                  </p>
                ) : null}
                <ResourceCredentialList credentials={credentials} />
                {isManager ? (
                  <>
                    <ResourceAccessEditor
                      resourceId={r.id}
                      resourceName={r.name}
                      initialScope={r.access_scope}
                      initialRoles={r.allowed_roles ?? []}
                    />
                    <ResourceCredentialManager
                      resourceId={r.id}
                      credentials={managed}
                    />
                  </>
                ) : null}
              </div>
            )
          })}
        </div>
      </section>

      <section className="space-y-3">
        <h2 className="font-display text-xl text-ink">
          Resource access requests ({visibleRequests.length})
        </h2>
        <div className="divide-y divide-line rounded-sm border border-line bg-surface">
          {visibleRequests.length === 0 ? (
            <p className="p-4 text-[13px] text-ink-400">No access requests yet.</p>
          ) : null}
          {visibleRequests.map((req) => (
            <div key={req.id} className="flex flex-wrap items-center justify-between gap-4 p-4">
              <div>
                <p className="text-[13px] font-medium text-ink">{req.purpose}</p>
                <p className="mt-0.5 font-mono text-[11px] text-ink-400">
                  {new Date(req.starts_at).toLocaleString('en-IN')} —{' '}
                  {new Date(req.ends_at).toLocaleString('en-IN')}
                </p>
              </div>
              <div className="flex items-center gap-3">
                {isManager && req.status === 'pending' ? (
                  <ResourceDecisionButtons requestId={req.id} />
                ) : null}
                <StatusStamp
                  variant={
                    req.status === 'approved'
                      ? 'approved'
                      : req.status === 'rejected' || req.status === 'cancelled'
                        ? 'rejected'
                        : 'pending'
                  }
                >
                  {req.status}
                </StatusStamp>
              </div>
            </div>
          ))}
        </div>
      </section>
    </div>
  )
}
