import QRCode from 'qrcode'

import { requirePageAccess } from '@/server/auth/guard'
import { renderReportPdf } from '@/server/reports/pdf'

import { loadLeaveRecordReport } from '../_data'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/**
 * A4 PDF of the leave decision record.
 *
 * The same loader as the printable page feeds `pdf-lib`, so the download and
 * the on-screen form cannot disagree. The QR is regenerated as PNG here; the
 * page uses a data URL because a scanned PDF needs a raster image.
 */
export async function GET(
  _request: Request,
  context: { params: Promise<{ ref: string }> },
): Promise<Response> {
  await requirePageAccess('/leave')
  const { ref } = await context.params

  const bundle = await loadLeaveRecordReport(ref)
  if (!bundle) {
    return new Response('Record not found.', { status: 404 })
  }

  const verifyUrl = bundle.doc.footer.verifyUrl
  const qrPng = verifyUrl
    ? await QRCode.toBuffer(verifyUrl, {
        type: 'png',
        margin: 1,
        width: 240,
        color: { dark: '#0B2545', light: '#FFFFFF' },
      })
    : null

  const pdf = await renderReportPdf(bundle.doc, qrPng ? new Uint8Array(qrPng) : undefined)

  const filename = `${bundle.reference.replace(/[^A-Za-z0-9]+/g, '-')}-leave-record.pdf`

  return new Response(new Uint8Array(pdf), {
    status: 200,
    headers: {
      'content-type': 'application/pdf',
      'content-disposition': `attachment; filename="${filename}"`,
      'cache-control': 'private, no-store',
      'x-robots-tag': 'noindex, nofollow',
    },
  })
}
