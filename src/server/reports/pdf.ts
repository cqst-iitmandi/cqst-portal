import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import {
  PDFDocument,
  StandardFonts,
  rgb,
  type PDFFont,
  type PDFImage,
  type PDFPage,
  type RGB,
} from 'pdf-lib'

import { reportPalette, toWinAnsi } from './theme'
import { INSTITUTE, type ReportDocument, type ReportTable } from './types'

/**
 * A4 renderer for {@link ReportDocument}.
 *
 * `pdf-lib` is already a dependency, so the download is a real PDF rather than a
 * print dialog. The layout mirrors `ReportSheet` closely enough that the paper
 * copy and the file look like the same form. Standard fonts only — no font file
 * to ship, and WinAnsi-safe text (see `toWinAnsi`).
 */

const PAGE_WIDTH = 595.28
const PAGE_HEIGHT = 841.89
const MARGIN = 42
const CONTENT_WIDTH = PAGE_WIDTH - MARGIN * 2
const BOTTOM_LIMIT = MARGIN + 26

interface Fonts {
  sans: PDFFont
  sansBold: PDFFont
  serif: PDFFont
  serifBold: PDFFont
  mono: PDFFont
  monoBold: PDFFont
}

interface Cursor {
  page: PDFPage
  y: number
}

export async function renderReportPdf(
  doc: ReportDocument,
  qrPng?: Uint8Array,
): Promise<Uint8Array> {
  const pdf = await PDFDocument.create()
  const fonts: Fonts = {
    sans: await pdf.embedFont(StandardFonts.Helvetica),
    sansBold: await pdf.embedFont(StandardFonts.HelveticaBold),
    serif: await pdf.embedFont(StandardFonts.TimesRoman),
    serifBold: await pdf.embedFont(StandardFonts.TimesRomanBold),
    mono: await pdf.embedFont(StandardFonts.Courier),
    monoBold: await pdf.embedFont(StandardFonts.CourierBold),
  }

  const colours = {
    navy: hex(reportPalette.navy),
    gold: hex(reportPalette.gold),
    paper: hex(reportPalette.paper),
    cream: hex(reportPalette.cream),
    line: hex(reportPalette.line),
    lineStrong: hex(reportPalette.lineStrong),
    ink: hex(reportPalette.ink),
    inkMuted: hex(reportPalette.inkMuted),
    inkSoft: hex(reportPalette.inkSoft),
    success: hex(reportPalette.success),
    white: rgb(1, 1, 1),
  }

  const qrImage = qrPng ? await pdf.embedPng(qrPng) : null

  const embedPublicPng = async (name: string): Promise<PDFImage | null> => {
    try {
      const bytes = readFileSync(join(process.cwd(), 'public', 'brand', name))
      return await pdf.embedPng(bytes)
    } catch {
      return null
    }
  }
  const [instituteLogo, orgLogo] = await Promise.all([
    embedPublicPng('iitmandi-logo.png'),
    embedPublicPng('cqst-logo.png'),
  ])

  const cursor: Cursor = {
    page: pdf.addPage([PAGE_WIDTH, PAGE_HEIGHT]),
    y: PAGE_HEIGHT - MARGIN,
  }

  const newPage = () => {
    cursor.page = pdf.addPage([PAGE_WIDTH, PAGE_HEIGHT])
    cursor.y = PAGE_HEIGHT - MARGIN
  }

  const ensure = (height: number) => {
    if (cursor.y - height < BOTTOM_LIMIT) newPage()
  }

  const draw = (
    value: string,
    x: number,
    y: number,
    font: PDFFont,
    size: number,
    colour: RGB = colours.ink,
    maxWidth?: number,
  ) => {
    const safe = toWinAnsi(value)
    const text = maxWidth ? ellipsis(safe, font, size, maxWidth) : safe
    if (!text) return
    cursor.page.drawText(text, { x, y, size, font, color: colour })
  }

  const drawCentred = (
    value: string,
    y: number,
    font: PDFFont,
    size: number,
    colour: RGB = colours.ink,
  ) => {
    const safe = toWinAnsi(value)
    const width = font.widthOfTextAtSize(safe, size)
    cursor.page.drawText(safe, {
      x: MARGIN + (CONTENT_WIDTH - width) / 2,
      y,
      size,
      font,
      color: colour,
    })
  }

  const rule = (y: number, colour: RGB, thickness: number) => {
    cursor.page.drawLine({
      start: { x: MARGIN, y },
      end: { x: PAGE_WIDTH - MARGIN, y },
      thickness,
      color: colour,
    })
  }

  // ── Office letterhead: IIT Mandi logo left, CQST logo right ───────────────
  cursor.y -= 8
  const headerTop = cursor.y
  let logoBottom = headerTop
  if (instituteLogo) {
    const fitted = instituteLogo.scaleToFit(52, 52)
    cursor.page.drawImage(instituteLogo, {
      x: MARGIN,
      y: headerTop - fitted.height,
      width: fitted.width,
      height: fitted.height,
    })
    logoBottom = Math.min(logoBottom, headerTop - fitted.height)
  }
  if (orgLogo) {
    const fitted = orgLogo.scaleToFit(184, 50)
    cursor.page.drawImage(orgLogo, {
      x: PAGE_WIDTH - MARGIN - fitted.width,
      y: headerTop - fitted.height,
      width: fitted.width,
      height: fitted.height,
    })
    logoBottom = Math.min(logoBottom, headerTop - fitted.height)
  }
  cursor.y = logoBottom - 12
  drawCentred(INSTITUTE.name, cursor.y, fonts.serifBold, 13, colours.navy)
  cursor.y -= 14
  drawCentred(INSTITUTE.address, cursor.y, fonts.sans, 8, colours.inkMuted)
  cursor.y -= 10
  rule(cursor.y, colours.navy, 1.1)
  cursor.y -= 3
  rule(cursor.y, colours.gold, 0.9)
  cursor.y -= 16

  // Reference and status row.
  draw(`Reference: ${doc.reference}`, MARGIN, cursor.y, fonts.mono, 8, colours.ink)
  const statusText = doc.status.label.toUpperCase()
  const statusWidth = fonts.monoBold.widthOfTextAtSize(toWinAnsi(statusText), 8)
  draw(
    statusText,
    PAGE_WIDTH - MARGIN - statusWidth,
    cursor.y,
    fonts.monoBold,
    8,
    toneRgb(doc.status.tone),
  )
  cursor.y -= 14

  // ── Title block ───────────────────────────────────────────────────────────
  drawCentred(doc.formTitle.toUpperCase(), cursor.y, fonts.serifBold, 13.5, colours.navy)
  cursor.y -= 13
  drawCentred(doc.subtitle, cursor.y, fonts.sans, 9, colours.inkMuted)
  cursor.y -= 11
  if (doc.ordinance) {
    drawCentred(doc.ordinance, cursor.y, fonts.mono, 7, colours.inkSoft)
    cursor.y -= 11
  }
  cursor.y -= 4

  // ── Meta strip ────────────────────────────────────────────────────────────
  if (doc.meta.length > 0) {
    const rows = chunk(doc.meta, 3)
    for (const row of rows) {
      ensure(30)
      const top = cursor.y
      cursor.page.drawRectangle({
        x: MARGIN,
        y: top - 26,
        width: CONTENT_WIDTH,
        height: 26,
        color: colours.paper,
        borderColor: colours.line,
        borderWidth: 0.6,
      })
      const cellWidth = CONTENT_WIDTH / row.length
      row.forEach((field, index) => {
        const x = MARGIN + index * cellWidth + 6
        draw(field.label.toUpperCase(), x, top - 10, fonts.mono, 6.5, colours.inkSoft)
        draw(field.value, x, top - 20, fonts.sansBold, 8.5, colours.ink, cellWidth - 12)
      })
      cursor.y = top - 32
    }
  }

  // ── Sections ──────────────────────────────────────────────────────────────
  for (const section of doc.sections) {
    ensure(46)
    drawSectionHeading(cursor, section.title, colours, fonts, draw)

    if (section.fields && section.fields.length > 0) {
      drawFields(section.fields, cursor, fonts, colours, draw, ensure)
    }

    for (const paragraph of section.paragraphs ?? []) {
      const lines = wrap(paragraph.text, fonts.sans, 9, CONTENT_WIDTH - 16)
      ensure(lines.length * 11 + (paragraph.label ? 24 : 12))
      if (paragraph.label) {
        draw(
          paragraph.label.toUpperCase(),
          MARGIN + 8,
          cursor.y - 2,
          fonts.mono,
          6.5,
          colours.inkSoft,
        )
        cursor.y -= 10
      }
      for (const line of lines) {
        draw(line, MARGIN + 8, cursor.y - 4, fonts.sans, 9, colours.ink)
        cursor.y -= 11
      }
      cursor.y -= 4
    }

    if (section.table) {
      drawTable(section.table, cursor, fonts, colours, ensure)
    }
  }

  // ── Signatures ────────────────────────────────────────────────────────────
  if (doc.signatures.length > 0) {
    ensure(90)
    drawSectionHeading(cursor, 'Signatures', colours, fonts, draw)
    const groups = chunk(doc.signatures, 3)
    for (const group of groups) {
      const boxWidth = (CONTENT_WIDTH - 16) / 3
      const boxHeight = 82
      ensure(boxHeight + 8)
      const top = cursor.y
      group.forEach((signature, index) => {
        const x = MARGIN + index * (boxWidth + 8)
        cursor.page.drawRectangle({
          x,
          y: top - boxHeight,
          width: boxWidth,
          height: boxHeight,
          borderColor: colours.line,
          borderWidth: 0.7,
        })
        draw(
          signature.title.toUpperCase(),
          x + 6,
          top - 10,
          fonts.monoBold,
          6.5,
          colours.inkMuted,
          boxWidth - 12,
        )
        cursor.page.drawLine({
          start: { x: x + 6, y: top - 46 },
          end: { x: x + boxWidth - 6, y: top - 46 },
          thickness: 0.6,
          color: colours.inkSoft,
        })
        draw(
          signature.name,
          x + 6,
          top - 56,
          fonts.sansBold,
          8,
          colours.ink,
          boxWidth - 12,
        )
        if (signature.detail) {
          draw(
            signature.detail,
            x + 6,
            top - 64,
            fonts.sans,
            6.5,
            colours.inkMuted,
            boxWidth - 12,
          )
        }
        if (signature.signature) {
          draw(
            'DIGITALLY SIGNED',
            x + 6,
            top - 72,
            fonts.monoBold,
            5.6,
            colours.success,
            boxWidth - 12,
          )
          draw(
            `sig:${signature.signature}`,
            x + 6,
            top - 79,
            fonts.mono,
            5.8,
            colours.inkMuted,
            boxWidth - 12,
          )
        }
      })
      cursor.y = top - boxHeight - 10
    }
  }

  // ── Office use ────────────────────────────────────────────────────────────
  ensure(70)
  drawSectionHeading(cursor, doc.officeUse.title, colours, fonts, draw)
  drawTable(doc.officeUse.table, cursor, fonts, colours, ensure)

  if (doc.officeUse.signatures.length > 0) {
    ensure(72)
    const top = cursor.y
    const columnWidth = CONTENT_WIDTH / doc.officeUse.signatures.length
    doc.officeUse.signatures.forEach((signature, index) => {
      const x = MARGIN + index * columnWidth
      cursor.page.drawLine({
        start: { x: x + 4, y: top - 34 },
        end: { x: x + columnWidth - 16, y: top - 34 },
        thickness: 0.6,
        color: colours.inkSoft,
      })
      draw(
        signature.title,
        x + 4,
        top - 43,
        fonts.sansBold,
        8,
        colours.ink,
        columnWidth - 20,
      )
      if (signature.detail) {
        draw(
          signature.detail,
          x + 4,
          top - 52,
          fonts.sans,
          7,
          colours.inkMuted,
          columnWidth - 20,
        )
      }
      if (signature.signature) {
        draw(
          'DIGITALLY SIGNED',
          x + 4,
          top - 60,
          fonts.monoBold,
          5.4,
          colours.success,
          columnWidth - 20,
        )
        draw(
          `sig:${signature.signature}`,
          x + 4,
          top - 67,
          fonts.mono,
          5.6,
          colours.inkMuted,
          columnWidth - 20,
        )
      }
    })
    cursor.y = top - 72
  }

  if (doc.officeUse.note) {
    const lines = wrap(doc.officeUse.note, fonts.sans, 7.5, CONTENT_WIDTH)
    ensure(lines.length * 9 + 6)
    for (const line of lines) {
      draw(line, MARGIN, cursor.y - 2, fonts.sans, 7.5, colours.inkMuted)
      cursor.y -= 9
    }
  }

  // ── External sanction (Dean Academics) ────────────────────────────────────
  // Printed only when the decision is reserved above the chair. The platform
  // records the chair's endorsement; these lines are blank for the office to
  // complete from the institute's own approval.
  if (doc.externalSanction) {
    ensure(78)
    drawSectionHeading(cursor, 'External Sanction', colours, fonts, draw)
    const top = cursor.y
    const noteWidth = CONTENT_WIDTH - 170
    draw(doc.externalSanction.title, MARGIN + 8, top - 12, fonts.sansBold, 10, colours.navy)
    let noteY = top - 24
    for (const line of wrap(doc.externalSanction.note, fonts.sans, 8, noteWidth)) {
      draw(line, MARGIN + 8, noteY, fonts.sans, 8, colours.inkMuted)
      noteY -= 9
    }

    const sigX = MARGIN + CONTENT_WIDTH - 150
    cursor.page.drawLine({
      start: { x: sigX, y: top - 40 },
      end: { x: MARGIN + CONTENT_WIDTH - 10, y: top - 40 },
      thickness: 0.6,
      color: colours.inkSoft,
    })
    draw('Signature', sigX, top - 50, fonts.sansBold, 8, colours.ink)
    draw('Date', sigX + 84, top - 50, fonts.sansBold, 8, colours.ink)
    draw('Institute sanction pending / attached', sigX, top - 60, fonts.sans, 6.5, colours.inkSoft)

    cursor.y = Math.min(noteY, top - 62)
  }

  // ── Certification and seal ────────────────────────────────────────────────
  ensure(96)
  cursor.y -= 8
  rule(cursor.y, colours.navy, 1.1)
  cursor.y -= 12

  const textWidth = qrImage ? CONTENT_WIDTH - 84 : CONTENT_WIDTH
  draw('OFFICE CERTIFICATION', MARGIN, cursor.y, fonts.monoBold, 6.5, colours.ink)
  cursor.y -= 11
  for (const line of doc.certification) {
    const wrapped = wrap(line, fonts.sans, 8, textWidth)
    ensure(wrapped.length * 10 + 4)
    for (const part of wrapped) {
      draw(part, MARGIN, cursor.y, fonts.sans, 8, colours.inkMuted)
      cursor.y -= 10
    }
    cursor.y -= 1
  }

  if (doc.footer.hash) {
    const hashLines = wrap(`Chain head: ${doc.footer.hash}`, fonts.mono, 6.5, textWidth)
    ensure(hashLines.length * 8 + 4)
    for (const line of hashLines) {
      draw(line, MARGIN, cursor.y, fonts.mono, 6.5, colours.inkSoft)
      cursor.y -= 8
    }
  }
  if (doc.footer.verifyUrl) {
    draw(
      doc.footer.verifyUrl,
      MARGIN,
      cursor.y,
      fonts.mono,
      6.5,
      colours.inkMuted,
      textWidth,
    )
    cursor.y -= 9
  }
  if (doc.footer.note) {
    for (const line of wrap(doc.footer.note, fonts.sans, 6.5, textWidth)) {
      draw(line, MARGIN, cursor.y, fonts.sans, 6.5, colours.inkSoft)
      cursor.y -= 8
    }
  }

  if (qrImage) {
    const qrSize = 62
    const qrX = PAGE_WIDTH - MARGIN - qrSize
    const qrY = Math.max(BOTTOM_LIMIT + 4, cursor.y - 6)
    cursor.page.drawImage(qrImage, { x: qrX, y: qrY, width: qrSize, height: qrSize })
    draw('SCAN TO VERIFY', qrX, qrY - 8, fonts.mono, 5.5, colours.inkSoft, qrSize)
  }

  // ── Page footers ──────────────────────────────────────────────────────────
  const pages = pdf.getPages()
  pages.forEach((page, index) => {
    const label = `Page ${index + 1} of ${pages.length} · ${doc.reference}`
    const width = fonts.mono.widthOfTextAtSize(toWinAnsi(label), 6.5)
    page.drawText(toWinAnsi(label), {
      x: (PAGE_WIDTH - width) / 2,
      y: MARGIN - 14,
      size: 6.5,
      font: fonts.mono,
      color: colours.inkSoft,
    })
  })

  return pdf.save()
}

