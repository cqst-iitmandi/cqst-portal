'use client'

import { useRouter } from 'next/navigation'
import { useState, type FormEvent } from 'react'
import { Check, Lock } from 'lucide-react'

import { Button } from '@/components/ui/button'
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import { Checkbox } from '@/components/ui/checkbox'
import { Field, fieldDescribedBy } from '@/components/ui/field'
import { Input, Textarea } from '@/components/ui/input'
import { Select } from '@/components/ui/select'
import {
  BLOOD_GROUPS,
  GENDERS,
  GENDER_LABELS,
  type Gender,
} from '@/components/profile/options'
import { PROFILE_COPY } from '@/components/profile/copy'
import { updateOwnProfile } from '@/server/actions/profile'

export interface ProfileFormProps {
  fullName: string
  displayName: string | null
  roleTitle: string | null
  department: string | null
  gender: Gender | null
  bloodGroup: string | null
  dateOfBirth: string | null
  phone: string | null
  address: string | null
  emergencyContact: string | null
  bankNameOnFile: boolean
  bankAccountHint: string | null
  bankIfscHint: string | null
  canEdit: boolean
}

interface FormState {
  fullName: string
  displayName: string
  roleTitle: string
  department: string
  gender: string
  bloodGroup: string
  dateOfBirth: string
  phone: string
  address: string
  emergencyContact: string
  bankName: string
  bankAccount: string
  bankIfsc: string
  clearPayment: boolean
}

type Notice = { ok: boolean; text: string }

/**
 * Editable personal, contact and payment details.
 *
 * Payment inputs start empty on purpose: the stored values are never sent back
 * to the browser. Leaving them blank keeps what is on file; entering a value
 * replaces it, and the checkbox erases all three.
 */
