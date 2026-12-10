/** Print palette shared by the React sheet and the PDF renderer. */
export const reportPalette = {
  navy: '#0B2545',
  navyDeep: '#081B33',
  gold: '#C9A96E',
  goldText: '#8A6A2F',
  paper: '#F7F4EC',
  cream: '#FBF8F0',
  surface: '#FFFFFF',
  line: '#D9D2C1',
  lineStrong: '#BDB4A0',
  ink: '#12233B',
  inkMuted: '#3E5670',
  inkSoft: '#7C8FA5',
  success: '#2F6B4F',
  warning: '#8A5A15',
  danger: '#8C2F2F',
} as const

export const reportFonts = {
  display: "Georgia, 'Times New Roman', 'Nimbus Roman', serif",
  sans: "'Helvetica Neue', Helvetica, Arial, sans-serif",
  mono: "'Courier New', Courier, monospace",
} as const

export function toneColour(
  tone: 'approved' | 'rejected' | 'pending' | 'neutral',
): string {
  if (tone === 'approved') return reportPalette.success
  if (tone === 'rejected') return reportPalette.danger
  if (tone === 'pending') return reportPalette.warning
  return reportPalette.inkMuted
}

/** PDF standard fonts use WinAnsi; map the few glyphs it cannot encode. */
export function toWinAnsi(value: string): string {
  return value
    .replace(/\u20b9/g, 'INR ')
    .replace(/\u2014/g, '-')
    .replace(/\u2013/g, '-')
    .replace(/\u2018|\u2019/g, "'")
    .replace(/\u201c|\u201d/g, '"')
    .replace(/\u00a0/g, ' ')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
}
