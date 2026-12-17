'use client'

import { useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { Check, Copy, Eye, EyeOff, KeyRound, Pencil, Plus, Trash2 } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Input, Textarea } from '@/components/ui/input'
import { ROLE_KEYS, roleLabel } from '@/lib/rbac'
import {
  createResourceAction,
  createResourceCredentialAction,
  decideResourceRequestAction,
  deleteResourceCredentialAction,
  requestResourceAction,
  updateResourceAccessAction,
  updateResourceCredentialAction,
} from '@/server/actions/resources'

function roleListLabel(roles: readonly string[]): string {
  if (roles.length === 0) return 'Everyone who can see this resource'
  return roles.map((role) => roleLabel(role)).join(', ')
}

/**
 * Copy that also works on plain HTTP (the portal runs on the campus LAN over
 * http://, where navigator.clipboard is unavailable because the page is not a
 * secure context). Falls back to a hidden textarea + execCommand('copy').
 */
async function copyText(value: string): Promise<boolean> {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(value)
      return true
    }
  } catch {
    // Fall through to the legacy path.
  }

  try {
    const area = document.createElement('textarea')
    area.value = value
    area.setAttribute('readonly', '')
    area.style.position = 'fixed'
    area.style.top = '-9999px'
    area.style.left = '-9999px'
    area.style.opacity = '0'
    document.body.appendChild(area)
    area.focus()
    area.select()
    area.setSelectionRange(0, value.length)
    const ok = document.execCommand('copy')
    document.body.removeChild(area)
    return ok
  } catch {
    return false
  }
}

function CopyButton({ value, label }: { value: string; label: string }) {
  const [status, setStatus] = useState<'idle' | 'copied' | 'failed'>('idle')
  return (
    <button
      type="button"
      onClick={async () => {
        const ok = await copyText(value)
        setStatus(ok ? 'copied' : 'failed')
        window.setTimeout(() => setStatus('idle'), 1800)
      }}
      className={`inline-flex items-center gap-1 rounded-xs border px-1.5 py-0.5 text-[10px] font-medium ${
        status === 'failed'
          ? 'border-danger/40 bg-danger-soft/30 text-danger'
          : 'border-line bg-surface text-ink-500 hover:text-ink'
      }`}
      aria-label={`Copy ${label}`}
      title={`Copy ${label}`}
    >
      {status === 'copied' ? (
        <Check aria-hidden="true" className="size-3" />
      ) : (
        <Copy aria-hidden="true" className="size-3" />
      )}
      {status === 'copied' ? 'Copied' : status === 'failed' ? 'Select value' : 'Copy'}
    </button>
  )
}

function RolePicker({
  roles,
  onChange,
}: {
  roles: readonly string[]
  onChange: (next: string[]) => void
}) {
  function toggle(role: string) {
    onChange(
      roles.includes(role) ? roles.filter((item) => item !== role) : [...roles, role],
    )
  }
  return (
    <div className="flex flex-wrap gap-1.5">
      {ROLE_KEYS.map((role) => (
        <label
          key={role}
          className="flex items-center gap-1.5 rounded-xs border border-line bg-surface px-2 py-1 text-[11px]"
        >
          <input
            type="checkbox"
            checked={roles.includes(role)}
            onChange={() => toggle(role)}
          />
          {roleLabel(role)}
        </label>
      ))}
    </div>
  )
}

