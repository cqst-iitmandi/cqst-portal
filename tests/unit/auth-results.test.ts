import { describe, expect, it } from 'vitest'

import { parseAuthenticationResults } from '../../src/server/email/auth-results'

// A realistic Google header, folded across lines by the MTA.
const GOOGLE_HEADER = [
  'mx.google.com;',
  'dkim=pass header.i=@iitmandi.ac.in header.s=google header.b=AbCdEf;',
  'spf=pass (google.com: domain of prof@iitmandi.ac.in designates 203.0.113.10 as permitted sender)',
  'smtp.mailfrom=prof@iitmandi.ac.in;',
  'dmarc=pass (p=REJECT sp=REJECT dis=NONE) header.from=iitmandi.ac.in',
].join('\n')

describe('parseAuthenticationResults', () => {
  it('extracts spf, dkim and dmarc results', () => {
    expect(parseAuthenticationResults(GOOGLE_HEADER)).toEqual({
      dkim: 'pass',
      spf: 'pass',
      dmarc: 'pass',
    })
  })

  it('normalises results to lower case', () => {
    expect(
      parseAuthenticationResults('example.org; SPF=PASS; DKIM=FAIL; DMARC=NONE'),
    ).toEqual({
      spf: 'pass',
      dkim: 'fail',
      dmarc: 'none',
    })
  })

  it('prefers a passing DKIM signature over an earlier failure', () => {
    const header =
      'mx.example.org; dkim=fail header.d=forwarder.example; dkim=pass header.d=iitmandi.ac.in'

    expect(parseAuthenticationResults(header).dkim).toBe('pass')
  })

  it('keeps a failure when no method passes', () => {
    const header =
      'mx.example.org; spf=softfail smtp.mailfrom=someone@elsewhere.test; dmarc=fail'

    expect(parseAuthenticationResults(header)).toEqual({ spf: 'softfail', dmarc: 'fail' })
  })

  it('ignores unrelated and malformed tokens', () => {
    expect(parseAuthenticationResults('')).toEqual({})
    expect(parseAuthenticationResults('x-custom=pass; dkim-pass; spf=')).toEqual({})
    expect(parseAuthenticationResults('no results here')).toEqual({})
  })
})
