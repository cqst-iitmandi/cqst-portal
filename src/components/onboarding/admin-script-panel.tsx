'use client'

import { useState } from 'react'
import { Check, Copy, Download } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { onboardingAdminCopy } from './admin-copy'

export interface OnboardingScriptPanelProps {
  script: string
  reference: string
}

/** Shows the generated provisioning script with copy and download. */
export function OnboardingScriptPanel({ script, reference }: OnboardingScriptPanelProps) {
  const copy = onboardingAdminCopy.script
  const [copied, setCopied] = useState(false)

  async function onCopy() {
    try {
      await navigator.clipboard.writeText(script)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 2000)
    } catch {
      setCopied(false)
    }
  }

  function onDownload() {
    const blob = new Blob([script], { type: 'text/x-shellscript;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = `cqst-provision-${reference.replace(/[^A-Za-z0-9_-]+/g, '-')}.sh`
    document.body.append(anchor)
    anchor.click()
    anchor.remove()
    URL.revokeObjectURL(url)
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" variant="outline" size="sm" onClick={onDownload}>
          <Download aria-hidden="true" strokeWidth={1.75} className="size-3.5" />
          {copy.download}
        </Button>
        <Button type="button" variant="ghost" size="sm" onClick={onCopy}>
          {copied ? (
            <Check aria-hidden="true" strokeWidth={1.75} className="size-3.5" />
          ) : (
            <Copy aria-hidden="true" strokeWidth={1.75} className="size-3.5" />
          )}
          {copied ? copy.copied : copy.copy}
        </Button>
      </div>

      <pre className="max-h-96 overflow-auto rounded-sm border border-line bg-paper px-4 py-3 font-mono text-[11px] leading-relaxed text-ink-600">
        {script}
      </pre>
    </div>
  )
}