export function CreateResourceForm() {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [code, setCode] = useState('')
  const [name, setName] = useState('')
  const [category, setCategory] = useState<
    | 'lab_equipment'
    | 'server'
    | 'room_asset'
    | 'software'
    | 'book'
    | 'pdf'
    | 'dataset'
    | 'document'
    | 'other'
  >('lab_equipment')
  const [resourceUrl, setResourceUrl] = useState('')
  const [accessScope, setAccessScope] = useState<'common' | 'role_based' | 'user_specific'>('common')
  const [allowedRoles, setAllowedRoles] = useState<string[]>([])
  const [requiresApproval, setRequiresApproval] = useState(false)
  const [description, setDescription] = useState('')
  // Optional first credential set: username/password/host shown only to the
  // roles allowed to see the resource. Role-specific sets can be added after.
  const [credLabel, setCredLabel] = useState('Primary access')
  const [credHost, setCredHost] = useState('')
  const [credPort, setCredPort] = useState('')
  const [credUsername, setCredUsername] = useState('')
  const [credPassword, setCredPassword] = useState('')
  const [credNotes, setCredNotes] = useState('')
  const [msg, setMsg] = useState<string | null>(null)

  function onSubmit(e: React.FormEvent) {
    e.preventDefault()
    setMsg(null)
    startTransition(async () => {
      const hasCredential =
        credUsername.trim().length > 0 ||
        credPassword.trim().length > 0 ||
        credHost.trim().length > 0 ||
        credNotes.trim().length > 0
      const res = await createResourceAction({
        code,
        name,
        category,
        resourceUrl: resourceUrl.trim() || undefined,
        accessScope,
        allowedRoles: accessScope === 'role_based' ? allowedRoles : [],
        requiresApproval,
        description: description.trim() || undefined,
        ...(hasCredential
          ? {
              credential: {
                label: credLabel.trim() || 'Primary access',
                allowedRoles: [],
                host: credHost.trim() || undefined,
                port: credPort.trim() || undefined,
                username: credUsername.trim() || undefined,
                password: credPassword || undefined,
                notes: credNotes.trim() || undefined,
              },
            }
          : {}),
      })
      if (!res.ok) {
        setMsg(res.message)
        return
      }
      setCode('')
      setName('')
      setResourceUrl('')
      setDescription('')
      setCredHost('')
      setCredPort('')
      setCredUsername('')
      setCredPassword('')
      setCredNotes('')
      setMsg('Resource created.')
      router.refresh()
    })
  }

  return (
    <form onSubmit={onSubmit} className="space-y-4 rounded-sm border border-line bg-surface p-5">
      <h2 className="font-display text-lg text-ink">Add resource (Resources Manager)</h2>
      <p className="text-[12px] text-ink-500">
        Choose who can see or book it: everyone, selected roles, or named people.
      </p>
      <div className="grid gap-3 sm:grid-cols-3">
        <Input required value={code} onChange={(e) => setCode(e.target.value)} placeholder="Code (e.g. QPU-SIM-01)" />
        <Input required value={name} onChange={(e) => setName(e.target.value)} placeholder="Resource name" />
        <select
          value={category}
          onChange={(e) => setCategory(e.target.value as typeof category)}
          className="rounded-xs border border-line bg-paper px-3 py-2 text-[13px] text-ink"
        >
          <option value="lab_equipment">Lab equipment</option>
          <option value="server">Compute server</option>
          <option value="room_asset">Room asset</option>
          <option value="software">Software license</option>
          <option value="book">Book / Textbook</option>
          <option value="pdf">PDF / Manual</option>
          <option value="dataset">Dataset</option>
          <option value="document">Document / Notes</option>
          <option value="other">Other</option>
        </select>
      </div>
      <Input
        value={resourceUrl}
        onChange={(e) => setResourceUrl(e.target.value)}
        placeholder="Resource URL / PDF link / DOI (optional)"
      />
      <div className="grid gap-3 sm:grid-cols-2">
        <select
          value={accessScope}
          onChange={(e) => setAccessScope(e.target.value as typeof accessScope)}
          className="rounded-xs border border-line bg-paper px-3 py-2 text-[13px] text-ink"
        >
          <option value="common">Common (all active members)</option>
          <option value="role_based">Role-based access</option>
          <option value="user_specific">User-specific access</option>
        </select>
        <label className="flex items-center gap-2 text-[13px] text-ink">
          <input
            type="checkbox"
            checked={requiresApproval}
            onChange={(e) => setRequiresApproval(e.target.checked)}
          />
          Requires Resources Manager approval
        </label>
      </div>
      {accessScope === 'role_based' ? (
        <div className="space-y-1.5">
          <p className="text-[11px] font-medium text-ink-500">Roles that can see this resource</p>
          <RolePicker roles={allowedRoles} onChange={setAllowedRoles} />
        </div>
      ) : null}
      <Textarea
        rows={2}
        value={description}
        onChange={(e) => setDescription(e.target.value)}
        placeholder="Specifications, usage rules, or location"
      />

      <details className="rounded-xs border border-line bg-paper/60 px-3 py-2">
        <summary className="cursor-pointer text-[12px] font-medium text-ink-600">
          <KeyRound aria-hidden="true" className="mr-1 inline size-3.5" />
          Access credentials (optional)
        </summary>
        <p className="mt-2 text-[11px] text-ink-500">
          Shown only to members who can see this resource. Per-role credential sets
          (for example faculty vs student accounts) can be added from the resource card.
        </p>
        <div className="mt-2 grid gap-2 sm:grid-cols-2">
          <Input
            value={credLabel}
            onChange={(e) => setCredLabel(e.target.value)}
            placeholder="Credential label (e.g. Primary access)"
            aria-label="Credential label"
          />
          <Input
            value={credHost}
            onChange={(e) => setCredHost(e.target.value)}
            placeholder="Host or URL (e.g. 172.18.72.31)"
            aria-label="Credential host"
          />
          <Input
            value={credPort}
            onChange={(e) => setCredPort(e.target.value)}
            placeholder="Port (e.g. 22 or 8000)"
            inputMode="numeric"
            aria-label="Credential port"
          />
          <Input
            value={credUsername}
            onChange={(e) => setCredUsername(e.target.value)}
            placeholder="Username"
            autoComplete="off"
            aria-label="Credential username"
          />
          <Input
            type="password"
            value={credPassword}
            onChange={(e) => setCredPassword(e.target.value)}
            placeholder="Password"
            autoComplete="new-password"
            aria-label="Credential password"
          />
          <Input
            value={credNotes}
            onChange={(e) => setCredNotes(e.target.value)}
            placeholder="Notes (login command, limits)"
            aria-label="Credential notes"
          />
        </div>
      </details>

      {msg ? <p className="text-[12px] text-ink-600">{msg}</p> : null}
      <Button type="submit" size="sm" disabled={pending}>
        {pending ? 'Saving...' : 'Create resource'}
      </Button>
    </form>
  )
}

