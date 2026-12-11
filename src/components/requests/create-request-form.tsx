'use client'

import { useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'

import { Button } from '@/components/ui/button'
import { Field } from '@/components/ui/field'
import { Input, Textarea } from '@/components/ui/input'
import { Select } from '@/components/ui/select'
import {
  REQUEST_CATEGORIES,
  REQUEST_COPY,
  REQUEST_CURRENCIES,
  requestCategoryHint,
  type OfficeRequestCategory,
} from '@/components/requests/copy'
import { createOfficeRequestAction } from '@/server/actions/office-requests'

/**
 * The raise form. Amounts and dates stay strings here: the server action is the
 * only place that turns them into a number or a date, and re-validates them.
 */
export function CreateRequestForm() {
  const router = useRouter()
  const [pending, startTransition] = useTransition()

  const [title, setTitle] = useState('')
  const [category, setCategory] = useState<OfficeRequestCategory>('arrangement')
  const [neededBy, setNeededBy] = useState('')
  const [estimatedCost, setEstimatedCost] = useState('')
  const [currency, setCurrency] = useState<string>('INR')
  const [description, setDescription] = useState('')
  const [justification, setJustification] = useState('')
  const [error, setError] = useState<string | null>(null)

  function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setError(null)

    startTransition(async () => {
      const result = await createOfficeRequestAction({
        title,
        category,
        neededBy,
        estimatedCost,
        currency,
        description,
        justification,
      })

      if (!result.ok) {
        setError(result.message)
        return
      }

      setTitle('')
      setDescription('')
      setJustification('')
      setNeededBy('')
      setEstimatedCost('')

      if (result.id) {
        router.push(`/requests/${result.id}`)
        router.refresh()
      } else {
        router.refresh()
      }
    })
  }

  const copy = REQUEST_COPY.form

  return (
    <form
      onSubmit={onSubmit}
      className="space-y-4 rounded-sm border border-line bg-surface p-5"
      noValidate
    >
      <div>
        <h2 className="font-display text-lg text-ink">{copy.title}</h2>
        <p className="mt-1 max-w-2xl text-[12px] leading-relaxed text-ink-500">
          {copy.hint}
        </p>
      </div>

      <Field id="request-title" label={copy.titleLabel} required>
        <Input
          id="request-title"
          name="title"
          required
          maxLength={200}
          value={title}
          onChange={(event) => setTitle(event.target.value)}
          placeholder={copy.titlePlaceholder}
        />
      </Field>

      <div className="grid gap-4 sm:grid-cols-2">
        <Field
          id="request-category"
          label={copy.categoryLabel}
          hint={requestCategoryHint(category)}
          required
        >
          <Select
            id="request-category"
            name="category"
            value={category}
            onChange={(event) =>
              setCategory(event.target.value as OfficeRequestCategory)
            }
          >
            {REQUEST_CATEGORIES.map((entry) => (
              <option key={entry.value} value={entry.value}>
                {entry.label}
              </option>
            ))}
          </Select>
        </Field>

        <Field
          id="request-needed-by"
          label={copy.neededByLabel}
          hint={copy.neededByHint}
        >
          <Input
            id="request-needed-by"
            name="neededBy"
            type="date"
            value={neededBy}
            onChange={(event) => setNeededBy(event.target.value)}
          />
        </Field>
      </div>

      <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_8rem]">
        <Field id="request-cost" label={copy.costLabel} hint={copy.costHint}>
          <Input
            id="request-cost"
            name="estimatedCost"
            type="number"
            inputMode="decimal"
            min="0"
            step="0.01"
            value={estimatedCost}
            onChange={(event) => setEstimatedCost(event.target.value)}
            placeholder="25000"
          />
        </Field>

        <Field id="request-currency" label={copy.currencyLabel}>
          <Select
            id="request-currency"
            name="currency"
            value={currency}
            onChange={(event) => setCurrency(event.target.value)}
          >
            {REQUEST_CURRENCIES.map((code) => (
              <option key={code} value={code}>
                {code}
              </option>
            ))}
          </Select>
        </Field>
      </div>

      <Field id="request-description" label={copy.descriptionLabel} required>
        <Textarea
          id="request-description"
          name="description"
          required
          rows={5}
          maxLength={8000}
          value={description}
          onChange={(event) => setDescription(event.target.value)}
          placeholder={copy.descriptionPlaceholder}
        />
      </Field>

      <Field
        id="request-justification"
        label={copy.justificationLabel}
        hint={copy.justificationHint}
      >
        <Textarea
          id="request-justification"
          name="justification"
          rows={3}
          maxLength={4000}
          value={justification}
          onChange={(event) => setJustification(event.target.value)}
          placeholder={copy.justificationPlaceholder}
        />
      </Field>

      {error ? (
        <p role="alert" className="text-[12px] leading-relaxed text-danger">
          {error}
        </p>
      ) : null}

      <Button type="submit" disabled={pending}>
        {pending ? copy.submitting : copy.submit}
      </Button>
    </form>
  )
}
