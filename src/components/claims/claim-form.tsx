'use client'

import { useState, type FormEvent } from 'react'
import { useRouter } from 'next/navigation'
import { Plus, Trash2 } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Field } from '@/components/ui/field'
import { Input, Textarea } from '@/components/ui/input'
import { Select } from '@/components/ui/select'
import { createClaimAction } from '@/server/actions/claims'

const CATEGORIES = [
  { value: 'travel', label: 'Travel' },
  { value: 'accommodation', label: 'Accommodation' },
  { value: 'registration', label: 'Registration fee' },
  { value: 'food', label: 'Food' },
  { value: 'local_transport', label: 'Local transport' },
  { value: 'materials', label: 'Materials' },
  { value: 'other', label: 'Other' },
] as const

type ClaimKind = 'bill' | 'contingency'

interface ItemDraft {
  key: string
  description: string
  category: string
  amount: string
  file: File | null
}

function makeItem(key: string): ItemDraft {
  return {
    key,
    description: '',
    category: 'travel',
    amount: '',
    file: null,
  }
}

/**
 * `crypto.randomUUID` exists only in a secure context, and the portal is served
 * over plain HTTP on the campus LAN. Fall back to a non-cryptographic key; it is
 * only a React list key.
 */
function rowKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  return `row-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

export interface ClaimFormProps {
  /** True for the office and super admin. */
  canRaiseFor: boolean
  /** True when the caller does not hold a claimant role and must pick a member. */
  requireOnBehalfOf?: boolean
  people: ReadonlyArray<{ id: string; full_name: string; email: string }>
}

export function ClaimForm({
  canRaiseFor,
  requireOnBehalfOf = false,
  people,
}: ClaimFormProps) {
  const router = useRouter()
  const [kind, setKind] = useState<ClaimKind>('bill')
  const [scheme, setScheme] = useState('')
  const [onBehalfOf, setOnBehalfOf] = useState('')
  const [raisedByNote, setRaisedByNote] = useState('')
  const [title, setTitle] = useState('')
  const [purpose, setPurpose] = useState('')
  const [incurredOn, setIncurredOn] = useState('')
  const [items, setItems] = useState<ItemDraft[]>([makeItem('initial')])
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const total = items.reduce((sum, item) => sum + (Number(item.amount) || 0), 0)

  function update(key: string, patch: Partial<ItemDraft>) {
    setItems((current) =>
      current.map((item) => (item.key === key ? { ...item, ...patch } : item)),
    )
  }

  async function onSubmit(event: FormEvent) {
    event.preventDefault()
    setError(null)

    if (items.some((item) => !item.file)) {
      setError('Every bill needs a receipt (JPEG, PNG or PDF, up to 10 MB).')
      return
    }

    if (requireOnBehalfOf && !onBehalfOf) {
      setError('Select the member this claim is raised for.')
      return
    }

    if (kind === 'contingency' && scheme.trim().length < 3) {
      setError('Name the contingency scheme this claim is charged to.')
      return
    }

    if (canRaiseFor && (onBehalfOf || requireOnBehalfOf) && raisedByNote.trim().length < 5) {
      setError('Say why you are raising this bill on their behalf.')
      return
    }

    setBusy(true)
    try {
      const formData = new FormData()
      formData.set('kind', kind)
      formData.set('scheme', kind === 'contingency' ? scheme : '')
      formData.set('title', title)
      formData.set('purpose', purpose)
      formData.set('incurredOn', incurredOn)
      if (onBehalfOf) {
        formData.set('onBehalfOf', onBehalfOf)
        formData.set('raisedByNote', raisedByNote)
      }
      formData.set(
        'items',
        JSON.stringify(
          items.map((item) => ({
            description: item.description,
            category: item.category,
            amount: Number(item.amount),
          })),
        ),
      )

      items.forEach((item, index) => {
        if (item.file) formData.set(`receipt_${index}`, item.file)
      })

      const result = await createClaimAction(formData)
      if (!result.ok) {
        setError(result.message)
        return
      }

      router.push(`/claims/${result.id}`)
      router.refresh()
    } finally {
      setBusy(false)
    }
  }

  return (
    <form onSubmit={onSubmit} className="space-y-6">
      <div className="rounded-sm border border-line bg-surface p-4">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field
            id="kind"
            label="Claim type"
            hint="Contingency claims are charged to a research scheme rather than a single event."
          >
            <Select
              id="kind"
              value={kind}
              onChange={(event) =>
                setKind(event.target.value === 'contingency' ? 'contingency' : 'bill')
              }
            >
              <option value="bill">Bill</option>
              <option value="contingency">Contingency</option>
            </Select>
          </Field>

          {kind === 'contingency' ? (
            <Field
              id="scheme"
              label="Scheme"
              required
              hint="The funding scheme this contingency is charged to."
            >
              <Input
                id="scheme"
                value={scheme}
                onChange={(event) => setScheme(event.target.value)}
                placeholder="e.g. ANRF/CRG/2024/000123"
                maxLength={200}
                required
              />
            </Field>
          ) : null}
        </div>
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <Field id="title" label="What is this claim for?" required>
          <Input
            id="title"
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            placeholder="Winter school travel, December"
            required
          />
        </Field>
        <Field id="incurredOn" label="Date incurred" required>
          <Input
            id="incurredOn"
            type="date"
            value={incurredOn}
            onChange={(event) => setIncurredOn(event.target.value)}
            required
          />
        </Field>
      </div>

      {canRaiseFor ? (
        <div className="rounded-sm border border-gold/50 bg-gold-50/40 p-4">
          <p className="text-stamp text-gold-700">On behalf</p>
          <p className="mt-1 text-[11px] leading-relaxed text-ink-500">
            Use this when a bill belongs to someone else. The record will be
            watermarked with your name and the reason.
          </p>

          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            <Field
              id="onBehalfOf"
              label="Raising for"
              required={requireOnBehalfOf}
              hint={
                requireOnBehalfOf
                  ? 'Required: your role submits bills on behalf of members only.'
                  : 'Leave as myself for your own bills.'
              }
            >
              <Select
                id="onBehalfOf"
                value={onBehalfOf}
                onChange={(event) => setOnBehalfOf(event.target.value)}
                required={requireOnBehalfOf}
              >
                <option value="">
                  {requireOnBehalfOf ? 'Select a member' : 'Myself'}
                </option>
                {people.map((person) => (
                  <option key={person.id} value={person.id}>
                    {person.full_name} — {person.email}
                  </option>
                ))}
              </Select>
            </Field>

            {onBehalfOf || requireOnBehalfOf ? (
              <Field id="raisedByNote" label="Reason" required>
                <Input
                  id="raisedByNote"
                  value={raisedByNote}
                  onChange={(event) => setRaisedByNote(event.target.value)}
                  placeholder="Entered at the student's request"
                  required={requireOnBehalfOf}
                />
              </Field>
            ) : null}
          </div>
        </div>
      ) : null}

      <Field id="purpose" label="Purpose" hint="Optional context for the approver.">
        <Textarea
          id="purpose"
          rows={2}
          value={purpose}
          onChange={(event) => setPurpose(event.target.value)}
        />
      </Field>

      <div className="space-y-3">
        <div className="flex items-center justify-between">
          <p className="text-stamp text-ink-400">Bills</p>
          <p className="tnum font-mono text-[12px] text-ink">
            ₹{total.toLocaleString('en-IN')}
          </p>
        </div>

        {items.map((item, index) => (
          <div key={item.key} className="rounded-sm border border-line bg-surface p-4">
            <div className="mb-3 flex items-center justify-between">
              <p className="font-mono text-[11px] text-ink-400">
                Bill {index + 1}
              </p>
              {items.length > 1 ? (
                <button
                  type="button"
                  onClick={() =>
                    setItems((current) => current.filter((row) => row.key !== item.key))
                  }
                  className="inline-flex items-center gap-1 rounded-xs text-[11px] text-ink-400 hover:text-danger"
                >
                  <Trash2 aria-hidden="true" className="size-3.5" strokeWidth={1.75} />
                  Remove
                </button>
              ) : null}
            </div>

            <div className="grid gap-3 sm:grid-cols-12">
              <div className="sm:col-span-6">
                <Field id={`desc-${item.key}`} label="Description" required>
                  <Input
                    id={`desc-${item.key}`}
                    value={item.description}
                    onChange={(event) =>
                      update(item.key, { description: event.target.value })
                    }
                    required
                  />
                </Field>
              </div>
              <div className="sm:col-span-3">
                <Field id={`cat-${item.key}`} label="Category">
                  <Select
                    id={`cat-${item.key}`}
                    value={item.category}
                    onChange={(event) =>
                      update(item.key, { category: event.target.value })
                    }
                  >
                    {CATEGORIES.map((category) => (
                      <option key={category.value} value={category.value}>
                        {category.label}
                      </option>
                    ))}
                  </Select>
                </Field>
              </div>
              <div className="sm:col-span-3">
                <Field id={`amt-${item.key}`} label="Amount" required>
                  <Input
                    id={`amt-${item.key}`}
                    type="number"
                    min="1"
                    step="0.01"
                    value={item.amount}
                    onChange={(event) =>
                      update(item.key, { amount: event.target.value })
                    }
                    required
                  />
                </Field>
              </div>
              <div className="sm:col-span-12">
                <Field
                  id={`file-${item.key}`}
                  label="Receipt"
                  hint="JPEG, PNG or PDF · up to 10 MB"
                  required
                >
                  <input
                    id={`file-${item.key}`}
                    type="file"
                    accept="image/jpeg,image/png,application/pdf"
                    onChange={(event) =>
                      update(item.key, { file: event.target.files?.[0] ?? null })
                    }
                    className="block w-full rounded-xs border border-line bg-surface px-3 py-2 text-[12px] text-ink-600 file:mr-3 file:rounded-xs file:border-0 file:bg-ink file:px-2.5 file:py-1 file:text-[11px] file:text-paper"
                    required
                  />
                </Field>
              </div>
            </div>
          </div>
        ))}

        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => setItems((current) => [...current, makeItem(rowKey())])}
        >
          <Plus aria-hidden="true" className="size-3.5" strokeWidth={1.75} />
          Add another bill
        </Button>
      </div>

      {error ? (
        <p
          role="alert"
          className="border-l-2 border-danger bg-danger-soft/40 px-3 py-2 text-[12px] text-danger"
        >
          {error}
        </p>
      ) : null}

      <div className="flex items-center gap-3 border-t border-line pt-5">
        <Button type="submit" variant="primary" size="lg" loading={busy}>
          {kind === 'contingency' ? 'Submit contingency claim' : 'Submit bills'}
        </Button>
        <p className="text-[12px] text-ink-400">
          {items.length} {items.length === 1 ? 'line item' : 'line items'} · ₹
          {total.toLocaleString('en-IN')}
        </p>
      </div>
    </form>
  )
}