export interface ResourceCredentialView {
  id: string
  label: string
  allowedRoles: readonly string[]
  username: string | null
  password: string | null
  host: string | null
  port: number | null
  notes: string | null
  temporary: boolean
}

function TemporaryBadge() {
  return (
    <span className="inline-flex items-center gap-1 rounded-xs border border-danger/50 bg-danger-soft/30 px-1.5 py-0.5 font-mono text-[9px] font-semibold tracking-wide text-danger uppercase">
      <span aria-hidden="true">✕</span>
      <span className="line-through">Temporary</span>
      <span>· will be removed</span>
    </span>
  )
}

function CredentialSecretRow({
  label,
  value,
}: {
  label: string
  value: string
}) {
  const [visible, setVisible] = useState(false)
  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className="w-20 shrink-0 text-[10px] font-medium tracking-wide text-ink-400 uppercase">
        {label}
      </span>
      <code className="min-w-0 flex-1 break-all rounded-xs border border-line bg-surface px-2 py-1 font-mono text-[12px] text-ink">
        {visible ? value : '•'.repeat(Math.min(Math.max(value.length, 6), 18))}
      </code>
      <button
        type="button"
        onClick={() => setVisible((v) => !v)}
        className="inline-flex items-center gap-1 rounded-xs border border-line bg-surface px-1.5 py-0.5 text-[10px] font-medium text-ink-500 hover:text-ink"
        aria-label={visible ? `Hide ${label}` : `Show ${label}`}
      >
        {visible ? <EyeOff aria-hidden="true" className="size-3" /> : <Eye aria-hidden="true" className="size-3" />}
        {visible ? 'Hide' : 'Show'}
      </button>
      <CopyButton value={value} label={label} />
    </div>
  )
}

