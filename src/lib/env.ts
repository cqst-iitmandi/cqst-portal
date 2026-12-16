import 'server-only'

/**
 * Environment access.
 *
 * Validation is lazy on purpose: `next build` must succeed on a machine that
 * has no secrets (CI, a fresh clone). Anything that actually needs a secret
 * calls `requireEnv`, which throws at runtime with a precise message.
 */

function read(key: string) {
  const value = process.env[key]
  return value && value.trim().length > 0 ? value.trim() : undefined
}

export const env = {
  get supabaseUrl() {
    return read('NEXT_PUBLIC_SUPABASE_URL')
  },
  /**
   * Supabase's newer key format is `sb_publishable_…` and replaces the anon key.
   * Accept either name so a project created today and one created a year ago
   * both work without touching code.
   */
  get supabaseAnonKey() {
    return (
      read('NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY') ??
      read('NEXT_PUBLIC_SUPABASE_ANON_KEY')
    )
  },
  /**
   * Server-side privileged key.
   *
   * Supabase's current model issues `sb_secret_…` keys. The legacy
   * `service_role` JWT still works and is accepted as a fallback, since the
   * local Docker stack still prints one.
   */
  get supabaseSecretKey() {
    return read('SUPABASE_SECRET_KEY') ?? read('SUPABASE_SERVICE_ROLE_KEY')
  },
  get supabaseServiceRoleKey() {
    return read('SUPABASE_SECRET_KEY') ?? read('SUPABASE_SERVICE_ROLE_KEY')
  },
  get appUrl() {
    return read('NEXT_PUBLIC_APP_URL') ?? 'http://172.18.72.31:3000'
  },
  /** Optional Redis. Absent means the in-process/Postgres fallbacks run. */
  get redisUrl() {
    return read('REDIS_URL')
  },
  get signingSecret() {
    return read('APP_SIGNING_SECRET')
  },
  /**
   * Purpose-specific secrets. Reusing the token-signing key for transport auth
   * or field encryption would let anyone who inspects templates forge approval
   * links, so each surface gets its own value (with a fallback only for the
   * field key, so existing ciphertext stays readable during rollout).
   */
  get signingSecretPrevious() {
    return read('APP_SIGNING_SECRET_PREVIOUS')
  },
  get mailProbeSecret() {
    return read('MAIL_PROBE_SECRET')
  },
  get emailPreviewSecret() {
    return read('EMAIL_PREVIEW_SECRET')
  },
  get fieldEncryptionKey() {
    return read('FIELD_ENCRYPTION_KEY')
  },
  get fieldEncryptionKeyPrevious() {
    return read('FIELD_ENCRYPTION_KEY_PREVIOUS')
  },
  get cronSecret() {
    return read('CRON_SECRET')
  },
  get emailProvider() {
    return (read('EMAIL_PROVIDER') ?? 'gmail') as
      | 'gmail'
      | 'resend'
      | 'postmark'
      | 'smtp'
  },
  get gmailUser() {
    return read('GMAIL_USER')
  },
  get gmailAppPassword() {
    return read('GMAIL_APP_PASSWORD')?.replace(/\s+/g, '')
  },
  /** OAuth2 alternative when App Passwords are unavailable on the account. */
  get gmailOauthClientId() {
    return read('GMAIL_OAUTH_CLIENT_ID')
  },
  get gmailOauthClientSecret() {
    return read('GMAIL_OAUTH_CLIENT_SECRET')
  },
  get gmailOauthRefreshToken() {
    return read('GMAIL_OAUTH_REFRESH_TOKEN')
  },
  /** Generic SMTP (institute relay, Brevo, Mailgun, Postmark SMTP). */
  get smtpHost() {
    return read('SMTP_HOST')
  },
  get smtpPort() {
    return Number(read('SMTP_PORT') ?? '587')
  },
  get smtpSecure() {
    return read('SMTP_SECURE') === 'true'
  },
  get smtpUser() {
    return read('SMTP_USER')
  },
  get smtpPassword() {
    return read('SMTP_PASS')
  },
  get gmailInboundLabel() {
    return read('GMAIL_INBOUND_LABEL') ?? 'CQST'
  },
  get emailFromName() {
    return read('EMAIL_FROM_NAME') ?? 'CQST IIT Mandi — Leave Portal'
  },
  get allowedEmailDomains() {
    return (
      read('ALLOWED_EMAIL_DOMAINS') ??
      'iitmandi.ac.in,students.iitmandi.ac.in,projects.iitmandi.ac.in'
    )
      .split(',')
      .map((d) => d.trim().toLowerCase())
      .filter(Boolean)
  },
  get isProduction() {
    return process.env.NODE_ENV === 'production'
  },
}

export function requireEnv(
  key: keyof typeof envKeys,
): string {
  const value = read(envKeys[key])
  if (!value) {
    throw new Error(
      `Missing required environment variable: ${envKeys[key]}. See .env.example.`,
    )
  }
  return value
}

const envKeys = {
  supabaseUrl: 'NEXT_PUBLIC_SUPABASE_URL',
  supabaseAnonKey: 'NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY',
  supabaseSecretKey: 'SUPABASE_SECRET_KEY',
  signingSecret: 'APP_SIGNING_SECRET',
  mailProbeSecret: 'MAIL_PROBE_SECRET',
  emailPreviewSecret: 'EMAIL_PREVIEW_SECRET',
  fieldEncryptionKey: 'FIELD_ENCRYPTION_KEY',
  cronSecret: 'CRON_SECRET',
  gmailUser: 'GMAIL_USER',
  gmailAppPassword: 'GMAIL_APP_PASSWORD',
} as const

/** True when the portal is configured enough to talk to Supabase. */
export function isConfigured() {
  return Boolean(env.supabaseUrl && env.supabaseAnonKey)
}

export function isEmailDomainAllowed(email: string) {
  const domain = email.split('@')[1]?.toLowerCase()
  if (!domain) return false
  return env.allowedEmailDomains.includes(domain)
}
