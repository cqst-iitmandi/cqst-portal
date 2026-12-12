import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { ArrowLeft, Download, ShieldCheck } from 'lucide-react'

import { buttonVariants } from '@/components/ui/button'
import { BrandHeader } from '@/components/layout/brand-header'
import { requirePageAccess } from '@/server/auth/guard'
import { ReportSheet } from '@/server/reports/sheet'

import { loadLeaveRecordReport } from './_data'
import { PrintButton } from './print-button'

export const metadata: Metadata = {
  title: 'Leave Form — Official Record',
}

export default async function LeaveRecordPrintPage({
  params,
}: {
  params: Promise<{ ref: string }>
}) {
  await requirePageAccess('/leave')
  const { ref } = await params
  const bundle = await loadLeaveRecordReport(ref)
  if (!bundle) notFound()

  return (
    <div className="space-y-5">
      <div className="no-print flex flex-wrap items-center justify-between gap-3 border-b border-line pb-4">
        <div className="flex flex-wrap items-center gap-3">
          <Link
            href={`/leave/${bundle.tail}`}
            className="inline-flex items-center gap-1.5 rounded-xs text-[12px] font-medium text-ink-500 hover:text-ink"
          >
            <ArrowLeft aria-hidden="true" strokeWidth={1.75} className="size-3.5" />
            Back to request
          </Link>
          <span className="text-[12px] text-ink-400">
            Print this page, or download the A4 PDF.
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <PrintButton />
          <a
            href={`/leave/${bundle.tail}/record/pdf`}
            className={buttonVariants({ variant: 'primary', size: 'sm' })}
          >
            <Download aria-hidden="true" strokeWidth={1.75} className="size-3.5" />
            Download PDF
          </a>
          <Link
            href={`/verify/${bundle.tail}`}
            className={buttonVariants({ variant: 'outline', size: 'sm' })}
          >
            <ShieldCheck aria-hidden="true" strokeWidth={1.75} className="size-3.5" />
            Public verifier
          </Link>
        </div>
      </div>

      {/* Print-only letterhead: the screen toolbar already labels the page, so
          the printed copy is what actually needs the two marks and the name. */}
      <div className="hidden print:mb-5 print:block print:border-b print:border-line print:pb-4">
        <BrandHeader compact orgCode={bundle.orgCode} />
      </div>

      <div className="mx-auto max-w-[880px] border border-line bg-surface print:max-w-none print:border-0">
        <ReportSheet doc={bundle.doc} qrDataUrl={bundle.qrDataUrl} />
      </div>

      <style>{`
        @media print {
          @page { size: A4; margin: 12mm; }
          article { break-inside: auto; }
          article section { break-inside: avoid; }
        }
      `}</style>
    </div>
  )
}