// ── Drawing helpers ─────────────────────────────────────────────────────────

type DrawText = (
  value: string,
  x: number,
  y: number,
  font: PDFFont,
  size: number,
  colour?: RGB,
  maxWidth?: number,
) => void

function drawSectionHeading(
  cursor: Cursor,
  title: string,
  colours: Record<string, RGB>,
  fonts: Fonts,
  draw: DrawText,
) {
  const navy = colours.navy ?? rgb(0, 0, 0)
  const paper = colours.paper ?? rgb(0.96, 0.96, 0.96)
  const gold = colours.gold ?? rgb(0.7, 0.6, 0.4)
  const ink = colours.ink ?? rgb(0, 0, 0)

  cursor.page.drawRectangle({
    x: MARGIN,
    y: cursor.y - 16,
    width: CONTENT_WIDTH,
    height: 16,
    color: paper,
    borderColor: navy,
    borderWidth: 0.4,
  })
  cursor.page.drawRectangle({
    x: MARGIN,
    y: cursor.y - 16,
    width: 3,
    height: 16,
    color: gold,
  })
  draw(title.toUpperCase(), MARGIN + 8, cursor.y - 11, fonts.monoBold, 7, ink)
  cursor.y -= 16
}

function drawFields(
  fields: ReportDocument['sections'][number]['fields'],
  cursor: Cursor,
  fonts: Fonts,
  colours: Record<string, RGB>,
  draw: DrawText,
  ensure: (height: number) => void,
) {
  if (!fields || fields.length === 0) return
  const line = colours.line ?? rgb(0.85, 0.85, 0.85)
  const ink = colours.ink ?? rgb(0, 0, 0)
  const soft = colours.inkSoft ?? rgb(0.5, 0.5, 0.5)

  for (const pair of chunk(fields, 2)) {
    const cellWidth = CONTENT_WIDTH / 2
    const valueLines = pair.map((field) =>
      wrap(field.value, fonts.sans, 8.5, cellWidth - 16),
    )
    const rowHeight = Math.max(...valueLines.map((lines) => lines.length)) * 10 + 16
    ensure(rowHeight + 4)
    const top = cursor.y

    cursor.page.drawLine({
      start: { x: MARGIN + cellWidth, y: top },
      end: { x: MARGIN + cellWidth, y: top - rowHeight },
      thickness: 0.5,
      color: line,
    })
    cursor.page.drawLine({
      start: { x: MARGIN, y: top - rowHeight },
      end: { x: MARGIN + CONTENT_WIDTH, y: top - rowHeight },
      thickness: 0.5,
      color: line,
    })

    pair.forEach((field, index) => {
      const x = MARGIN + index * cellWidth + 6
      draw(field.label.toUpperCase(), x, top - 9, fonts.mono, 6.2, soft, cellWidth - 12)
      const lines = valueLines[index] ?? ['']
      lines.forEach((value, lineIndex) => {
        draw(value, x, top - 20 - lineIndex * 10, fonts.sans, 8.5, ink, cellWidth - 12)
      })
    })

    cursor.y = top - rowHeight
  }
}

