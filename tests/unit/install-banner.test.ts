import { readFileSync } from 'node:fs'

import { describe, expect, it } from 'vitest'

import {
  INSTALL_BANNER_STORAGE_KEY,
  type BannerStorage,
  installBannerTitle,
  isInstallPage,
  readInstallBannerSeenState,
  shouldShowInstallBanner,
  writeInstallBannerSeen,
} from '@/components/pwa/install-banner'

/**
 * The install banner is a once-per-browser notice, not a permanent fixture
 * (audit: "Install the portal" stayed on every page until dismissed). The
 * storage model is "seen": the first display records the flag, so the next load
 * is clean even if nobody clicked the cross.
 */

function memoryStorage(initial: Record<string, string> = {}): BannerStorage & {
  read(): Record<string, string>
} {
  const data = new Map(Object.entries(initial))
  return {
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => {
      data.set(key, value)
    },
    read: () => Object.fromEntries(data),
  }
}

const failingStorage: BannerStorage = {
  getItem() {
    throw new Error('storage blocked')
  },
  setItem() {
    throw new Error('storage blocked')
  },
}

describe('install banner storage key', () => {
  it('is a "seen" flag, never a "dismissed" one', () => {
    expect(INSTALL_BANNER_STORAGE_KEY).toBe('cqst:install-banner-seen')
    expect(INSTALL_BANNER_STORAGE_KEY).not.toContain('dismiss')
  })
})

describe('first visit, second visit', () => {
  it('shows on the first visit and hides on every later one', () => {
    const storage = memoryStorage()

    const firstVisit = readInstallBannerSeenState(storage)
    expect(firstVisit).toBe('unseen')
    expect(
      shouldShowInstallBanner({ standalone: false, pathname: '/dashboard', seen: firstVisit }),
    ).toBe(true)

    // The effect that runs on first display writes the flag.
    expect(writeInstallBannerSeen(storage)).toBe(true)
    expect(storage.read()).toEqual({ [INSTALL_BANNER_STORAGE_KEY]: '1' })

    const secondVisit = readInstallBannerSeenState(storage)
    expect(secondVisit).toBe('seen')
    expect(
      shouldShowInstallBanner({ standalone: false, pathname: '/dashboard', seen: secondVisit }),
    ).toBe(false)
  })

  it('hides everywhere once seen, on any route', () => {
    for (const pathname of ['/dashboard', '/calendar', '/chat', '/settings']) {
      expect(shouldShowInstallBanner({ standalone: false, pathname, seen: 'seen' })).toBe(false)
    }
  })
})

describe('paths and installed mode', () => {
  it('hides in standalone mode', () => {
    expect(
      shouldShowInstallBanner({ standalone: true, pathname: '/dashboard', seen: 'unseen' }),
    ).toBe(false)
  })

  it('hides on the /install page itself', () => {
    expect(isInstallPage('/install')).toBe(true)
    expect(isInstallPage('/install/steps')).toBe(true)
    expect(isInstallPage('/installation')).toBe(false)
    expect(isInstallPage(null)).toBe(false)
    expect(
      shouldShowInstallBanner({ standalone: false, pathname: '/install', seen: 'unseen' }),
    ).toBe(false)
  })

  it('treats a missing pathname as "not the install page"', () => {
    expect(
      shouldShowInstallBanner({ standalone: false, pathname: undefined, seen: 'unseen' }),
    ).toBe(true)
  })

  it('hides when installed and seen, whichever check fires first', () => {
    expect(
      shouldShowInstallBanner({ standalone: true, pathname: '/install', seen: 'seen' }),
    ).toBe(false)
  })
})

describe('blocked storage', () => {
  it('reports the state as unavailable instead of throwing', () => {
    expect(readInstallBannerSeenState(failingStorage)).toBe('unavailable')
  })

  it('shows once per visit and records nothing when storage is blocked', () => {
    const state = readInstallBannerSeenState(failingStorage)
    expect(
      shouldShowInstallBanner({ standalone: false, pathname: '/dashboard', seen: state }),
    ).toBe(true)
    expect(writeInstallBannerSeen(failingStorage)).toBe(false)
  })

  it('survives a null storage object', () => {
    expect(readInstallBannerSeenState(null)).toBe('unavailable')
    expect(readInstallBannerSeenState(undefined)).toBe('unavailable')
    expect(writeInstallBannerSeen(null)).toBe(false)
  })
})

describe('dismissal', () => {
  it('writes the seen flag, so a reload stays clean', () => {
    const storage = memoryStorage()
    expect(readInstallBannerSeenState(storage)).toBe('unseen')

    writeInstallBannerSeen(storage)

    expect(storage.read()).toEqual({ [INSTALL_BANNER_STORAGE_KEY]: '1' })
    expect(readInstallBannerSeenState(storage)).toBe('seen')
    expect(
      shouldShowInstallBanner({
        standalone: false,
        pathname: '/dashboard',
        seen: readInstallBannerSeenState(storage),
      }),
    ).toBe(false)
  })
})

describe('installBannerTitle', () => {
  it('is org-neutral by default', () => {
    expect(installBannerTitle()).toBe('Install the portal app')
    expect(installBannerTitle(null)).toBe('Install the portal app')
    expect(installBannerTitle('   ')).toBe('Install the portal app')
  })

  it('names the org when one is supplied', () => {
    expect(installBannerTitle('CQST')).toBe('Install the CQST app')
    expect(installBannerTitle('  IIT Mandi  ')).toBe('Install the IIT Mandi app')
  })
})

describe('component contract', () => {
  const source = readFileSync(
    new URL('../../src/components/pwa/install-banner.tsx', import.meta.url),
    'utf8',
  )

  it('records the flag on the first visible render, not only on dismiss', () => {
    expect(source).toMatch(/useEffect\(\(\) => \{[\s\S]*?if \(!visible\) return[\s\S]*?writeInstallBannerSeen\(browserStorage\(\)\)/)
  })

  it('keeps the dismissal button and its accessible label', () => {
    expect(source).toContain('onClick={dismissForGood}')
    expect(source).toContain('aria-label="Dismiss the install hint"')
  })

  it('links to /install and keeps hydration-safe server snapshot', () => {
    expect(source).toContain('href="/install"')
    expect(source).toMatch(/function getServerSnapshot\(\): boolean \{\s*return false/)
    expect(source).toContain('useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot)')
  })

  it('drops the hardcoded org name from the copy', () => {
    expect(source).not.toContain('Install the CQST Portal')
    expect(source).toContain('installBannerTitle(orgName)')
  })
})
