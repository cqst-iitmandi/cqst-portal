'use client'

import { useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { Button } from '@/components/ui/button'
import { Input, Textarea } from '@/components/ui/input'
import { ROLE_KEYS, roleLabel } from '@/lib/rbac'
import { createAcademicCalendarItemAction } from '@/server/actions/academic-calendar'

export function AcademicCalendarForm({
  groups,
}: {
  groups: Array<{ id: string; name: string }>
}) {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [itemType, setItemType] = useState<'holiday' | 'deadline' | 'exam' | 'notice'>('holiday')
  const [title, setTitle] = useState('')
  const [startsOn, setStartsOn] = useState('')
  const [endsOn, setEndsOn] = useState('')
  const [targetGroupId, setTargetGroupId] = useState('')
  const [targetRoles, setTargetRoles] = useState<string[]>([])
  const [notifyEmail, setNotifyEmail] = useState(true)
  const [description, setDescription] = useState('')
  const [msg, setMsg] = useState<string | null>(null)

  function toggleRole(r: string) {
    setTargetRoles((prev) => (prev.includes(r) ? prev.filter((x) => x !== r) : [...prev, r]))
  }

  function onSubmit(e: React.FormEvent) {
    e.preventDefault()
    setMsg(null)
    startTransition(async () => {
      const res = await createAcademicCalendarItemAction({
        itemType,
        title,
        startsOn,
        endsOn: endsOn || startsOn,
        targetGroupId: targetGroupId || undefined,
        targetRoles,
        notifyEmail,
        description: description.trim() || undefined,
      })
      if (!res.ok) {
        setMsg(res.message)
        return
      }
      setTitle('')
      setDescription('')
      setMsg('Saved to Academic Calendar.')
      router.refresh()
    })
  }

  return (
    <form onSubmit={onSubmit} className="space-y-4 rounded-sm border border-line bg-surface p-5">
      <h2 className="font-display text-lg text-ink">Add holiday or deadline</h2>
      <div className="grid gap-3 sm:grid-cols-4">
        <select
          value={itemType}
          onChange={(e) => setItemType(e.target.value as typeof itemType)}
          className="rounded-xs border border-line bg-paper px-3 py-2 text-[13px] text-ink"
        >
          <option value="holiday">Public Holiday</option>
          <option value="deadline">Deadline</option>
          <option value="exam">Exam / Viva</option>
          <option value="notice">Academic Notice</option>
        </select>
        <Input required value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Title" />
        <Input type="date" required value={startsOn} onChange={(e) => setStartsOn(e.target.value)} />
        <Input type="date" value={endsOn} onChange={(e) => setEndsOn(e.target.value)} placeholder="End date" />
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <select
          value={targetGroupId}
          onChange={(e) => setTargetGroupId(e.target.value)}
          className="rounded-xs border border-line bg-paper px-3 py-2 text-[13px] text-ink"
        >
          <option value="">All groups (or select a research group)</option>
          {groups.map((g) => (
            <option key={g.id} value={g.id}>
              {g.name}
            </option>
          ))}
        </select>
        <label className="flex items-center gap-2 text-[13px] text-ink">
          <input type="checkbox" checked={notifyEmail} onChange={(e) => setNotifyEmail(e.target.checked)} />
          Email targeted groups / roles
        </label>
      </div>
      <div className="flex flex-wrap gap-2">
        {ROLE_KEYS.map((r) => (
          <label key={r} className="flex items-center gap-1.5 rounded-xs border border-line px-2 py-1 text-[12px]">
            <input type="checkbox" checked={targetRoles.includes(r)} onChange={() => toggleRole(r)} />
            {roleLabel(r)}
          </label>
        ))}
      </div>
      <Textarea rows={2} value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Details (optional)" />
      {msg ? <p className="text-[12px] text-ink-600">{msg}</p> : null}
      <Button type="submit" size="sm" disabled={pending}>
        {pending ? 'Saving…' : 'Save to academic calendar'}
      </Button>
    </form>
  )
}