function drawTable(
  table: ReportTable,
  cursor: Cursor,
  fonts: Fonts,
  colours: Record<string, RGB>,
  ensure: (height: number) => void,
) {
  const line = colours.line ?? rgb(0.85, 0.85, 0.85)
  const ink = colours.ink ?? rgb(0, 0, 0)
  const navy = colours.navy ?? rgb(0, 0, 0)
  const paper = colours.paper ?? rgb(0.96, 0.96, 0.96)
  const white = colours.white ?? rgb(1, 1, 1)

  const widths = columnWidths(table.columns.length, CONTENT_WIDTH)
  const headerHeight = 16

  const drawHeader = () => {
    cursor.page.drawRectangle({
      x: MARGIN,
      y: cursor.y - headerHeight,
      width: CONTENT_WIDTH,
      height: headerHeight,
      color: navy,
    })
    let x = MARGIN
    table.columns.forEach((column, index) => {
      const width = widths[index] ?? 0
      drawCellText(
        cursor.page,
        column.label.toUpperCase(),
        x,
        cursor.y,
        width,
        headerHeight,
        fonts.monoBold,
        6.3,
        white,
        column.align,
      )
      x += width
    })
    cursor.y -= headerHeight
  }

  ensure(headerHeight + 20)
  drawHeader()

  if (table.rows.length === 0) {
    ensure(20)
    cursor.page.drawRectangle({
      x: MARGIN,
      y: cursor.y - 18,
      width: CONTENT_WIDTH,
      height: 18,
      color: white,
      borderColor: line,
      borderWidth: 0.5,
    })
    drawCellText(
      cursor.page,
      table.emptyText ?? 'Nothing recorded.',
      MARGIN,
      cursor.y,
      CONTENT_WIDTH,
      18,
      fonts.sans,
      7.5,
      colours.inkSoft ?? ink,
      'left',
    )
    cursor.y -= 18
    return
  }

  table.rows.forEach((row) => {
    const cellLines = row.map((cell, index) =>
      wrap(cell, fonts.sans, 7.5, (widths[index] ?? 0) - 10),
    )
    const rowHeight =
      Math.max(...cellLines.map((lines) => Math.max(1, lines.length))) * 9 + 6
    const needed = rowHeight
    if (cursor.y - needed < BOTTOM_LIMIT) {
      ensure(headerHeight + needed)
      drawHeader()
    }
    const top = cursor.y
    cursor.page.drawRectangle({
      x: MARGIN,
      y: top - rowHeight,
      width: CONTENT_WIDTH,
      height: rowHeight,
      color: white,
      borderColor: line,
      borderWidth: 0.4,
    })
    let x = MARGIN
    table.columns.forEach((column, index) => {
      const width = widths[index] ?? 0
      if (index > 0) {
        cursor.page.drawLine({
          start: { x, y: top },
          end: { x, y: top - rowHeight },
          thickness: 0.4,
          color: line,
        })
      }
      const lines = cellLines[index] ?? ['']
      lines.forEach((value, lineIndex) => {
        const textWidth = fonts.sans.widthOfTextAtSize(toWinAnsi(value), 7.5)
        const align = column.align ?? 'left'
        const textX =
          align === 'right'
            ? x + width - 5 - textWidth
            : align === 'center'
              ? x + (width - textWidth) / 2
              : x + 5
        drawTextAt(
          cursor.page,
          value,
          textX,
          top - 11 - lineIndex * 9,
          fonts.sans,
          7.5,
          ink,
        )
      })
      x += width
    })
    cursor.y = top - rowHeight
  })

  if (table.totalRow) {
    ensure(18)
    const top = cursor.y
    cursor.page.drawRectangle({
      x: MARGIN,
      y: top - 18,
      width: CONTENT_WIDTH,
      height: 18,
      color: paper,
      borderColor: line,
      borderWidth: 0.5,
    })
    let x = MARGIN
    table.totalRow.forEach((cell, index) => {
      const width = widths[index] ?? 0
      const align = table.columns[index]?.align ?? 'left'
      drawCellText(cursor.page, cell, x, top, width, 18, fonts.sansBold, 7.5, ink, align)
      x += width
    })
    cursor.y = top - 18
  }
}

