'use client'

import { useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { Button } from '@/components/ui/button'
import { Input, Textarea } from '@/components/ui/input'
import { ROLE_KEYS, roleLabel } from '@/lib/rbac'
import {
  createResourceAction,
  decideResourceRequestAction,
  requestResourceAction,
  updateResourceAccessAction,
} from '@/server/actions/resources'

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
  const [msg, setMsg] = useState<string | null>(null)

  function toggleRole(r: string) {
    setAllowedRoles((prev) =>
      prev.includes(r) ? prev.filter((x) => x !== r) : [...prev, r],
    )
  }

  function onSubmit(e: React.FormEvent) {
    e.preventDefault()
    setMsg(null)
    startTransition(async () => {
      const res = await createResourceAction({
        code,
        name,
        category,
        resourceUrl: resourceUrl.trim() || undefined,
        accessScope,
        allowedRoles: accessScope === 'role_based' ? allowedRoles : [],
        requiresApproval,
        description: description.trim() || undefined,
      })
      if (!res.ok) {
        setMsg(res.message)
        return
      }
      setCode('')
      setName('')
      setResourceUrl('')
      setDescription('')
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
        <div className="flex flex-wrap gap-2">
          {ROLE_KEYS.map((r) => (
            <label key={r} className="flex items-center gap-1.5 rounded-xs border border-line px-2 py-1 text-[12px]">
              <input
                type="checkbox"
                checked={allowedRoles.includes(r)}
                onChange={() => toggleRole(r)}
              />
              {roleLabel(r)}
            </label>
          ))}
        </div>
      ) : null}
      <Textarea
        rows={2}
        value={description}
        onChange={(e) => setDescription(e.target.value)}
        placeholder="Specifications, usage rules, or location"
      />
      {msg ? <p className="text-[12px] text-ink-600">{msg}</p> : null}
      <Button type="submit" size="sm" disabled={pending}>
        {pending ? 'Saving…' : 'Create resource'}
      </Button>
    </form>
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

  function toggle(role: string) {
    setRoles((prev) =>
      prev.includes(role) ? prev.filter((item) => item !== role) : [...prev, role],
    )
  }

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
        ) : null}
        <div className="flex items-center gap-2">
          <Button size="sm" variant="outline" disabled={pending} onClick={onSave}>
            {pending ? 'Saving…' : 'Save access'}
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
