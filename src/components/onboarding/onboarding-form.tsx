'use client'

import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { CircleAlert, Plus, Trash2 } from 'lucide-react'

import type {
  JoinFacultyOption,
  JoinGroupOption,
  JoinProjectOption,
} from '@/app/join/guide-options'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Field } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Select } from '@/components/ui/select'
import {
  ACADEMIC_RANKS,
  AFFILIATIONS,
  BLOOD_GROUPS,
  FUNDING_SOURCES,
  GENDERS,
  HIGHEST_DEGREES,
  ONBOARDING_ROLE_OPTIONS,
  REQUESTED_RESOURCES,
  RESEARCH_DOMAINS,
  TOOLS,
  affiliationLabel,
  hasResearcherProfile,
  isFacultyRole,
  roleLabel,
  type OnboardingAffiliation,
  type OnboardingRoleKey,
} from '@/lib/onboarding'
import { submitOnboardingAction } from '@/server/actions/onboarding'

import { JOIN_COPY } from './copy'

/** The Server Action body limit is 13 MB; these stay the stated policy. */
const PHOTO_MAX_BYTES = 2 * 1024 * 1024
const ID_MAX_BYTES = 10 * 1024 * 1024

/** Minimal shapes returned by `/api/join/options`; no agency, PI or contact data. */
interface JoinOptionsResponse {
  ok: boolean
  enabled?: boolean
  faculty?: JoinFacultyOption[]
  groups?: JoinGroupOption[]
  projects?: JoinProjectOption[]
  error?: string
}

interface ProjectEntry {
  code: string
  title: string
  agency: string
}

interface FormValues {
  fullName: string
  instituteEmail: string
  personalEmail: string
  phone: string
  roleKey: OnboardingRoleKey
  affiliation: OnboardingAffiliation
  affiliationOther: string
  employeeId: string
  academicRank: string
  groupName: string
  groupCode: string
  researchDomains: string[]
  officeLocation: string
  webpage: string
  groupAdmin: boolean
  projects: ProjectEntry[]
  rollNumber: string
  joinedOn: string
  tenureEnd: string
  guideId: string
  coGuideId: string
  taGuideId: string
  groupId: string
  projectId: string
  fundingSource: string
  dateOfBirth: string
  gender: string
  bloodGroup: string
  currentResidence: string
  priorInstitution: string
  highestDegree: string
  orcid: string
  googleScholar: string
  softwareOther: string
  emergencyName: string
  emergencyRelation: string
  emergencyPhone: string
  requestedResources: string[]
  tools: string[]
  safetyAccepted: boolean
  dataPolicyAccepted: boolean
}

const INITIAL: FormValues = {
  fullName: '',
  instituteEmail: '',
  personalEmail: '',
  phone: '',
  roleKey: 'phd',
  affiliation: 'cqst',
  affiliationOther: '',
  employeeId: '',
  academicRank: '',
  groupName: '',
  groupCode: '',
  researchDomains: [],
  officeLocation: '',
  webpage: '',
  groupAdmin: false,
  projects: [{ code: '', title: '', agency: '' }],
  rollNumber: '',
  joinedOn: '',
  tenureEnd: '',
  guideId: '',
  coGuideId: '',
  taGuideId: '',
  groupId: '',
  projectId: '',
  fundingSource: '',
  dateOfBirth: '',
  gender: '',
  bloodGroup: '',
  currentResidence: '',
  priorInstitution: '',
  highestDegree: '',
  orcid: '',
  googleScholar: '',
  softwareOther: '',
  emergencyName: '',
  emergencyRelation: '',
  emergencyPhone: '',
  requestedResources: ['portal'],
  tools: [],
  safetyAccepted: false,
  dataPolicyAccepted: false,
}

