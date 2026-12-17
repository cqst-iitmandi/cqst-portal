import type { Metadata } from 'next'

import {
  CreateResourceForm,
  RequestResourceForm,
  ResourceAccessEditor,
  ResourceDecisionButtons,
} from '@/components/resources/resources-client'
import { StatusStamp } from '@/components/ui/stamp'
import { orgBranding } from '@/lib/branding'
import { isCqstOrg } from '@/lib/org-features'
import { hasAnyRole } from '@/lib/rbac'
import { createClient } from '@/lib/supabase/server'
import { requirePageAccess } from '@/server/auth/guard'

export const metadata: Metadata = { title: 'Resources' }

export default async function ResourcesPage() {
  const session = await requirePageAccess('/resources')
  const supabase = await createClient()

  const isManager =
    hasAnyRole(session.roles, ['resources_manager', 'chair', 'super_admin']) ||
    session.isOrgChair ||
    session.isSuperAdmin
  const org = orgBranding({ code: session.orgCode, name: session.orgName })
  // The fixed workstation block describes CQST's own machine and links to a guide
  // only that org can read. Another org sees its own `resources` rows instead.
  const showCqstWorkstation = isCqstOrg(session.orgCode)

  const [{ data: resources }, { data: requests }] = await Promise.all([
    supabase
      .from('resources')
      .select('id, code, name, category, description, resource_url, access_scope, allowed_roles, requires_approval, active')
      .order('name', { ascending: true })
      .limit(100),
    supabase
      .from('resource_requests')
      .select('id, resource_id, requester_id, purpose, starts_at, ends_at, status')
      .order('created_at', { ascending: false })
      .limit(50),
  ])

  const visibleResources = resources ?? []
  const visibleRequests = requests ?? []

  return (
    <div className="space-y-8">
      <header className="border-b border-line pb-6">
        <p className="text-stamp text-gold-700">Role-based &amp; shared infrastructure</p>
        <h1 className="mt-2 font-display text-3xl leading-tight text-ink">Resources</h1>
        <p className="mt-1.5 max-w-2xl text-[13px] text-ink-500">
          Common, role-based, and user-specific {org.shortName} equipment, servers, and
          software managed by the Resources Manager.
        </p>
      </header>

      {showCqstWorkstation ? (
        <section className="rounded-sm border border-line bg-surface p-5">
          <div className="flex flex-wrap items-start justify-between gap-4 border-b border-line pb-3">
            <div>
              <p className="font-mono text-[11px] text-gold-700 uppercase">
                Common HPC Workstation · 172.18.72.31 (Campus LAN / IIT Mandi VPN)
              </p>
              <h2 className="mt-1 font-display text-lg text-ink">
                CQST GPU Server (`cqst`)
              </h2>
            </div>
            <StatusStamp variant="approved">Active</StatusStamp>
          </div>
          <div className="mt-3 grid gap-3 text-[12px] text-ink-600 sm:grid-cols-2">
            <div>
              <p><strong>Hardware:</strong> AMD EPYC 9534 (128 threads) · 30 GiB RAM · NVIDIA RTX A1000 (8 GB VRAM)</p>
              <p className="mt-1"><strong>OS:</strong> Ubuntu 24.04.4 LTS · Fair-use cap: 75% CPU/RAM (`OMP_NUM_THREADS=16`), 1 GPU job at a time</p>
            </div>
            <div>
              <p>
                <strong>SSH:</strong> <code>ssh &lt;account&gt;@172.18.72.31</code> — the
                role account and password are in the{' '}
                <a href="/guide/server" className="underline underline-offset-4">
                  Server &amp; HPC guide
                </a>
                .
              </p>
              <p className="mt-1">
                <strong>RustDesk:</strong> request the host ID and password privately from
                the resources manager; it is never posted here.
              </p>
            </div>
          </div>
        </section>
      ) : null}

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
        <div className="grid gap-3 md:grid-cols-2">
          {visibleResources.map((r) => (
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
                <p className="mt-2 text-[12px] text-ink-500">{r.description}</p>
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
              {isManager ? (
                <ResourceAccessEditor
                  resourceId={r.id}
                  resourceName={r.name}
                  initialScope={r.access_scope}
                  initialRoles={r.allowed_roles ?? []}
                />
              ) : null}
            </div>
          ))}
        </div>
      </section>

      <section className="space-y-3">
        <h2 className="font-display text-xl text-ink">
          Resource access requests ({visibleRequests.length})
        </h2>
        <div className="divide-y divide-line rounded-sm border border-line bg-surface">
          {visibleRequests.map((req) => (
            <div key={req.id} className="flex flex-wrap items-center justify-between gap-4 p-4">
              <div>
                <p className="text-[13px] font-medium text-ink">{req.purpose}</p>
                <p className="mt-0.5 font-mono text-[11px] text-ink-400">
                  {new Date(req.starts_at).toLocaleString('en-IN')} –{' '}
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