function drawCellText(
  page: PDFPage,
  value: string,
  x: number,
  top: number,
  width: number,
  height: number,
  font: PDFFont,
  size: number,
  colour: RGB,
  align: 'left' | 'right' | 'center' = 'left',
) {
  const safe = toWinAnsi(value)
  const textWidth = font.widthOfTextAtSize(safe, size)
  const textX =
    align === 'right'
      ? x + width - 5 - textWidth
      : align === 'center'
        ? x + (width - textWidth) / 2
        : x + 5
  // pdf-lib takes a baseline; this centring approximation is stable for the
  // small sizes used in the table header and totals row.
  const baseline = top - height / 2 - size * 0.35
  page.drawText(safe, { x: textX, y: baseline, size, font, color: colour })
}

function drawTextAt(
  page: PDFPage,
  value: string,
  x: number,
  y: number,
  font: PDFFont,
  size: number,
  colour: RGB,
) {
  page.drawText(toWinAnsi(value), { x, y, size, font, color: colour })
}

function columnWidths(count: number, total: number): number[] {
  if (count <= 0) return []
  const width = total / count
  return Array.from({ length: count }, (_, index) =>
    index === count - 1 ? total - width * (count - 1) : width,
  )
}

function wrap(value: string, font: PDFFont, size: number, maxWidth: number): string[] {
  const input = toWinAnsi(value)
  const paragraphs = input.split('\n')
  const lines: string[] = []

  for (const paragraph of paragraphs) {
    if (paragraph.trim().length === 0) {
      lines.push('')
      continue
    }

    const words = paragraph.split(/\s+/)
    let current = ''

    for (const word of words) {
      const candidate = current.length === 0 ? word : `${current} ${word}`
      if (font.widthOfTextAtSize(candidate, size) <= maxWidth) {
        current = candidate
        continue
      }
      if (current.length > 0) lines.push(current)
      if (font.widthOfTextAtSize(word, size) <= maxWidth) {
        current = word
      } else {
        let chunk = ''
        for (const character of word) {
          if (font.widthOfTextAtSize(chunk + character, size) > maxWidth) {
            lines.push(chunk)
            chunk = character
          } else {
            chunk += character
          }
        }
        current = chunk
      }
    }

    if (current.length > 0) lines.push(current)
  }

  return lines.length > 0 ? lines : ['']
}

function ellipsis(value: string, font: PDFFont, size: number, maxWidth: number): string {
  if (font.widthOfTextAtSize(value, size) <= maxWidth) return value
  let result = value
  while (result.length > 1 && font.widthOfTextAtSize(`${result}…`, size) > maxWidth) {
    result = result.slice(0, -1)
  }
  return `${result}…`
}

function chunk<T>(items: readonly T[], size: number): T[][] {
  const result: T[][] = []
  for (let index = 0; index < items.length; index += size) {
    result.push(items.slice(index, index + size))
  }
  return result
}

function hex(value: string): RGB {
  const normalised = value.replace('#', '')
  const parsed = Number.parseInt(normalised, 16)
  return rgb(
    ((parsed >> 16) & 255) / 255,
    ((parsed >> 8) & 255) / 255,
    (parsed & 255) / 255,
  )
}

function toneRgb(tone: ReportDocument['status']['tone']): RGB {
  if (tone === 'approved') return hex(reportPalette.success)
  if (tone === 'rejected') return hex(reportPalette.danger)
  if (tone === 'pending') return hex(reportPalette.warning)
  return hex(reportPalette.inkMuted)
}
