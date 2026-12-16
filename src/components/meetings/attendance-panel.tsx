'use client'

import { useEffect, useRef, useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { Camera, Check, QrCode } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { assignMeetingScanner } from '@/server/actions/meetings'

export interface ScannerOption {
  id: string
  name: string
}

export function ScannerAssignment({
  meetingId,
  currentScannerId,
  options,
}: {
  meetingId: string
  currentScannerId: string | null
  options: readonly ScannerOption[]
}) {
  const router = useRouter()
  const [scannerId, setScannerId] = useState(currentScannerId ?? '')
  const [message, setMessage] = useState<string | null>(null)
  const [pending, startTransition] = useTransition()

  function save() {
    setMessage(null)
    startTransition(async () => {
      const result = await assignMeetingScanner({ meetingId, scannerId })
      if (!result.ok) {
        setMessage(result.message)
        return
      }
      setMessage('Scanner saved.')
      router.refresh()
    })
  }

  return (
    <div className="rounded-sm border border-line bg-surface p-4">
      <p className="text-[13px] font-medium text-ink">Attendance scanner</p>
      <p className="mt-1 text-[12px] leading-relaxed text-ink-400">
        The organiser can scan attendee QR codes during the meeting, or assign another
        member to scan at the door.
      </p>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <select
          aria-label="Assigned scanner"
          value={scannerId}
          onChange={(event) => setScannerId(event.target.value)}
          className="h-9 min-w-[14rem] rounded-xs border border-line bg-paper px-3 text-[13px] text-ink"
        >
          <option value="">Organiser only</option>
          {options.map((person) => (
            <option key={person.id} value={person.id}>
              {person.name}
            </option>
          ))}
        </select>
        <Button type="button" size="sm" onClick={save} loading={pending}>
          Save scanner
        </Button>
      </div>
      {message ? <p className="mt-2 text-[12px] text-ink-600">{message}</p> : null}
    </div>
  )
}

interface ScannerInvitee {
  id: string
  name: string
  token: string
  attendedAt: string | null
}

function extractToken(value: string): string | null {
  const trimmed = value.trim()
  if (/^[0-9a-f]{32}$/i.test(trimmed)) return trimmed.toLowerCase()
  try {
    const url = new URL(trimmed)
    const token = url.searchParams.get('token')
    return token && /^[0-9a-f]{32}$/i.test(token) ? token.toLowerCase() : null
  } catch {
    return null
  }
}

type BarcodeDetectorLike = {
  detect(source: CanvasImageSource): Promise<Array<{ rawValue: string }>>
}
type BarcodeDetectorCtor = new (options?: { formats?: string[] }) => BarcodeDetectorLike

export function MeetingAttendanceScanner({
  invitees,
}: {
  invitees: readonly ScannerInvitee[]
}) {
  const router = useRouter()
  const videoRef = useRef<HTMLVideoElement>(null)
  const streamRef = useRef<MediaStream | null>(null)
  const scanningRef = useRef(true)
  const [cameraOn, setCameraOn] = useState(false)
  const [manual, setManual] = useState('')
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [pending, startTransition] = useTransition()

  const stopCamera = () => {
    scanningRef.current = false
    streamRef.current?.getTracks().forEach((track) => track.stop())
    streamRef.current = null
    setCameraOn(false)
  }

  useEffect(() => () => stopCamera(), [])

  async function mark(token: string) {
    setBusy(token)
    setMessage(null)
    try {
      const response = await fetch(
        `/api/checkin?type=meeting&token=${encodeURIComponent(token)}`,
        { method: 'POST' },
      )
      const body = (await response.json()) as {
        ok?: boolean
        error?: string
        guestName?: string
        alreadyCheckedIn?: boolean
      }
      if (!response.ok || !body.ok) {
        setMessage({ ok: false, text: body.error ?? 'Attendance could not be marked.' })
        return
      }
      setMessage({
        ok: true,
        text: body.alreadyCheckedIn
          ? `${body.guestName ?? 'This attendee'} was already marked present.`
          : `${body.guestName ?? 'Attendee'} marked present.`,
      })
      router.refresh()
    } catch {
      setMessage({ ok: false, text: 'Attendance could not be marked. Check the connection.' })
    } finally {
      setBusy(null)
    }
  }

  async function scanFromCamera() {
    setMessage(null)
    const Ctor = (
      window as unknown as { BarcodeDetector?: BarcodeDetectorCtor }
    ).BarcodeDetector
    if (!Ctor) {
      setMessage({
        ok: false,
        text: 'This browser cannot scan QR codes with the camera. Use the token box or mark from the list below.',
      })
      return
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'environment' },
      })
      streamRef.current = stream
      scanningRef.current = true
      setCameraOn(true)
      const video = videoRef.current
      if (video) {
        video.srcObject = stream
        await video.play()
      }
      const detector = new Ctor({ formats: ['qr_code'] })
      const seen = new Set<string>()
      const tick = async () => {
        if (!scanningRef.current || !videoRef.current) return
        try {
          const codes = await detector.detect(videoRef.current)
          for (const code of codes) {
            const token = extractToken(code.rawValue)
            if (token && !seen.has(token)) {
              seen.add(token)
              await mark(token)
              window.setTimeout(() => seen.delete(token), 4000)
            }
          }
        } catch {
          // A frame can fail while the camera warms up; keep scanning.
        }
        if (scanningRef.current) window.requestAnimationFrame(() => void tick())
      }
      void tick()
    } catch {
      setMessage({ ok: false, text: 'Camera permission was not granted.' })
      stopCamera()
    }
  }

  function submitManual() {
    const token = extractToken(manual)
    if (!token) {
      setMessage({ ok: false, text: 'Paste a valid QR token or check-in link.' })
      return
    }
    setManual('')
    startTransition(async () => {
      await mark(token)
    })
  }

  const attended = invitees.filter((person) => person.attendedAt).length

  return (
    <div className="rounded-sm border border-line bg-surface p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="flex items-center gap-2 text-[13px] font-medium text-ink">
            <QrCode aria-hidden="true" strokeWidth={1.75} className="size-4 text-ink-400" />
            Scan attendance
          </p>
          <p className="mt-1 text-[12px] leading-relaxed text-ink-400">
            Scan an invitee&apos;s QR code or mark them present. Attendance opens only during
            the meeting window.
          </p>
        </div>
        <span className="tnum font-mono text-[12px] text-ink-500">
          {attended}/{invitees.length} present
        </span>
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-2">
        <Button
          type="button"
          size="sm"
          variant={cameraOn ? 'outline' : 'primary'}
          onClick={() => (cameraOn ? stopCamera() : void scanFromCamera())}
        >
          <Camera aria-hidden="true" strokeWidth={1.75} className="size-3.5" />
          {cameraOn ? 'Stop camera' : 'Scan QR with camera'}
        </Button>
        <Input
          value={manual}
          onChange={(event) => setManual(event.target.value)}
          placeholder="Paste QR link or token"
          aria-label="QR token or link"
          className="h-9 max-w-xs"
        />
        <Button type="button" size="sm" variant="outline" onClick={submitManual} loading={pending}>
          Mark token
        </Button>
      </div>

      <video
        ref={videoRef}
        playsInline
        muted
        className={cameraOn ? 'mt-3 max-h-64 w-full max-w-sm rounded-sm border border-line bg-ink' : 'hidden'}
      />

      {message ? (
        <p
          role="status"
          className={`mt-2 text-[12px] ${message.ok ? 'text-success' : 'text-danger'}`}
        >
          {message.text}
        </p>
      ) : null}

      <ul className="mt-4 divide-y divide-line rounded-sm border border-line">
        {invitees.map((person) => (
          <li key={person.id} className="flex items-center justify-between gap-3 px-3 py-2">
            <div className="flex min-w-0 items-center gap-2">
              {person.attendedAt ? (
                <Check aria-hidden="true" strokeWidth={1.75} className="size-3.5 text-success" />
              ) : null}
              <span className="truncate text-[12px] text-ink">{person.name}</span>
            </div>
            {person.attendedAt ? (
              <span className="shrink-0 text-[11px] text-success">Present</span>
            ) : (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                loading={busy === person.token}
                disabled={busy !== null}
                onClick={() => void mark(person.token)}
              >
                Mark present
              </Button>
            )}
          </li>
        ))}
        {invitees.length === 0 ? (
          <li className="px-3 py-4 text-[12px] text-ink-400">No invitees on this meeting.</li>
        ) : null}
      </ul>
    </div>
  )
}
