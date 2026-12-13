'use client'

import { useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { Button } from '@/components/ui/button'
import { Input, Textarea } from '@/components/ui/input'
import {
  createWorkspaceTaskAction,
  updateWorkspaceTaskAction,
} from '@/server/actions/tasks'

export interface TaskCardItem {
  id: string
  title: string
  description: string | null
  category: 'task' | 'deadline' | 'submission' | 'reading' | 'assignment'
  status: 'todo' | 'in_progress' | 'review' | 'done'
  priority: 'low' | 'normal' | 'high' | 'urgent'
  due_at: string | null
  submission_note: string | null
  submission_url: string | null
  /** True for a todo with no group and no project: visible only to owner/assignee. */
  personal: boolean
}

const COLUMNS: Array<{ key: TaskCardItem['status']; label: string }> = [
  { key: 'todo', label: 'To Do' },
  { key: 'in_progress', label: 'In Progress' },
  { key: 'review', label: 'Review / Submitted' },
  { key: 'done', label: 'Done' },
]

export function NewTaskForm({
  groups,
  projects,
  people,
  canAssign,
}: {
  groups: Array<{ id: string; name: string }>
  projects: Array<{ id: string; code: string; title: string }>
  people: Array<{ id: string; full_name: string }>
  canAssign: boolean
}) {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [title, setTitle] = useState('')
  const [category, setCategory] = useState<TaskCardItem['category']>('task')
  const [priority, setPriority] = useState<TaskCardItem['priority']>('normal')
  const [dueAt, setDueAt] = useState('')
  const [groupId, setGroupId] = useState('')
  const [projectId, setProjectId] = useState('')
  const [assignedTo, setAssignedTo] = useState('')
  const [description, setDescription] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  function onSubmit(e: React.FormEvent) {
    e.preventDefault()
    setError(null)
    setNotice(null)
    startTransition(async () => {
      try {
        const res = await createWorkspaceTaskAction({
          title,
          category,
          priority,
          dueAt: dueAt || undefined,
          groupId: groupId || undefined,
          projectId: projectId || undefined,
          assignedTo: assignedTo || undefined,
          description: description.trim() || undefined,
        })
        if (!res.ok) {
          setError(res.message)
          return
        }
        setTitle('')
        setDescription('')
        setNotice('Task added to board.')
        router.refresh()
      } catch {
        // A network failure is not "nothing happened": say so (audit 08 §26).
        setError('The task could not be added. Check your connection and try again.')
      }
    })
  }

  return (
    <form
      onSubmit={onSubmit}
      className="space-y-3 rounded-sm border border-line bg-surface p-5"
    >
      <h2 className="font-display text-lg text-ink">New task / deadline / reading</h2>
      <div className="grid gap-3 sm:grid-cols-4">
        <Input
          required
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="Task or deadline title"
        />
        <select
          value={category}
          onChange={(e) => setCategory(e.target.value as TaskCardItem['category'])}
          className="rounded-xs border border-line bg-paper px-3 py-2 text-[13px] text-ink"
        >
          <option value="task">Task</option>
          <option value="deadline">Deadline</option>
          <option value="submission">Submission</option>
          <option value="reading">Reading</option>
          <option value="assignment">Assignment</option>
        </select>
        <select
          value={priority}
          onChange={(e) => setPriority(e.target.value as TaskCardItem['priority'])}
          className="rounded-xs border border-line bg-paper px-3 py-2 text-[13px] text-ink"
        >
          <option value="low">Low</option>
          <option value="normal">Normal</option>
          <option value="high">High</option>
          <option value="urgent">Urgent</option>
        </select>
        <Input
          type="datetime-local"
          value={dueAt}
          onChange={(e) => setDueAt(e.target.value)}
        />
      </div>
      {canAssign ? (
        <div className="grid gap-3 sm:grid-cols-3">
          <select
            value={groupId}
            onChange={(e) => setGroupId(e.target.value)}
            className="rounded-xs border border-line bg-paper px-3 py-2 text-[13px] text-ink"
          >
            <option value="">Group (optional)</option>
            {groups.map((g) => (
              <option key={g.id} value={g.id}>
                {g.name}
              </option>
            ))}
          </select>
          <select
            value={projectId}
            onChange={(e) => setProjectId(e.target.value)}
            className="rounded-xs border border-line bg-paper px-3 py-2 text-[13px] text-ink"
          >
            <option value="">Project (optional)</option>
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.code} — {p.title}
              </option>
            ))}
          </select>
          <select
            value={assignedTo}
            onChange={(e) => setAssignedTo(e.target.value)}
            className="rounded-xs border border-line bg-paper px-3 py-2 text-[13px] text-ink"
          >
            <option value="">Assignee (optional)</option>
            {people.map((u) => (
              <option key={u.id} value={u.id}>
                {u.full_name}
              </option>
            ))}
          </select>
        </div>
      ) : null}
      <Textarea
        rows={2}
        value={description}
        onChange={(e) => setDescription(e.target.value)}
        placeholder="Instructions, reading reference, or deliverables…"
      />
      {error ? (
        <p
          role="alert"
          className="border-l-2 border-danger bg-danger-soft/40 px-3 py-2 text-[12px] text-danger"
        >
          {error}
        </p>
      ) : null}
      {notice ? (
        <p role="status" className="text-[12px] text-ink-600">
          {notice}
        </p>
      ) : null}
      <Button type="submit" size="sm" disabled={pending}>
        {pending ? 'Adding…' : 'Add to board'}
      </Button>
    </form>
  )
}