/** Credentials visible to the signed-in member (already filtered by RLS). */
export function ResourceCredentialList({
  credentials,
}: {
  credentials: readonly ResourceCredentialView[]
}) {
  if (credentials.length === 0) return null
  return (
    <div className="mt-3 space-y-2 border-t border-line pt-3">
      <p className="flex items-center gap-1.5 text-[11px] font-semibold tracking-wide text-ink-600 uppercase">
        <KeyRound aria-hidden="true" className="size-3.5" />
        Access credentials
      </p>
      {credentials.map((cred) => {
        const login =
          cred.username && cred.host
            ? cred.port === 22
              ? `ssh ${cred.username}@${cred.host}`
              : cred.host.startsWith('http')
                ? `${cred.host.replace(/\/+$/, '')}${cred.port ? `:${cred.port}` : ''}`
                : null
            : null
        return (
          <div key={cred.id} className="rounded-xs border border-line bg-paper/60 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="flex flex-wrap items-center gap-2 text-[12px] font-medium text-ink">
                <span>{cred.label}</span>
                {cred.temporary ? <TemporaryBadge /> : null}
              </p>
              <p className="text-[10px] text-ink-400">{roleListLabel(cred.allowedRoles)}</p>
            </div>
            <div className="mt-2 space-y-1.5">
              {cred.host ? (
                <div className="flex flex-wrap items-center gap-2">
                  <span className="w-20 shrink-0 text-[10px] font-medium tracking-wide text-ink-400 uppercase">
                    Host
                  </span>
                  <code className="min-w-0 flex-1 break-all rounded-xs border border-line bg-surface px-2 py-1 font-mono text-[12px] text-ink">
                    {cred.host}
                    {cred.port ? `:${cred.port}` : ''}
                  </code>
                  <CopyButton value={cred.host} label="host" />
                </div>
              ) : null}
              {cred.username ? (
                <CredentialSecretRow label="Username" value={cred.username} />
              ) : null}
              {cred.password ? (
                <CredentialSecretRow label="Password" value={cred.password} />
              ) : null}
              {login ? (
                <div className="flex flex-wrap items-center gap-2">
                  <span className="w-20 shrink-0 text-[10px] font-medium tracking-wide text-ink-400 uppercase">
                    Connect
                  </span>
                  <code className="min-w-0 flex-1 break-all rounded-xs border border-line bg-surface px-2 py-1 font-mono text-[11px] text-ink-500">
                    {login}
                  </code>
                  <CopyButton value={login} label="connection command" />
                </div>
              ) : null}
              {cred.notes ? (
                <p className="text-[11px] leading-relaxed text-ink-500">{cred.notes}</p>
              ) : null}
            </div>
          </div>
        )
      })}
    </div>
  )
}

export interface ManagedCredential {
  id: string
  label: string
  allowedRoles: readonly string[]
  username: string | null
  host: string | null
  port: number | null
  notes: string | null
  hasPassword: boolean
  temporary: boolean
}

function CredentialForm({
  resourceId,
  existing,
  onDone,
}: {
  resourceId: string
  existing?: ManagedCredential
  onDone: () => void
}) {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [label, setLabel] = useState(existing?.label ?? '')
  const [roles, setRoles] = useState<string[]>([...(existing?.allowedRoles ?? [])])
  const [host, setHost] = useState(existing?.host ?? '')
  const [port, setPort] = useState(existing?.port ? String(existing.port) : '')
  const [username, setUsername] = useState(existing?.username ?? '')
  const [password, setPassword] = useState('')
  const [notes, setNotes] = useState(existing?.notes ?? '')
  const [temporary, setTemporary] = useState(existing?.temporary ?? false)
  const [msg, setMsg] = useState<string | null>(null)

  function onSubmit(e: React.FormEvent) {
    e.preventDefault()
    setMsg(null)
    startTransition(async () => {
      const payload = {
        label,
        allowedRoles: roles,
        host: host.trim() || undefined,
        port: port.trim() || undefined,
        username: username.trim() || undefined,
        ...(existing
          ? password
            ? { password }
            : {}
          : password
            ? { password }
            : {}),
        notes: notes.trim() || undefined,
        temporary,
      }
      const result = existing
        ? await updateResourceCredentialAction(existing.id, {
            ...payload,
            username: username.trim(),
          })
        : await createResourceCredentialAction(resourceId, payload)
      if (!result.ok) {
        setMsg(result.message)
        return
      }
      router.refresh()
      onDone()
    })
  }

  return (
    <form onSubmit={onSubmit} className="mt-2 space-y-2 rounded-xs border border-line bg-surface p-3">
      <div className="grid gap-2 sm:grid-cols-2">
        <Input required value={label} onChange={(e) => setLabel(e.target.value)} placeholder="Label (e.g. Faculty account)" />
        <Input value={host} onChange={(e) => setHost(e.target.value)} placeholder="Host or URL" />
        <Input value={port} onChange={(e) => setPort(e.target.value)} placeholder="Port" inputMode="numeric" />
        <Input value={username} onChange={(e) => setUsername(e.target.value)} placeholder="Username" autoComplete="off" />
        <Input
          type="password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          placeholder={existing?.hasPassword ? 'New password (blank keeps current)' : 'Password'}
          autoComplete="new-password"
        />
        <Input value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Notes (login command, limits)" />
      </div>
      <div className="space-y-1">
        <p className="text-[10px] font-medium text-ink-500">
          Visible to roles (none selected = everyone who can see this resource)
        </p>
        <RolePicker roles={roles} onChange={setRoles} />
      </div>
      <label className="flex items-center gap-2 text-[11px] text-ink-600">
        <input
          type="checkbox"
          checked={temporary}
          onChange={(e) => setTemporary(e.target.checked)}
        />
        Temporary credential (show crossed &ldquo;will be removed&rdquo; badge)
      </label>
      {msg ? <p className="text-[11px] text-danger">{msg}</p> : null}
      <div className="flex items-center gap-2">
        <Button type="submit" size="sm" disabled={pending}>
          {pending ? 'Saving...' : existing ? 'Save credential set' : 'Add credential set'}
        </Button>
        <Button type="button" size="sm" variant="outline" disabled={pending} onClick={onDone}>
          Cancel
        </Button>
      </div>
    </form>
  )
}