export function ProfileForm(props: ProfileFormProps) {
  const router = useRouter()
  const [form, setForm] = useState<FormState>(() => ({
    fullName: props.fullName,
    displayName: props.displayName ?? '',
    roleTitle: props.roleTitle ?? '',
    department: props.department ?? '',
    gender: props.gender ?? '',
    bloodGroup: props.bloodGroup ?? '',
    dateOfBirth: props.dateOfBirth?.slice(0, 10) ?? '',
    phone: props.phone ?? '',
    address: props.address ?? '',
    emergencyContact: props.emergencyContact ?? '',
    bankName: '',
    bankAccount: '',
    bankIfsc: '',
    clearPayment: false,
  }))
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<Notice | null>(null)

  const disabled = !props.canEdit

  function update<K extends keyof FormState>(key: K, value: FormState[K]) {
    setForm((current) => ({ ...current, [key]: value }))
  }

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (disabled) return

    setBusy(true)
    setNotice(null)

    const trimmedBankName = form.bankName.trim()
    const trimmedBankAccount = form.bankAccount.trim()
    const trimmedBankIfsc = form.bankIfsc.trim()

    try {
      const result = await updateOwnProfile({
        fullName: form.fullName,
        displayName: form.displayName,
        roleTitle: form.roleTitle,
        department: form.department,
        gender: form.gender,
        bloodGroup: form.bloodGroup,
        dateOfBirth: form.dateOfBirth,
        phone: form.phone,
        address: form.address,
        emergencyContact: form.emergencyContact,
        clearPayment: form.clearPayment,
        bankName: trimmedBankName ? trimmedBankName : undefined,
        bankAccount: trimmedBankAccount ? trimmedBankAccount : undefined,
        bankIfsc: trimmedBankIfsc ? trimmedBankIfsc : undefined,
      })

      setNotice({
        ok: result.ok,
        text: result.message ?? (result.ok ? PROFILE_COPY.saved : 'Could not save.'),
      })

      if (result.ok) {
        setForm((current) => ({
          ...current,
          bankName: '',
          bankAccount: '',
          bankIfsc: '',
          clearPayment: false,
        }))
        router.refresh()
      }
    } catch {
      setNotice({ ok: false, text: 'Could not save. Check your connection and try again.' })
    } finally {
      setBusy(false)
    }
  }

  return (
    <form onSubmit={onSubmit} className="space-y-5">
      {disabled ? (
        <p className="flex items-start gap-2 border-l-2 border-warning bg-warning-soft/40 px-3 py-2 text-[12px] leading-relaxed text-ink">
          <Lock aria-hidden="true" strokeWidth={1.75} className="mt-px size-3.5 shrink-0" />
          Personal details are read-only while your account is not active. Contact the CQST
          office to make a correction.
        </p>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle>{PROFILE_COPY.personalTitle}</CardTitle>
          <CardDescription>{PROFILE_COPY.personalHint}</CardDescription>
        </CardHeader>

        <CardContent className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field id="fullName" label={PROFILE_COPY.fullName} required>
              <Input
                id="fullName"
                name="fullName"
                value={form.fullName}
                onChange={(event) => update('fullName', event.target.value)}
                autoComplete="name"
                required
                disabled={disabled}
              />
            </Field>

            <Field
              id="displayName"
              label={PROFILE_COPY.displayName}
              hint={PROFILE_COPY.displayNameHint}
            >
              <Input
                id="displayName"
                name="displayName"
                value={form.displayName}
                onChange={(event) => update('displayName', event.target.value)}
                autoComplete="nickname"
                disabled={disabled}
              />
            </Field>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <Field
              id="roleTitle"
              label={PROFILE_COPY.roleTitle}
              hint={PROFILE_COPY.roleTitleHint}
            >
              <Input
                id="roleTitle"
                name="roleTitle"
                value={form.roleTitle}
                onChange={(event) => update('roleTitle', event.target.value)}
                autoComplete="organization-title"
                disabled={disabled}
              />
            </Field>

            <Field id="department" label={PROFILE_COPY.department}>
              <Input
                id="department"
                name="department"
                value={form.department}
                onChange={(event) => update('department', event.target.value)}
                autoComplete="organization"
                disabled={disabled}
              />
            </Field>
          </div>

          <div className="grid gap-4 sm:grid-cols-3">
            <Field id="gender" label={PROFILE_COPY.gender}>
              <Select
                id="gender"
                name="gender"
                value={form.gender}
                onChange={(event) => update('gender', event.target.value)}
                disabled={disabled}
              >
                <option value="">{PROFILE_COPY.genderUnstated}</option>
                {GENDERS.map((gender) => (
                  <option key={gender} value={gender}>
                    {GENDER_LABELS[gender]}
                  </option>
                ))}
              </Select>
            </Field>

            <Field id="bloodGroup" label={PROFILE_COPY.bloodGroup}>
              <Select
                id="bloodGroup"
                name="bloodGroup"
                value={form.bloodGroup}
                onChange={(event) => update('bloodGroup', event.target.value)}
                disabled={disabled}
              >
                <option value="">{PROFILE_COPY.bloodGroupUnstated}</option>
                {BLOOD_GROUPS.map((group) => (
                  <option key={group} value={group}>
                    {group}
                  </option>
                ))}
              </Select>
            </Field>

            <Field id="dateOfBirth" label={PROFILE_COPY.dateOfBirth}>
              <Input
                id="dateOfBirth"
                name="dateOfBirth"
                type="date"
                value={form.dateOfBirth}
                onChange={(event) => update('dateOfBirth', event.target.value)}
                autoComplete="bday"
                disabled={disabled}
              />
            </Field>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Contact</CardTitle>
          <CardDescription>
            Kept encrypted and shown only to you and the office.
          </CardDescription>
        </CardHeader>

        <CardContent className="space-y-4">
          <Field
            id="phone"
            label={PROFILE_COPY.phone}
            hint={PROFILE_COPY.phoneHint}
          >
            <Input
              id="phone"
              name="phone"
              type="tel"
              value={form.phone}
              onChange={(event) => update('phone', event.target.value)}
              autoComplete="tel"
              inputMode="numeric"
              pattern="[0-9]{10}"
              maxLength={10}
              disabled={disabled}
            />
          </Field>

          <Field id="address" label={PROFILE_COPY.address}>
            <Textarea
              id="address"
              name="address"
              value={form.address}
              onChange={(event) => update('address', event.target.value)}
              autoComplete="street-address"
              rows={3}
              disabled={disabled}
            />
          </Field>

          <Field
            id="emergencyContact"
            label={PROFILE_COPY.emergencyContact}
            hint={PROFILE_COPY.emergencyContactHint}
          >
            <Input
              id="emergencyContact"
              name="emergencyContact"
              value={form.emergencyContact}
              onChange={(event) => update('emergencyContact', event.target.value)}
              disabled={disabled}
            />
          </Field>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{PROFILE_COPY.paymentTitle}</CardTitle>
          <CardDescription>{PROFILE_COPY.paymentHint}</CardDescription>
        </CardHeader>

        <CardContent className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field
              id="bankAccount"
              label={PROFILE_COPY.bankAccount}
              hint={
                <span className="flex flex-wrap items-center gap-1.5">
                  <span className="font-mono text-[11px] text-ink-500">
                    {props.bankAccountHint ?? PROFILE_COPY.bankNotOnFile}
                  </span>
                  <span>{PROFILE_COPY.bankReplaceHint}</span>
                </span>
              }
            >
              <Input
                id="bankAccount"
                name="bankAccount"
                value={form.bankAccount}
                onChange={(event) => update('bankAccount', event.target.value)}
                placeholder={PROFILE_COPY.bankAccountPlaceholder}
                autoComplete="off"
                inputMode="numeric"
                disabled={disabled || form.clearPayment}
              />
            </Field>

            <Field
              id="bankIfsc"
              label={PROFILE_COPY.bankIfsc}
              hint={
                <span className="flex flex-wrap items-center gap-1.5">
                  <span className="font-mono text-[11px] text-ink-500">
                    {props.bankIfscHint ?? PROFILE_COPY.bankNotOnFile}
                  </span>
                  <span>{PROFILE_COPY.bankReplaceHint}</span>
                </span>
              }
            >
              <Input
                id="bankIfsc"
                name="bankIfsc"
                value={form.bankIfsc}
                onChange={(event) => update('bankIfsc', event.target.value)}
                placeholder={PROFILE_COPY.bankIfscPlaceholder}
                autoComplete="off"
                className="uppercase"
                disabled={disabled || form.clearPayment}
              />
            </Field>
          </div>

          <Field
            id="bankName"
            label={PROFILE_COPY.bankName}
            hint={
              <span className="flex flex-wrap items-center gap-1.5">
                <span>
                  {props.bankNameOnFile ? PROFILE_COPY.bankOnFile : PROFILE_COPY.bankNotOnFile}
                </span>
                <span>{PROFILE_COPY.bankReplaceHint}</span>
              </span>
            }
          >
            <Input
              id="bankName"
              name="bankName"
              value={form.bankName}
              onChange={(event) => update('bankName', event.target.value)}
              placeholder={PROFILE_COPY.bankNamePlaceholder}
              autoComplete="off"
              disabled={disabled || form.clearPayment}
            />
          </Field>

          <div className="flex items-start gap-2.5 border-t border-line pt-4">
            <Checkbox
              id="clearPayment"
              name="clearPayment"
              checked={form.clearPayment}
              onChange={(event) => update('clearPayment', event.target.checked)}
              disabled={disabled}
              aria-describedby={fieldDescribedBy('clearPayment', { hint: true })}
            />
            <div className="min-w-0">
              <label
                htmlFor="clearPayment"
                className="block text-[13px] font-medium text-ink"
              >
                {PROFILE_COPY.clearPayment}
              </label>
              <p id="clearPayment-hint" className="mt-0.5 text-[12px] leading-relaxed text-ink-400">
                {PROFILE_COPY.clearPaymentHint}
              </p>
            </div>
          </div>
        </CardContent>
      </Card>

      {notice ? (
        <p
          role="status"
          className={
            notice.ok
              ? 'flex items-center gap-2 border-l-2 border-success bg-success-soft/50 px-3 py-2 text-[12px] text-success'
              : 'border-l-2 border-danger bg-danger-soft/40 px-3 py-2 text-[12px] text-danger'
          }
        >
          {notice.ok ? <Check aria-hidden="true" className="size-3.5" /> : null}
          {notice.text}
        </p>
      ) : null}

      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-line pt-5">
        <Button type="submit" variant="primary" loading={busy} disabled={disabled}>
          {busy ? PROFILE_COPY.saving : PROFILE_COPY.save}
        </Button>
        <p className="text-[11px] text-ink-400">{PROFILE_COPY.auditNote}</p>
      </div>
    </form>
  )
}