export function KanbanBoard({ tasks }: { tasks: TaskCardItem[] }) {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [activeSubmitId, setActiveSubmitId] = useState<string | null>(null)
  const [subNote, setSubNote] = useState('')
  const [subUrl, setSubUrl] = useState('')
  const [error, setError] = useState<string | null>(null)

  function move(taskId: string, status: TaskCardItem['status']) {
    setError(null)
    startTransition(async () => {
      try {
        const result = await updateWorkspaceTaskAction({ taskId, status })
        if (!result.ok) {
          setError(result.message)
          return
        }
        router.refresh()
      } catch {
        setError('The task could not be moved. Check your connection and try again.')
      }
    })
  }

  function submitWork(e: React.FormEvent, taskId: string) {
    e.preventDefault()
    setError(null)
    startTransition(async () => {
      try {
        const result = await updateWorkspaceTaskAction({
          taskId,
          status: 'review',
          submissionNote: subNote.trim() || undefined,
          submissionUrl: subUrl.trim() || undefined,
        })
        if (!result.ok) {
          setError(result.message)
          return
        }
        setActiveSubmitId(null)
        setSubNote('')
        setSubUrl('')
        router.refresh()
      } catch {
        setError(
          'The submission could not be saved. Check your connection and try again.',
        )
      }
    })
  }

  return (
    <div className="space-y-3">
      {error ? (
        <p
          role="alert"
          className="rounded-xs border border-line bg-surface px-3 py-2 text-[12px] text-danger"
        >
          {error}
        </p>
      ) : null}
      <div className="grid gap-4 lg:grid-cols-4">
        {COLUMNS.map((col) => {
          const items = tasks.filter((t) => t.status === col.key)
          return (
            <div
              key={col.key}
              className="space-y-3 rounded-sm border border-line bg-surface p-3.5"
            >
              <div className="flex items-center justify-between border-b border-line pb-2">
                <h3 className="text-[13px] font-semibold text-ink">{col.label}</h3>
                <span className="font-mono text-[11px] text-ink-400">{items.length}</span>
              </div>
              <div className="space-y-2.5">
                {items.map((t) => (
                  <div
                    key={t.id}
                    className="space-y-2 rounded-xs border border-line bg-paper p-3 text-[12px]"
                  >
                    <p className="font-mono text-[10px] text-gold-700 uppercase">
                      {t.category} · {t.priority}
                      {t.personal ? ' · personal' : ''}
                    </p>
                    <p className="font-medium text-ink">{t.title}</p>
                    {t.description ? (
                      <p className="line-clamp-2 text-[11px] text-ink-500">
                        {t.description}
                      </p>
                    ) : null}
                    {t.due_at ? (
                      <p className="font-mono text-[10px] text-ink-400">
                        Due:{' '}
                        {new Date(t.due_at).toLocaleDateString('en-IN', {
                          timeZone: 'Asia/Kolkata',
                        })}
                      </p>
                    ) : null}
                    {t.submission_note || t.submission_url ? (
                      <div className="rounded-xs border border-line bg-surface p-2 text-[11px] text-ink-600">
                        {t.submission_note ? <p>{t.submission_note}</p> : null}
                        {t.submission_url ? (
                          <a
                            href={t.submission_url}
                            target="_blank"
                            rel="noreferrer"
                            className="underline"
                          >
                            Submission link
                          </a>
                        ) : null}
                      </div>
                    ) : null}
                    <div className="flex items-center gap-1.5">
                      <select
                        aria-label={`Move ${t.title}`}
                        disabled={pending}
                        value={t.status}
                        onChange={(e) =>
                          move(t.id, e.target.value as TaskCardItem['status'])
                        }
                        className="flex-1 rounded-xs border border-line bg-surface px-2 py-1 text-[11px] text-ink"
                      >
                        {COLUMNS.map((c) => (
                          <option key={c.key} value={c.key}>
                            Move to: {c.label}
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        onClick={() =>
                          setActiveSubmitId(activeSubmitId === t.id ? null : t.id)
                        }
                        className="rounded-xs border border-line bg-surface px-2 py-1 text-[11px] text-ink hover:bg-gold-100"
                      >
                        Submit
                      </button>
                    </div>
                    {activeSubmitId === t.id ? (
                      <form
                        onSubmit={(e) => submitWork(e, t.id)}
                        className="space-y-1.5 pt-1"
                      >
                        <Input
                          value={subNote}
                          onChange={(e) => setSubNote(e.target.value)}
                          placeholder="Submission note…"
                          className="h-7 text-[11px]"
                        />
                        <Input
                          value={subUrl}
                          onChange={(e) => setSubUrl(e.target.value)}
                          placeholder="Link (Drive/Git/PDF)"
                          className="h-7 text-[11px]"
                        />
                        <Button type="submit" size="sm" disabled={pending}>
                          Send for review
                        </Button>
                      </form>
                    ) : null}
                  </div>
                ))}
              </div>
            </div>
          )
        })}
      </div>
    </div>
  )
}
