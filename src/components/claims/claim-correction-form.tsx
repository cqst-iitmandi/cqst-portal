'use client'

import { useState, type FormEvent } from 'react'
import { useRouter } from 'next/navigation'
import { Plus, Trash2 } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Field } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Select } from '@/components/ui/select'
import { CLAIM_COPY } from '@/components/claims/copy'
import { resubmitClaimAction } from '@/server/actions/claims'

const CATEGORIES = [
  { value: 'travel', label: 'Travel' },
  { value: 'accommodation', label: 'Accommodation' },
  { value: 'registration', label: 'Registration fee' },
  { value: 'food', label: 'Food' },
  { value: 'local_transport', label: 'Local transport' },
  { value: 'materials', label: 'Materials' },
  { value: 'other', label: 'Other' },
] as const

export interface CorrectionItem {
  id: string
  description: string
  category: string
  amount: number
}

interface ItemRow {
  key: string
  /** Existing row id, or null for a bill added during this correction. */
  id: string | null
  description: string
  category: string
  amount: string
  file: File | null
}

function rowKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  return `row-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

function rowFrom(item: CorrectionItem): ItemRow {
  return {
    key: item.id,
    id: item.id,
    description: item.description,
    category: item.category,
    amount: String(item.amount),
    file: null,
  }
}

/**
 * The correction half of the return → correct → resubmit loop (0055).
 *
 * The reviewer's note is shown above this form by the page. Existing receipts
 * are kept unless a replacement file is chosen; a newly added bill must carry
 * one. Posting replaces the line items and records the resubmission in one
 * action, so a reviewer can never be handed a resubmitted claim whose items are
 * still the ones they returned.
 */
export function ClaimCorrectionForm({
  claimId,
  reference,
  items,
}: {
  claimId: string
  reference: string
  items: readonly CorrectionItem[]
}) {
  const router = useRouter()
  const [rows, setRows] = useState<ItemRow[]>(items.map(rowFrom))
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const total = rows.reduce((sum, row) => sum + (Number(row.amount) || 0), 0)

  function update(key: string, patch: Partial<ItemRow>) {
    setRows((current) =>
      current.map((row) => (row.key === key ? { ...row, ...patch } : row)),
    )
  }

  async function onSubmit(event: FormEvent) {
    event.preventDefault()
    setError(null)

    if (rows.length === 0) {
      setError('Keep at least one bill on the claim.')
      return
    }
    if (rows.some((row) => row.id === null && !row.file)) {
      setError('Every bill you add needs a receipt (JPEG, PNG or PDF, up to 10 MB).')
      return
    }

    setBusy(true)
    try {
      const formData = new FormData()
      formData.set(
        'items',
        JSON.stringify(
          rows.map((row) => ({
            id: row.id,
            description: row.description,
            category: row.category,
            amount: Number(row.amount),
          })),
        ),
      )

      rows.forEach((row, index) => {
        if (row.file) formData.set(`receipt_${index}`, row.file)
      })

      const result = await resubmitClaimAction(claimId, formData)
      if (!result.ok) {
        setError(result.message)
        return
      }

      router.refresh()
    } finally {
      setBusy(false)
    }
  }

  return (
    <form onSubmit={onSubmit} className="rounded-sm border border-gold bg-gold-50/40 p-4">
      <p className="text-stamp text-gold-700">Returned for correction</p>
      <p className="mt-1 text-[12px] leading-relaxed text-ink-600">
        Correct the bills or receipts below, then resubmit. The claim returns to the
        first approver as a new attempt; that approver is notified and every earlier
        decision stays in the trail.
      </p>

      <div className="mt-4 space-y-3">
        {rows.map((row, index) => (
          <div key={row.key} className="rounded-sm border border-line bg-surface p-3">
            <div className="mb-2 flex items-center justify-between">
              <p className="font-mono text-[11px] text-ink-400">Bill {index + 1}</p>
              {rows.length > 1 ? (
                <button
                  type="button"
                  onClick={() =>
                    setRows((current) => current.filter((entry) => entry.key !== row.key))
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
                <Field id={`desc-${row.key}`} label="Description" required>
                  <Input
                    id={`desc-${row.key}`}
                    value={row.description}
                    onChange={(event) =>
                      update(row.key, { description: event.target.value })
                    }
                    required
                  />
                </Field>
              </div>
              <div className="sm:col-span-3">
                <Field id={`cat-${row.key}`} label="Category">
                  <Select
                    id={`cat-${row.key}`}
                    value={row.category}
                    onChange={(event) => update(row.key, { category: event.target.value })}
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
                <Field id={`amt-${row.key}`} label="Amount" required>
                  <Input
                    id={`amt-${row.key}`}
                    type="number"
                    min="1"
                    step="0.01"
                    value={row.amount}
                    onChange={(event) => update(row.key, { amount: event.target.value })}
                    required
                  />
                </Field>
              </div>
              <div className="sm:col-span-12">
                <Field
                  id={`file-${row.key}`}
                  label={row.id ? 'Replace receipt (optional)' : 'Receipt'}
                  hint={
                    row.id
                      ? 'Leave empty to keep the receipt already on the claim.'
                      : 'JPEG, PNG or PDF · up to 10 MB'
                  }
                  required={row.id === null}
                >
                  <input
                    id={`file-${row.key}`}
                    type="file"
                    accept="image/jpeg,image/png,application/pdf"
                    onChange={(event) =>
                      update(row.key, { file: event.target.files?.[0] ?? null })
                    }
                    required={row.id === null}
                    className="block w-full rounded-xs border border-line bg-surface px-3 py-2 text-[12px] text-ink-600 file:mr-3 file:rounded-xs file:border-0 file:bg-ink file:px-2.5 file:py-1 file:text-[11px] file:text-paper"
                  />
                </Field>
              </div>
            </div>
          </div>
        ))}
      </div>

      <Button
        type="button"
        variant="outline"
        size="sm"
        className="mt-3"
        onClick={() => setRows((current) => [...current, makeEmpty()])}
      >
        <Plus aria-hidden="true" className="size-3.5" strokeWidth={1.75} />
        Add another bill
      </Button>

      {error ? (
        <p
          role="alert"
          className="mt-3 border-l-2 border-danger bg-danger-soft/40 px-3 py-2 text-[12px] text-danger"
        >
          {error}
        </p>
      ) : null}

      <div className="mt-4 flex flex-wrap items-center gap-3 border-t border-line pt-4">
        <Button type="submit" variant="gold" size="md" loading={busy}>
          {CLAIM_COPY.resubmit}
        </Button>
        <p className="text-[12px] text-ink-400">
          {rows.length} {rows.length === 1 ? 'line item' : 'line items'} · ₹
          {total.toLocaleString('en-IN')} · {reference}
        </p>
      </div>
    </form>
  )
}

function makeEmpty(): ItemRow {
  return {
    key: rowKey(),
    id: null,
    description: '',
    category: 'travel',
    amount: '',
    file: null,
  }
}
