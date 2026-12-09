'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'

import { Button } from '@/components/ui/button'
import { respondToMeeting, type MeetingResponseChoice } from '@/server/actions/meetings'
import type { MeetingResponse } from '@/types/database'

export interface RsvpButtonsProps {
  meetingId: string
  current: MeetingResponse
}

const CHOICES: ReadonlyArray<{
  value: MeetingResponseChoice
  label: string
}> = [
  { value: 'accepted', label: 'Accept' },
  { value: 'tentative', label: 'Tentative' },
  { value: 'declined', label: 'Decline' },
]

export function RsvpButtons({ meetingId, current }: RsvpButtonsProps) {
  const router = useRouter()
  const [busy, setBusy] = useState<MeetingResponseChoice | null>(null)
  const [error, setError] = useState<string | null>(null)

  async function respond(choice: MeetingResponseChoice) {
    setError(null)
    setBusy(choice)
    try {
      const result = await respondToMeeting(meetingId, choice)
      if (!result.ok) {
        setError(result.message)
        return
      }
      router.refresh()
    } finally {
      setBusy(null)
    }
  }

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        {CHOICES.map((choice) => (
          <Button
            key={choice.value}
            type="button"
            size="sm"
            variant={current === choice.value ? 'primary' : 'outline'}
            loading={busy === choice.value}
            disabled={busy !== null}
            onClick={() => respond(choice.value)}
          >
            {choice.label}
          </Button>
        ))}
      </div>

      {error ? (
        <p role="alert" className="text-[12px] leading-relaxed text-danger">
          {error}
        </p>
      ) : null}
    </div>
  )
}