/** Manager controls for role-scoped credential sets on one resource. */
export function ResourceCredentialManager({
  resourceId,
  credentials,
}: {
  resourceId: string
  credentials: readonly ManagedCredential[]
}) {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [adding, setAdding] = useState(false)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  function remove(id: string) {
    setError(null)
    startTransition(async () => {
      const result = await deleteResourceCredentialAction(id)
      if (!result.ok) setError(result.message)
      else router.refresh()
    })
  }

  return (
    <details className="mt-3 rounded-xs border border-line bg-paper/60 px-3 py-2">
      <summary className="cursor-pointer text-[11px] font-medium text-ink-500">
        <KeyRound aria-hidden="true" className="mr-1 inline size-3" />
        Manage credentials ({credentials.length})
      </summary>
      <div className="mt-2 space-y-2">
        {credentials.length === 0 ? (
          <p className="text-[11px] text-ink-400">No credential sets yet.</p>
        ) : (
          <ul className="space-y-1.5">
            {credentials.map((cred) => (
              <li key={cred.id} className="rounded-xs border border-line bg-surface px-2 py-1.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0">
                    <p className="flex flex-wrap items-center gap-2 truncate text-[12px] font-medium text-ink">
                      <span className="truncate">{cred.label}</span>
                      {cred.temporary ? <TemporaryBadge /> : null}
                    </p>
                    <p className="truncate text-[10px] text-ink-400">
                      {roleListLabel(cred.allowedRoles)}
                      {cred.username ? ` · ${cred.username}` : ''}
                      {cred.host ? ` @ ${cred.host}${cred.port ? `:${cred.port}` : ''}` : ''}
                      {cred.hasPassword ? ' · password set' : ' · no password'}
                    </p>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => setEditingId(editingId === cred.id ? null : cred.id)}
                      className="inline-flex items-center gap-1 rounded-xs border border-line px-1.5 py-0.5 text-[10px] font-medium text-ink-500 hover:text-ink"
                    >
                      <Pencil aria-hidden="true" className="size-3" />
                      Edit
                    </button>
                    <button
                      type="button"
                      disabled={pending}
                      onClick={() => {
                        if (window.confirm(`Remove the credential set "${cred.label}"?`)) remove(cred.id)
                      }}
                      className="inline-flex items-center gap-1 rounded-xs border border-line px-1.5 py-0.5 text-[10px] font-medium text-danger"
                    >
                      <Trash2 aria-hidden="true" className="size-3" />
                      Delete
                    </button>
                  </div>
                </div>
                {editingId === cred.id ? (
                  <CredentialForm
                    resourceId={resourceId}
                    existing={cred}
                    onDone={() => setEditingId(null)}
                  />
                ) : null}
              </li>
            ))}
          </ul>
        )}
        {error ? <p className="text-[11px] text-danger">{error}</p> : null}
        {adding ? (
          <CredentialForm resourceId={resourceId} onDone={() => setAdding(false)} />
        ) : (
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => setAdding(true)}
          >
            <Plus aria-hidden="true" className="size-3.5" />
            Add credential set
          </Button>
        )}
      </div>
    </details>
  )
}

