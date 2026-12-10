/**
 * Email design tokens.
 *
 * Inline hex values on purpose: an inbox has no CSS variables and strips every
 * <style> block it does not control. The portal's Tailwind tokens therefore do
 * not reach a message — this file is the single source of truth for mail.
 *
 * The portal address is fixed to the IP the server actually serves. A hostname
 * that needs a client-side `hosts` edit is never the address we send people to.
 */

export const PORTAL_URL = 'http://172.18.72.31:3000'

export const emailPalette = {
  navy: '#0B2545',
  navyDeep: '#081B33',
  gold: '#C9A96E',
  goldText: '#8A6A2F',
  goldFaint: '#F3EAD6',
  paper: '#F6F3EA',
  cream: '#FBF8F0',
  surface: '#FFFFFF',
  line: '#E2DCCD',
  lineStrong: '#CFC6B2',
  ink: '#12233B',
  inkMuted: '#3E5670',
  inkSoft: '#7C8FA5',
  success: '#2F6B4F',
  successTint: '#EEF5F0',
  warning: '#8A5A15',
  warningTint: '#FAF2E2',
  danger: '#8C2F2F',
  dangerTint: '#F9EEEC',
  infoTint: '#EDF2F8',
} as const

export const emailFonts = {
  display: "Georgia, 'Times New Roman', 'Nimbus Roman', serif",
  sans: "'Helvetica Neue', Helvetica, Arial, sans-serif",
  mono: "'Courier New', Courier, monospace",
} as const

/** Shared mixin values that more than one component needs. */
export const emailMetrics = {
  containerWidth: 600,
  desktopGutter: '34px',
  mobileGutter: '22px',
} as const