export function OnboardingForm() {
  const [values, setValues] = useState<FormValues>(INITIAL)
  const [photo, setPhoto] = useState<File | null>(null)
  const [idCard, setIdCard] = useState<File | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [submitted, setSubmitted] = useState<{ ref: string; email: string } | null>(null)

  // Guide pickers are fetched from the rate-limited route instead of being
  // serialised into the public page (audit 08 §2).
  const [faculty, setFaculty] = useState<JoinFacultyOption[]>([])
  const [groups, setGroups] = useState<JoinGroupOption[]>([])
  const [projects, setProjects] = useState<JoinProjectOption[]>([])
  const [facultyStatus, setFacultyStatus] = useState<'loading' | 'ready' | 'error'>(
    'loading',
  )
  const [guideStatus, setGuideStatus] = useState<'idle' | 'loading' | 'ready' | 'error'>(
    'idle',
  )
  const guideRequest = useRef(0)

  useEffect(() => {
    const controller = new AbortController()
    let active = true

    fetch('/api/join/options', { signal: controller.signal })
      .then(async (response) => {
        const body = (await response.json()) as JoinOptionsResponse
        if (!response.ok || !body.ok) {
          throw new Error(body.error ?? 'Options unavailable.')
        }
        return body
      })
      .then((body) => {
        if (!active) return
        setFaculty(Array.isArray(body.faculty) ? body.faculty : [])
        setFacultyStatus('ready')
      })
      .catch((reason: unknown) => {
        if (!active) return
        if (reason instanceof DOMException && reason.name === 'AbortError') return
        setFacultyStatus('error')
      })

    return () => {
      active = false
      controller.abort()
    }
  }, [])

  const facultyBranch = isFacultyRole(values.roleKey)
  const researcher = hasResearcherProfile(values.roleKey)

  function update<K extends keyof FormValues>(key: K, value: FormValues[K]) {
    setValues((previous) => ({ ...previous, [key]: value }))
  }

  async function loadGuideOptions(guideId: string) {
    const requestId = guideRequest.current + 1
    guideRequest.current = requestId
    setGuideStatus('loading')
    setGroups([])
    setProjects([])

    try {
      const response = await fetch(
        `/api/join/options?guide=${encodeURIComponent(guideId)}`,
      )
      const body = (await response.json()) as JoinOptionsResponse
      if (!response.ok || !body.ok) {
        throw new Error(body.error ?? 'Options unavailable.')
      }
      if (guideRequest.current !== requestId) return

      const nextGroups = Array.isArray(body.groups) ? body.groups : []
      setGroups(nextGroups)
      setProjects(Array.isArray(body.projects) ? body.projects : [])
      setGuideStatus('ready')

      const firstGroupId = nextGroups[0]?.id
      if (firstGroupId) {
        setValues((previous) =>
          previous.guideId === guideId
            ? { ...previous, groupId: firstGroupId }
            : previous,
        )
      }
    } catch {
      if (guideRequest.current !== requestId) return
      setGuideStatus('error')
    }
  }

  function toggleList(
    key: 'researchDomains' | 'tools' | 'requestedResources',
    value: string,
  ) {
    setValues((previous) => {
      const current = previous[key]
      const next = current.includes(value)
        ? current.filter((entry) => entry !== value)
        : [...current, value]
      return { ...previous, [key]: next }
    })
  }

  function updateProject(index: number, patch: Partial<ProjectEntry>) {
    setValues((previous) => ({
      ...previous,
      projects: previous.projects.map((project, position) =>
        position === index ? { ...project, ...patch } : project,
      ),
    }))
  }

  function addProject() {
    setValues((previous) => ({
      ...previous,
      projects: [...previous.projects, { code: '', title: '', agency: '' }],
    }))
  }

  function removeProject(index: number) {
    setValues((previous) => ({
      ...previous,
      projects:
        previous.projects.length > 1
          ? previous.projects.filter((_, position) => position !== index)
          : [{ code: '', title: '', agency: '' }],
    }))
  }

  function buildPayload() {
    const common = {
      fullName: values.fullName,
      instituteEmail: values.instituteEmail,
      personalEmail: values.personalEmail,
      phone: values.phone,
      roleKey: values.roleKey,
      affiliation: values.affiliation,
      affiliationOther: values.affiliation === 'other' ? values.affiliationOther : '',
      // The portal account is the only access the form requests now.
      requestedResources: ['portal'],
      tools: values.tools,
      softwareOther: values.softwareOther,
      orcid: researcher ? values.orcid : '',
      googleScholar: researcher ? values.googleScholar : '',
      safetyAccepted: values.safetyAccepted,
      dataPolicyAccepted: values.dataPolicyAccepted,
    }

    if (facultyBranch) {
      return {
        ...common,
        employeeId: values.employeeId,
        academicRank: values.academicRank,
        groupName: values.groupName,
        groupCode: values.groupCode,
        researchDomains: values.researchDomains,
        officeLocation: values.officeLocation,
        webpage: values.webpage,
        groupAdmin: values.groupAdmin,
        projects: values.projects.filter(
          (project) => project.code.trim() || project.title.trim(),
        ),
        rollNumber: '',
        joinedOn: '',
        tenureEnd: '',
        guideId: '',
        coGuideId: '',
        taGuideId: '',
        groupId: '',
        projectId: '',
        fundingSource: '',
        dateOfBirth: '',
        gender: '',
        bloodGroup: '',
        currentResidence: '',
        priorInstitution: '',
        highestDegree: '',
        emergencyName: '',
        emergencyRelation: '',
        emergencyPhone: '',
      }
    }

    return {
      ...common,
      employeeId: '',
      academicRank: '',
      groupName: '',
      groupCode: '',
      researchDomains: [],
      officeLocation: '',
      webpage: '',
      groupAdmin: false,
      projects: [],
      rollNumber: values.rollNumber,
      joinedOn: values.joinedOn,
      tenureEnd: values.tenureEnd,
      guideId: values.guideId,
      coGuideId: values.coGuideId,
      taGuideId: values.taGuideId,
      groupId: values.groupId,
      projectId: values.projectId,
      fundingSource: values.fundingSource,
      dateOfBirth: values.dateOfBirth,
      gender: values.gender,
      bloodGroup: values.bloodGroup,
      currentResidence: values.currentResidence,
      priorInstitution: values.priorInstitution,
      highestDegree: values.highestDegree,
      emergencyName: values.emergencyName,
      emergencyRelation: values.emergencyRelation,
      emergencyPhone: values.emergencyPhone,
    }
  }

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setError(null)

    if (!photo) {
      setError('Attach a passport-style photograph before submitting.')
      return
    }
    if (!facultyBranch && !idCard) {
      setError('Attach your institute ID card or offer letter before submitting.')
      return
    }
    if (photo.size > PHOTO_MAX_BYTES) {
      setError('The photograph must be 2 MB or smaller. Resize it before submitting.')
      return
    }
    if (!facultyBranch && idCard && idCard.size > ID_MAX_BYTES) {
      setError('The ID document must be 10 MB or smaller.')
      return
    }
    if (
      values.instituteEmail.trim().toLowerCase() ===
      values.personalEmail.trim().toLowerCase()
    ) {
      setError('The personal email must be different from the institute email.')
      return
    }

    const formData = new FormData()
    formData.set('payload', JSON.stringify(buildPayload()))
    formData.set('photo', photo)
    if (!facultyBranch && idCard) formData.set('idCard', idCard)

    setBusy(true)
    try {
      const result = await submitOnboardingAction(formData)
      if (!result.ok) {
        setError(result.message)
        return
      }
      setSubmitted({ ref: result.ref, email: values.instituteEmail.trim().toLowerCase() })
    } catch {
      setError(
        'The application could not be submitted. Check your connection and try again.',
      )
    } finally {
      setBusy(false)
    }
  }

  if (submitted) {
    return (
      <div className="mx-auto max-w-2xl rounded-sm border border-line bg-surface p-6 sm:p-8">
        <p className="text-stamp text-gold-700">Application {submitted.ref}</p>
        <h2 className="mt-3 font-display text-2xl leading-snug text-ink">
          Check your institute email
        </h2>
        <p className="mt-3 text-[13px] leading-relaxed text-ink-600">
          A six-digit verification code was sent to{' '}
          <span className="font-medium text-ink">{submitted.email}</span>. It is valid for
          15 minutes. Enter it on the verification page to continue.
        </p>
        <p className="mt-2 text-[12px] leading-relaxed text-ink-400">
          A confirmation was sent to your personal address. Keep the reference above for
          any correspondence with the office.
        </p>
        <a
          className="mt-6 inline-flex h-10 items-center justify-center rounded-xs bg-ink px-4 text-sm font-medium text-paper transition-colors duration-150 hover:bg-ink-700"
          href={`/join/verify?ref=${encodeURIComponent(submitted.ref)}`}
        >
          Open the verification page
        </a>
      </div>
    )
  }

  const reviewRows: Array<[string, string]> = [
    ['Name', values.fullName || '—'],
    ['Institute email', values.instituteEmail || '—'],
    ['Personal email', values.personalEmail || '—'],
    ['Phone', values.phone || '—'],
    ['Position', roleLabel(values.roleKey)],
    ['Affiliation', affiliationLabel(values.affiliation)],
  ]

  if (values.affiliation === 'other') {
    reviewRows.push(['Affiliation detail', values.affiliationOther || '—'])
  }

  if (facultyBranch) {
    reviewRows.push(
      ['Employee ID', values.employeeId || '—'],
      ['Academic rank', values.academicRank || '—'],
      ['Group', values.groupName || '—'],
      ['Group code', values.groupCode || '—'],
      ['Office', values.officeLocation || '—'],
      [
        'Research domains',
        values.researchDomains.length > 0
          ? values.researchDomains
              .map(
                (domain) =>
                  RESEARCH_DOMAINS.find((entry) => entry.value === domain)?.label ??
                  domain,
              )
              .join(', ')
          : '—',
      ],
      [
        'Projects',
        values.projects
          .filter((project) => project.code.trim() || project.title.trim())
          .map((project) => `${project.code || '—'} · ${project.title || '—'}`)
          .join('; ') || '—',
      ],
    )
    if (values.groupAdmin) reviewRows.push(['Group administrator', 'Yes'])
  } else {
    reviewRows.push(
      ['Roll / employee number', values.rollNumber || '—'],
      ['Joined', values.joinedOn || '—'],
      ['Tenure ends', values.tenureEnd || '—'],
      ['Guide', faculty.find((person) => person.id === values.guideId)?.fullName ?? '—'],
      ['Funding', values.fundingSource || '—'],
      ['Prior institution', values.priorInstitution || '—'],
      ['Highest degree', values.highestDegree || '—'],
      ['Date of birth', values.dateOfBirth || '—'],
      ['Blood group', values.bloodGroup || '—'],
      [
        'Emergency contact',
        values.emergencyName
          ? `${values.emergencyName} (${values.emergencyRelation || '—'}) · ${values.emergencyPhone || '—'}`
          : '—',
      ],
    )
    if (values.coGuideId) {
      reviewRows.push([
        'Co-guide',
        faculty.find((person) => person.id === values.coGuideId)?.fullName ?? '—',
      ])
    }
    if (values.taGuideId) {
      reviewRows.push([
        'TA guide',
        faculty.find((person) => person.id === values.taGuideId)?.fullName ?? '—',
      ])
    }
  }

  if (researcher && values.orcid) reviewRows.push(['ORCID iD', values.orcid])
  if (researcher && values.googleScholar) {
    reviewRows.push(['Google Scholar', values.googleScholar])
  }

  reviewRows.push(
    [
      'Requested access',
      values.requestedResources
        .map(
          (resource) =>
            REQUESTED_RESOURCES.find((entry) => entry.value === resource)?.label ??
            resource,
        )
        .join(', ') || 'CQST Internal Web Portal',
    ],
    [
      'Software',
      values.tools.length > 0
        ? values.tools
            .map((tool) => TOOLS.find((entry) => entry.value === tool)?.label ?? tool)
            .join(', ')
        : '—',
    ],
    ['Other software', values.softwareOther || '—'],
    ['Photograph', photo ? photo.name : 'Not attached'],
  )

  if (!facultyBranch) {
    reviewRows.push(['ID document', idCard ? idCard.name : 'Not attached'])
  }

  return (
    <form onSubmit={onSubmit} noValidate className="mx-auto max-w-3xl space-y-10">
      {/* 1 · Identity */}
      <Section
        number={JOIN_COPY.sections.identity.number}
        title={JOIN_COPY.sections.identity.title}
        description={JOIN_COPY.sections.identity.description}
      >
        <div className="grid gap-4 sm:grid-cols-2">
          <Field id="fullName" label="Full name" required>
            <Input
              id="fullName"
              autoComplete="name"
              value={values.fullName}
              onChange={(event) => update('fullName', event.target.value)}
              required
            />
          </Field>
          <Field
            id="instituteEmail"
            label="Institute email"
            hint="Only an @iitmandi.ac.in or @students.iitmandi.ac.in address can be verified."
            required
          >
            <Input
              id="instituteEmail"
              type="email"
              autoComplete="email"
              placeholder="name@students.iitmandi.ac.in"
              value={values.instituteEmail}
              onChange={(event) => update('instituteEmail', event.target.value)}
              required
            />
          </Field>
          <Field
            id="personalEmail"
            label="Personal email"
            hint="Must be different from the institute address."
            required
          >
            <Input
              id="personalEmail"
              type="email"
              autoComplete="email"
              value={values.personalEmail}
              onChange={(event) => update('personalEmail', event.target.value)}
              required
            />
          </Field>
          <Field
            id="phone"
            label="Mobile number"
            hint="Exactly 10 digits, no +, spaces or letters."
            required
          >
            <Input
              id="phone"
              type="tel"
              autoComplete="tel"
              inputMode="numeric"
              pattern="[0-9]{10}"
              maxLength={10}
              value={values.phone}
              onChange={(event) => update('phone', event.target.value)}
              required
            />
          </Field>
        </div>
      </Section>

      {/* 2 · Role */}
      <Section
        number={JOIN_COPY.sections.role.number}
        title={JOIN_COPY.sections.role.title}
        description={JOIN_COPY.sections.role.description}
      >
        <div className="grid gap-4 sm:grid-cols-2">
          <Field id="roleKey" label="Position" required>
            <Select
              id="roleKey"
              value={values.roleKey}
              onChange={(event) =>
                update('roleKey', event.target.value as OnboardingRoleKey)
              }
            >
              {ONBOARDING_ROLE_OPTIONS.map((option) => (
                <option key={option.roleKey} value={option.roleKey}>
                  {option.label}
                </option>
              ))}
            </Select>
          </Field>
          <Field id="affiliation" label="Affiliation" required>
            <Select
              id="affiliation"
              value={values.affiliation}
              onChange={(event) =>
                update('affiliation', event.target.value as OnboardingAffiliation)
              }
            >
              {AFFILIATIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </Select>
          </Field>
          {values.affiliation === 'other' ? (
            <Field
              id="affiliationOther"
              label="Affiliation detail"
              className="sm:col-span-2"
              required
            >
              <Input
                id="affiliationOther"
                value={values.affiliationOther}
                onChange={(event) => update('affiliationOther', event.target.value)}
                placeholder="School, centre or institution"
              />
            </Field>
          ) : null}
        </div>
        {facultyBranch ? (
          <p className="border-l-2 border-gold bg-gold-50/60 px-3 py-2 text-[12px] leading-relaxed text-ink-600">
            Faculty applications go straight to the office after email verification — no
            guide approval is needed.
          </p>
        ) : null}
      </Section>

      {/* 3 · Faculty branch */}
      {facultyBranch ? (
        <Section
          number={JOIN_COPY.sections.faculty.number}
          title={JOIN_COPY.sections.faculty.title}
          description={JOIN_COPY.sections.faculty.description}
        >
          <div className="grid gap-4 sm:grid-cols-2">
            <Field id="employeeId" label="Employee ID" required>
              <Input
                id="employeeId"
                value={values.employeeId}
                onChange={(event) => update('employeeId', event.target.value)}
                required
              />
            </Field>
            <Field id="academicRank" label="Academic rank" required>
              <Select
                id="academicRank"
                value={values.academicRank}
                onChange={(event) => update('academicRank', event.target.value)}
              >
                <option value="">Choose…</option>
                {ACADEMIC_RANKS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </Select>
            </Field>
            <Field id="groupName" label="Group name" required>
              <Input
                id="groupName"
                value={values.groupName}
                onChange={(event) => update('groupName', event.target.value)}
                placeholder="Quantum Optics Lab"
                required
              />
            </Field>
            <Field
              id="groupCode"
              label="Group code"
              hint="Optional; short code used on records."
            >
              <Input
                id="groupCode"
                value={values.groupCode}
                onChange={(event) => update('groupCode', event.target.value)}
                placeholder="QOL"
              />
            </Field>
            <Field id="officeLocation" label="Office" required className="sm:col-span-2">
              <Input
                id="officeLocation"
                value={values.officeLocation}
                onChange={(event) => update('officeLocation', event.target.value)}
                placeholder="A14, 3rd Floor, North Campus"
                required
              />
            </Field>
            <Field
              id="webpage"
              label="Web page"
              hint="Optional, starting with https://"
              className="sm:col-span-2"
            >
              <Input
                id="webpage"
                type="url"
                value={values.webpage}
                onChange={(event) => update('webpage', event.target.value)}
                placeholder="https://"
              />
            </Field>
            {researcher ? (
              <>
                <Field
                  id="orcid"
                  label="ORCID iD"
                  hint="Optional. Format 0000-0000-0000-0000."
                >
                  <Input
                    id="orcid"
                    inputMode="numeric"
                    maxLength={19}
                    value={values.orcid}
                    onChange={(event) => update('orcid', event.target.value)}
                    placeholder="0000-0002-1825-0097"
                  />
                </Field>
                <Field
                  id="googleScholar"
                  label="Google Scholar"
                  hint="Optional, a full https:// profile address."
                >
                  <Input
                    id="googleScholar"
                    type="url"
                    value={values.googleScholar}
                    onChange={(event) => update('googleScholar', event.target.value)}
                    placeholder="https://scholar.google.com/citations?user=…"
                  />
                </Field>
              </>
            ) : null}
          </div>

          <CheckList
            legend="Research domains"
            hint="Choose every area the group works in."
            options={RESEARCH_DOMAINS}
            selected={values.researchDomains}
            onToggle={(value) => toggleList('researchDomains', value)}
          />

          <div className="flex flex-col gap-3">
            <div className="flex items-baseline justify-between gap-3">
              <div>
                <p className="text-[13px] font-medium text-ink">Projects</p>
                <p className="text-[12px] leading-relaxed text-ink-400">
                  Add the projects the group holds. Leave blank to skip.
                </p>
              </div>
              <Button type="button" variant="outline" size="sm" onClick={addProject}>
                <Plus aria-hidden="true" className="size-3.5" />
                Add project
              </Button>
            </div>
            {values.projects.map((project, index) => (
              <div
                key={index}
                className="grid gap-3 rounded-xs border border-line p-3 sm:grid-cols-[1fr_2fr_1fr_auto]"
              >
                <Field id={`project-code-${index}`} label="Code">
                  <Input
                    id={`project-code-${index}`}
                    value={project.code}
                    onChange={(event) =>
                      updateProject(index, { code: event.target.value })
                    }
                  />
                </Field>
                <Field id={`project-title-${index}`} label="Title">
                  <Input
                    id={`project-title-${index}`}
                    value={project.title}
                    onChange={(event) =>
                      updateProject(index, { title: event.target.value })
                    }
                  />
                </Field>
                <Field id={`project-agency-${index}`} label="Agency">
                  <Input
                    id={`project-agency-${index}`}
                    value={project.agency}
                    onChange={(event) =>
                      updateProject(index, { agency: event.target.value })
                    }
                  />
                </Field>
                <div className="flex items-end pb-0.5">
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    aria-label="Remove project"
                    onClick={() => removeProject(index)}
                  >
                    <Trash2 aria-hidden="true" className="size-4" />
                  </Button>
                </div>
              </div>
            ))}
          </div>

          <label className="flex items-start gap-2.5 text-[13px] leading-relaxed text-ink-600">
            <Checkbox
              className="mt-0.5"
              checked={values.groupAdmin}
              onChange={(event) => update('groupAdmin', event.target.checked)}
            />
            <span>
              I will administer the group&apos;s portal account (group administrator).
            </span>
          </label>
        </Section>
      ) : (
        <Section
          number={JOIN_COPY.sections.academic.number}
          title={JOIN_COPY.sections.academic.title}
          description={JOIN_COPY.sections.academic.description}
        >
          <div className="grid gap-4 sm:grid-cols-2">
            <Field id="rollNumber" label="Roll or employee number" required>
              <Input
                id="rollNumber"
                value={values.rollNumber}
                onChange={(event) => update('rollNumber', event.target.value)}
                required
              />
            </Field>
            <Field
              id="guideId"
              label="Guide"
              hint="Your CQST faculty supervisor."
              required
            >
              <Select
                id="guideId"
                value={values.guideId}
                onChange={(event) => {
                  const next = event.target.value
                  update('guideId', next)
                  update('groupId', '')
                  update('projectId', '')
                  if (values.coGuideId === next) update('coGuideId', '')
                  if (values.taGuideId === next) update('taGuideId', '')
                  if (next) {
                    void loadGuideOptions(next)
                  } else {
                    guideRequest.current += 1
                    setGroups([])
                    setProjects([])
                    setGuideStatus('idle')
                  }
                }}
              >
                <option value="">
                  {facultyStatus === 'loading' ? 'Loading faculty…' : 'Choose…'}
                </option>
                {faculty.map((person) => (
                  <option key={person.id} value={person.id}>
                    {person.fullName}
                  </option>
                ))}
              </Select>
            </Field>
            <Field id="joinedOn" label="Joined on" hint="YYYY-MM-DD" required>
              <Input
                id="joinedOn"
                type="date"
                value={values.joinedOn}
                onChange={(event) => update('joinedOn', event.target.value)}
                required
              />
            </Field>
            <Field id="tenureEnd" label="Position ends on" hint="YYYY-MM-DD" required>
              <Input
                id="tenureEnd"
                type="date"
                value={values.tenureEnd}
                onChange={(event) => update('tenureEnd', event.target.value)}
                required
              />
            </Field>
            <Field id="coGuideId" label="Co-guide" hint="Optional.">
              <Select
                id="coGuideId"
                value={values.coGuideId}
                onChange={(event) => {
                  const next = event.target.value
                  update('coGuideId', next)
                  if (values.taGuideId === next) update('taGuideId', '')
                }}
              >
                <option value="">None</option>
                {faculty
                  .filter((person) => person.id !== values.guideId)
                  .map((person) => (
                    <option key={person.id} value={person.id}>
                      {person.fullName}
                    </option>
                  ))}
              </Select>
            </Field>
            <Field
              id="taGuideId"
              label="TA guide (if different from the academic guide)"
              hint="Optional. Defaults to your academic guide."
            >
              <Select
                id="taGuideId"
                value={values.taGuideId}
                onChange={(event) => update('taGuideId', event.target.value)}
              >
                <option value="">Same as guide</option>
                {faculty
                  .filter(
                    (person) =>
                      person.id !== values.guideId && person.id !== values.coGuideId,
                  )
                  .map((person) => (
                    <option key={person.id} value={person.id}>
                      {person.fullName}
                    </option>
                  ))}
              </Select>
            </Field>
            <Field id="fundingSource" label="Funding source" required>
              <Select
                id="fundingSource"
                value={values.fundingSource}
                onChange={(event) => update('fundingSource', event.target.value)}
              >
                <option value="">Choose…</option>
                {FUNDING_SOURCES.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </Select>
            </Field>
            <Field
              id="priorInstitution"
              label="Previous institution"
              hint="Optional. The institution you joined from."
            >
              <Input
                id="priorInstitution"
                value={values.priorInstitution}
                onChange={(event) => update('priorInstitution', event.target.value)}
                placeholder="IISc Bengaluru"
              />
            </Field>
            <Field id="highestDegree" label="Highest degree" hint="Optional.">
              <Select
                id="highestDegree"
                value={values.highestDegree}
                onChange={(event) => update('highestDegree', event.target.value)}
              >
                <option value="">Choose…</option>
                {HIGHEST_DEGREES.map((degree) => (
                  <option key={degree} value={degree}>
                    {degree}
                  </option>
                ))}
              </Select>
            </Field>
            {researcher ? (
              <>
                <Field
                  id="orcid"
                  label="ORCID iD"
                  hint="Optional. Format 0000-0000-0000-0000."
                >
                  <Input
                    id="orcid"
                    inputMode="numeric"
                    maxLength={19}
                    value={values.orcid}
                    onChange={(event) => update('orcid', event.target.value)}
                    placeholder="0000-0002-1825-0097"
                  />
                </Field>
                <Field
                  id="googleScholar"
                  label="Google Scholar"
                  hint="Optional, a full https:// profile address."
                >
                  <Input
                    id="googleScholar"
                    type="url"
                    value={values.googleScholar}
                    onChange={(event) => update('googleScholar', event.target.value)}
                    placeholder="https://scholar.google.com/citations?user=…"
                  />
                </Field>
              </>
            ) : null}
            <Field
              id="groupId"
              label="Group"
              hint="Optional; defaults to your guide's group."
            >
              <Select
                id="groupId"
                value={values.groupId}
                onChange={(event) => update('groupId', event.target.value)}
                disabled={guideStatus === 'loading' || groups.length === 0}
              >
                <option value="">None</option>
                {groups.map((group) => (
                  <option key={group.id} value={group.id}>
                    {group.name}
                  </option>
                ))}
              </Select>
            </Field>
            <Field id="projectId" label="Project" hint="Optional.">
              <Select
                id="projectId"
                value={values.projectId}
                onChange={(event) => update('projectId', event.target.value)}
                disabled={guideStatus === 'loading' || projects.length === 0}
              >
                <option value="">None</option>
                {projects.map((project) => (
                  <option key={project.id} value={project.id}>
                    {project.code} · {project.title}
                  </option>
                ))}
              </Select>
            </Field>
          </div>

          {facultyStatus === 'error' ? (
            <p
              role="alert"
              className="border-l-2 border-danger bg-danger-soft/40 px-3 py-2 text-[12px] leading-relaxed text-danger"
            >
              The faculty list could not be loaded. Reload the page and try again.
            </p>
          ) : null}
          {guideStatus === 'error' ? (
            <p
              role="alert"
              className="border-l-2 border-warning bg-warning-soft/50 px-3 py-2 text-[12px] leading-relaxed text-warning"
            >
              The groups and projects for that guide could not be loaded. Choose the guide
              again, or leave both fields at “None”.
            </p>
          ) : null}
        </Section>
      )}

      {/* 4 · Personal (non-faculty only) */}
      {facultyBranch ? null : (
        <Section
          number={JOIN_COPY.sections.personal.number}
          title={JOIN_COPY.sections.personal.title}
          description={JOIN_COPY.sections.personal.description}
        >
          <div className="grid gap-4 sm:grid-cols-2">
            <Field id="dateOfBirth" label="Date of birth" hint="YYYY-MM-DD" required>
              <Input
                id="dateOfBirth"
                type="date"
                value={values.dateOfBirth}
                onChange={(event) => update('dateOfBirth', event.target.value)}
                required
              />
            </Field>
            <Field id="gender" label="Gender" hint="Optional.">
              <Select
                id="gender"
                value={values.gender}
                onChange={(event) => update('gender', event.target.value)}
              >
                <option value="">Prefer not to say</option>
                {GENDERS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </Select>
            </Field>
            <Field id="bloodGroup" label="Blood group" required>
              <Select
                id="bloodGroup"
                value={values.bloodGroup}
                onChange={(event) => update('bloodGroup', event.target.value)}
              >
                <option value="">Choose…</option>
                {BLOOD_GROUPS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </Select>
            </Field>
            <Field
              id="currentResidence"
              label="Current residence"
              hint="Optional; hostel or address."
            >
              <Input
                id="currentResidence"
                value={values.currentResidence}
                onChange={(event) => update('currentResidence', event.target.value)}
              />
            </Field>
            <Field id="emergencyName" label="Emergency contact name" required>
              <Input
                id="emergencyName"
                value={values.emergencyName}
                onChange={(event) => update('emergencyName', event.target.value)}
                required
              />
            </Field>
            <Field id="emergencyRelation" label="Relationship" required>
              <Input
                id="emergencyRelation"
                value={values.emergencyRelation}
                onChange={(event) => update('emergencyRelation', event.target.value)}
                placeholder="Parent, spouse, sibling…"
                required
              />
            </Field>
            <Field
              id="emergencyPhone"
              label="Emergency contact phone"
              hint="7–15 digits, optionally starting with +."
              className="sm:col-span-2"
              required
            >
              <Input
                id="emergencyPhone"
                type="tel"
                inputMode="tel"
                value={values.emergencyPhone}
                onChange={(event) => update('emergencyPhone', event.target.value)}
                required
              />
            </Field>
          </div>
        </Section>
      )}

      {/* 5 · Portal access and software */}
      <Section
        number={JOIN_COPY.sections.access.number}
        title={JOIN_COPY.sections.access.title}
        description={JOIN_COPY.sections.access.description}
      >
        <div className="flex flex-col gap-2">
          <p className="text-[13px] font-medium text-ink">Requested access</p>
          <p className="text-[12px] leading-relaxed text-ink-400">
            Included with every CQST application.
          </p>
          <div className="grid gap-1.5 sm:grid-cols-2">
            {REQUESTED_RESOURCES.map((resource) => (
              <label
                key={resource.value}
                className="flex items-start gap-2.5 py-1 text-[13px] leading-snug text-ink-600"
              >
                <Checkbox
                  className="mt-0.5"
                  checked
                  disabled
                  aria-label={resource.label}
                />
                <span>{resource.label}</span>
              </label>
            ))}
          </div>
        </div>

        <CheckList
          legend="Software you use on the server"
          hint="Optional. This decides which modules and licences are made available; it is not a test."
          options={TOOLS}
          selected={values.tools}
          onToggle={(value) => toggleList('tools', value)}
        />

        <Field
          id="softwareOther"
          label="Other software"
          hint="Optional. Name anything that is not in the list above."
        >
          <Input
            id="softwareOther"
            value={values.softwareOther}
            onChange={(event) => update('softwareOther', event.target.value)}
            placeholder="Wolfram Mathematica, LabVIEW…"
          />
        </Field>
      </Section>

      {/* 6 · Files and declarations */}
      <Section
        number={JOIN_COPY.sections.files.number}
        title={JOIN_COPY.sections.files.title}
        description={JOIN_COPY.sections.files.description}
      >
        <div className="grid gap-4 sm:grid-cols-2">
          <Field id="photo" label="Photograph" hint={JOIN_COPY.files.photo} required>
            <Input
              id="photo"
              type="file"
              accept="image/jpeg,image/png"
              className="h-auto py-2"
              onChange={(event) => setPhoto(event.target.files?.[0] ?? null)}
            />
          </Field>
          {facultyBranch ? null : (
            <Field
              id="idCard"
              label="Institute ID or offer letter"
              hint={JOIN_COPY.files.idCard}
              required
            >
              <Input
                id="idCard"
                type="file"
                accept="application/pdf,image/jpeg,image/png"
                className="h-auto py-2"
                onChange={(event) => setIdCard(event.target.files?.[0] ?? null)}
              />
            </Field>
          )}
        </div>

        <div className="flex flex-col gap-3">
          <label className="flex items-start gap-2.5 rounded-xs border border-line p-3 text-[13px] leading-relaxed text-ink-600">
            <Checkbox
              className="mt-0.5"
              checked={values.safetyAccepted}
              onChange={(event) => update('safetyAccepted', event.target.checked)}
              required
            />
            <span>{JOIN_COPY.declarations.safety}</span>
          </label>
          <label className="flex items-start gap-2.5 rounded-xs border border-line p-3 text-[13px] leading-relaxed text-ink-600">
            <Checkbox
              className="mt-0.5"
              checked={values.dataPolicyAccepted}
              onChange={(event) => update('dataPolicyAccepted', event.target.checked)}
              required
            />
            <span>{JOIN_COPY.declarations.dataPolicy}</span>
          </label>
        </div>
      </Section>

      {/* 7 · Review */}
      <Section
        number={JOIN_COPY.sections.review.number}
        title={JOIN_COPY.sections.review.title}
        description={JOIN_COPY.sections.review.description}
      >
        <dl className="divide-y divide-line rounded-xs border border-line text-[13px]">
          {reviewRows.map(([label, value]) => (
            <div
              key={label}
              className="flex items-baseline justify-between gap-6 px-4 py-2.5"
            >
              <dt className="shrink-0 text-[12px] text-ink-400">{label}</dt>
              <dd className="text-right text-ink">{value}</dd>
            </div>
          ))}
        </dl>

        {error ? (
          <p
            role="alert"
            className="flex items-start gap-2 border-l-2 border-danger bg-danger-soft/40 px-3 py-2 text-[12px] leading-relaxed text-danger"
          >
            <CircleAlert aria-hidden="true" className="mt-px size-3.5 shrink-0" />
            <span>{error}</span>
          </p>
        ) : null}

        <div className="flex flex-wrap items-center gap-3">
          <Button type="submit" variant="primary" size="lg" loading={busy}>
            Submit application
          </Button>
          <span className="text-[12px] text-ink-400">
            Nothing is sent until you press submit.
          </span>
        </div>
      </Section>
    </form>
  )
}

function Section({
  number,
  title,
  description,
  children,
}: {
  number: string
  title: string
  description?: string
  children: ReactNode
}) {
  return (
    <section className="border-t border-line pt-8 first:border-t-0 first:pt-0">
      <header className="mb-5 flex items-baseline gap-3">
        <span className="font-mono text-[11px] tracking-widest text-gold-700">
          {number}
        </span>
        <div>
          <h2 className="font-display text-xl leading-snug text-ink">{title}</h2>
          {description ? (
            <p className="mt-1 text-[12px] leading-relaxed text-ink-500">{description}</p>
          ) : null}
        </div>
      </header>
      <div className="flex flex-col gap-5">{children}</div>
    </section>
  )
}

function CheckList({
  legend,
  hint,
  options,
  selected,
  onToggle,
}: {
  legend: string
  hint?: string
  options: readonly { value: string; label: string }[]
  selected: readonly string[]
  onToggle: (value: string) => void
}) {
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="text-[13px] font-medium text-ink">{legend}</legend>
      {hint ? <p className="text-[12px] leading-relaxed text-ink-400">{hint}</p> : null}
      <div className="grid gap-1.5 sm:grid-cols-2">
        {options.map((option) => {
          const checked = selected.includes(option.value)
          return (
            <label
              key={option.value}
              className="flex items-start gap-2.5 py-1 text-[13px] leading-snug text-ink-600"
            >
              <Checkbox
                className="mt-0.5"
                checked={checked}
                onChange={() => onToggle(option.value)}
              />
              <span>{option.label}</span>
            </label>
          )
        })}
      </div>
    </fieldset>
  )
}