export function ResourceAccessEditor({
  resourceId,
  resourceName,
  initialScope,
  initialRoles,
}: {
  resourceId: string
  resourceName: string
  initialScope: 'common' | 'role_based' | 'user_specific'
  initialRoles: readonly string[]
}) {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [scope, setScope] = useState(initialScope)
  const [roles, setRoles] = useState<string[]>([...initialRoles])
  const [msg, setMsg] = useState<string | null>(null)

  function onSave() {
    setMsg(null)
    startTransition(async () => {
      const result = await updateResourceAccessAction({
        resourceId,
        accessScope: scope,
        allowedRoles: scope === 'role_based' ? roles : [],
      })
      setMsg(result.ok ? 'Access updated.' : result.message)
      if (result.ok) router.refresh()
    })
  }

  return (
    <details className="mt-3 rounded-xs border border-line bg-paper/60 px-3 py-2">
      <summary className="cursor-pointer text-[11px] font-medium text-ink-500">
        Push / change role access
      </summary>
      <div className="mt-2 space-y-2">
        <select
          aria-label={`Access scope for ${resourceName}`}
          value={scope}
          onChange={(event) =>
            setScope(event.target.value as 'common' | 'role_based' | 'user_specific')
          }
          className="rounded-xs border border-line bg-paper px-2 py-1.5 text-[12px] text-ink"
        >
          <option value="common">Common (all active members)</option>
          <option value="role_based">Selected roles</option>
          <option value="user_specific">User-specific (existing grants)</option>
        </select>
        {scope === 'role_based' ? (
          <RolePicker roles={roles} onChange={setRoles} />
        ) : null}
        <div className="flex items-center gap-2">
          <Button size="sm" variant="outline" disabled={pending} onClick={onSave}>
            {pending ? 'Saving...' : 'Save access'}
          </Button>
          {msg ? <span className="text-[11px] text-ink-500">{msg}</span> : null}
        </div>
      </div>
    </details>
  )
}

export function RequestResourceForm({
  resources,
}: {
  resources: Array<{ id: string; name: string; code: string }>
}) {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [resourceId, setResourceId] = useState(resources[0]?.id ?? '')
  const [purpose, setPurpose] = useState('')
  const [startsAt, setStartsAt] = useState('')
  const [endsAt, setEndsAt] = useState('')
  const [msg, setMsg] = useState<string | null>(null)

  if (resources.length === 0) return null

  function onSubmit(e: React.FormEvent) {
    e.preventDefault()
    setMsg(null)
    startTransition(async () => {
      const res = await requestResourceAction({ resourceId, purpose, startsAt, endsAt })
      setMsg(res.ok ? 'Resource request recorded.' : res.message)
      if (res.ok) {
        setPurpose('')
        router.refresh()
      }
    })
  }

  return (
    <form onSubmit={onSubmit} className="space-y-3 rounded-sm border border-line bg-surface p-5">
      <h2 className="font-display text-lg text-ink">Book / request resource</h2>
      <div className="grid gap-3 sm:grid-cols-3">
        <select
          value={resourceId}
          onChange={(e) => setResourceId(e.target.value)}
          className="rounded-xs border border-line bg-paper px-3 py-2 text-[13px] text-ink"
        >
          {resources.map((r) => (
            <option key={r.id} value={r.id}>
              {r.code} — {r.name}
            </option>
          ))}
        </select>
        <Input type="datetime-local" required value={startsAt} onChange={(e) => setStartsAt(e.target.value)} />
        <Input type="datetime-local" required value={endsAt} onChange={(e) => setEndsAt(e.target.value)} />
      </div>
      <Input required value={purpose} onChange={(e) => setPurpose(e.target.value)} placeholder="Purpose of using this resource" />
      {msg ? <p className="text-[12px] text-ink-600">{msg}</p> : null}
      <Button type="submit" size="sm" disabled={pending}>
        Request access
      </Button>
    </form>
  )
}

export function ResourceDecisionButtons({ requestId }: { requestId: string }) {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [error, setError] = useState<string | null>(null)

  function decide(status: 'approved' | 'rejected') {
    setError(null)
    startTransition(async () => {
      const result = await decideResourceRequestAction({ requestId, status })
      if (!result.ok) {
        setError(result.message)
        return
      }
      router.refresh()
    })
  }

  return (
    <div className="space-y-2">
      <div className="flex gap-2">
        <Button size="sm" disabled={pending} onClick={() => decide('approved')}>
          Approve
        </Button>
        <Button size="sm" variant="outline" disabled={pending} onClick={() => decide('rejected')}>
          Reject
        </Button>
      </div>
      {error ? (
        <p role="alert" className="text-[12px] text-danger">
          {error}
        </p>
      ) : null}
    </div>
  )
}
