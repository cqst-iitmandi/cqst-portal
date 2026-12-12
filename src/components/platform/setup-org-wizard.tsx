'use client'

import { useState, type FormEvent } from 'react'
import { useRouter } from 'next/navigation'

import { Button } from '@/components/ui/button'
import { Field } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Select } from '@/components/ui/select'
import { StatusStamp } from '@/components/ui/stamp'
import type { HolderOption, PlatformOrgChoice } from '@/server/queries/platform'
import { setupOrgAction } from '@/server/actions/platform'
import {
  ORG_CODE_PATTERN,
  ORG_NAME_MAX,
  ORG_NAME_MIN,
  validateOrgSetup,
  type OrgKindValue,
} from '@/server/services/platform-policy'
import { platformCopy } from './copy'

const copy = platformCopy.orgs

export interface SetupOrgWizardProps {
  orgChoices: readonly PlatformOrgChoice[]
  officeCandidates: readonly HolderOption[]
  chairCandidates: readonly HolderOption[]
}

type Step = 'identity' | 'seats'

/**
 * Two-step, one-time setup. The first step gathers the organisation; the second
 * gathers the two seat holders and shows the exact call being made. The server
 * action re-validates everything and `setup_org()` is the authority.
 */
export function SetupOrgWizard({
  orgChoices,
  officeCandidates,
  chairCandidates,
}: SetupOrgWizardProps) {
  const router = useRouter()
  const [step, setStep] = useState<Step>('identity')
  const [code, setCode] = useState('')
  const [name, setName] = useState('')
  const [kind, setKind] = useState<OrgKindValue>('centre')
  const [parentId, setParentId] = useState('')
  const [logoPath, setLogoPath] = useState('')
  const [officeHolderId, setOfficeHolderId] = useState('')
  const [chairHolderId, setChairHolderId] = useState('')
  const [identityError, setIdentityError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null)

  function continueToSeats(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const trimmedCode = code.trim()
    const trimmedName = name.trim()

    if (!ORG_CODE_PATTERN.test(trimmedCode)) {
      setIdentityError(
        'Use 2–24 letters, digits, hyphens or underscores, starting with a letter or digit.',
      )
      return
    }
    if (trimmedName.length < ORG_NAME_MIN || trimmedName.length > ORG_NAME_MAX) {
      setIdentityError(
        `The organisation name must be between ${ORG_NAME_MIN} and ${ORG_NAME_MAX} characters.`,
      )
      return
    }

    setIdentityError(null)
    setStep('seats')
  }

  async function submitSetup(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setNotice(null)

    const validation = validateOrgSetup({
      code,
      name,
      kind,
      parentId: parentId.length > 0 ? parentId : null,
      logoPath: logoPath.length > 0 ? logoPath : null,
      officeHolderId,
      chairHolderId,
    })

    if (!validation.ok) {
      setNotice({ ok: false, text: validation.message })
      return
    }

    setBusy(true)
    try {
      const result = await setupOrgAction({
        code: validation.value.code,
        name: validation.value.name,
        kind: validation.value.kind,
        parentId: validation.value.parentId,
        logoPath: validation.value.logoPath,
        officeHolderId: validation.value.officeHolderId,
        chairHolderId: validation.value.chairHolderId,
      })

      if (result.ok) {
        setNotice({ ok: true, text: result.message })
        router.refresh()
        setCode('')
        setName('')
        setKind('centre')
        setParentId('')
        setLogoPath('')
        setOfficeHolderId('')
        setChairHolderId('')
        setStep('identity')
      } else {
        setNotice({ ok: false, text: result.message })
      }
    } finally {
      setBusy(false)
    }
  }

  const chairEmpty = chairCandidates.length === 0
  const officeLabel =
    officeCandidates.find((candidate) => candidate.id === officeHolderId)?.label ?? '—'
  const chairLabel =
    chairCandidates.find((candidate) => candidate.id === chairHolderId)?.label ?? '—'

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <p className="text-stamp text-ink-400">{copy.stepLabel(step === 'identity' ? 1 : 2, 2)}</p>
        <StatusStamp variant={step === 'identity' ? 'pending' : 'info'}>
          {copy.identity}
        </StatusStamp>
        <StatusStamp variant={step === 'seats' ? 'pending' : 'neutral'}>
          {copy.seats}
        </StatusStamp>
      </div>

      {step === 'identity' ? (
        <form onSubmit={continueToSeats} className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field id="setup-code" label={copy.code} hint={copy.codeHint} required>
              <Input
                id="setup-code"
                value={code}
                onChange={(event) => setCode(event.target.value)}
                maxLength={24}
                autoComplete="off"
                spellCheck={false}
                required
              />
            </Field>

            <Field id="setup-name" label={copy.name} hint={copy.nameHint} required>
              <Input
                id="setup-name"
                value={name}
                onChange={(event) => setName(event.target.value)}
                maxLength={ORG_NAME_MAX}
                required
              />
            </Field>

            <Field id="setup-kind" label={copy.kind} required>
              <Select
                id="setup-kind"
                value={kind}
                onChange={(event) => setKind(event.target.value as OrgKindValue)}
              >
                <option value="school">{copy.kinds.school}</option>
                <option value="centre">{copy.kinds.centre}</option>
                <option value="institute">{copy.kinds.institute}</option>
              </Select>
            </Field>

            <Field id="setup-parent" label={copy.parent}>
              <Select
                id="setup-parent"
                value={parentId}
                onChange={(event) => setParentId(event.target.value)}
              >
                <option value="">{copy.parentNone}</option>
                {orgChoices.map((org) => (
                  <option key={org.id} value={org.id}>
                    {org.name} ({org.code})
                  </option>
                ))}
              </Select>
            </Field>

            <Field id="setup-logo" label={copy.logo} hint={copy.logoHint}>
              <Input
                id="setup-logo"
                value={logoPath}
                onChange={(event) => setLogoPath(event.target.value)}
                maxLength={400}
                placeholder="orgs/example/logo.png"
                autoComplete="off"
              />
            </Field>
          </div>

          {identityError ? (
            <p role="alert" className="text-[12px] text-danger">
              {identityError}
            </p>
          ) : null}

          <div className="flex flex-wrap items-center gap-3">
            <Button type="submit" size="sm">
              {copy.next}
            </Button>
            {notice && !notice.ok ? (
              <p role="status" className="text-[12px] text-danger">
                {notice.text}
              </p>
            ) : null}
          </div>
        </form>
      ) : (
        <form onSubmit={submitSetup} className="space-y-4">
          <dl className="grid gap-2 rounded-xs border border-line bg-paper px-4 py-3 text-[12px] sm:grid-cols-2">
            <div>
              <dt className="text-ink-400">{copy.code}</dt>
              <dd className="font-mono text-ink">{code.trim()}</dd>
            </div>
            <div>
              <dt className="text-ink-400">{copy.name}</dt>
              <dd className="text-ink">{name.trim()}</dd>
            </div>
            <div>
              <dt className="text-ink-400">{copy.kind}</dt>
              <dd className="text-ink">{copy.kinds[kind]}</dd>
            </div>
            <div>
              <dt className="text-ink-400">{copy.parent}</dt>
              <dd className="text-ink">
                {orgChoices.find((org) => org.id === parentId)?.name ?? copy.parentNone}
              </dd>
            </div>
          </dl>

          <div className="grid gap-4 sm:grid-cols-2">
            <Field id="setup-office" label={copy.office} required>
              <Select
                id="setup-office"
                value={officeHolderId}
                onChange={(event) => setOfficeHolderId(event.target.value)}
                required
              >
                <option value="">{copy.chooseHolder}</option>
                {officeCandidates.map((candidate) => (
                  <option key={candidate.id} value={candidate.id}>
                    {candidate.label}
                  </option>
                ))}
              </Select>
            </Field>

            <Field
              id="setup-chair"
              label={copy.chair}
              hint={chairEmpty ? copy.noChairCandidates : copy.samePerson}
              required
            >
              <Select
                id="setup-chair"
                value={chairHolderId}
                onChange={(event) => setChairHolderId(event.target.value)}
                required
                disabled={chairEmpty}
              >
                <option value="">{copy.chooseHolder}</option>
                {chairCandidates.map((candidate) => (
                  <option key={candidate.id} value={candidate.id}>
                    {candidate.label}
                  </option>
                ))}
              </Select>
            </Field>
          </div>

          <div className="border-l-2 border-gold bg-gold-50/40 px-4 py-3">
            <p className="text-[12px] leading-relaxed text-ink-600">{copy.confirmNote}</p>
            <p className="mt-1 text-[12px] text-ink-600">
              {copy.office}: {officeLabel} · {copy.chair}: {chairLabel}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <Button
              type="submit"
              size="sm"
              loading={busy}
              disabled={
                busy ||
                chairEmpty ||
                officeHolderId.length === 0 ||
                chairHolderId.length === 0 ||
                officeHolderId === chairHolderId
              }
            >
              {copy.submit}
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={busy}
              onClick={() => setStep('identity')}
            >
              {copy.back}
            </Button>
            {notice ? (
              <p
                role="status"
                className={notice.ok ? 'text-[12px] text-success' : 'text-[12px] text-danger'}
              >
                {notice.text}
              </p>
            ) : null}
          </div>
        </form>
      )}
    </div>
  )
}
