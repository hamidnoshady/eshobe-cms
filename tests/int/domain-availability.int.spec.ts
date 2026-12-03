import { describe, expect, it } from 'vitest'

import { classifyIrWhois, classifyRdap } from '@/domain-reseller/availability'

describe('classifyIrWhois', () => {
  it('reads IRNIC’s explicit no-entry answer as available', () => {
    expect(
      classifyIrWhois(
        '%ERROR:101: no entries found\n% No entries found in the selected source(s).',
      ),
    ).toBe('available')
  })

  it('reads a registered .ir record from its domain/nserver lines', () => {
    expect(classifyIrWhois('domain:\t\tgoogle.ir\nnserver:\tns1.googledomains.com')).toBe(
      'registered',
    )
  })

  it('never turns an unrecognised or filtered answer into available', () => {
    expect(classifyIrWhois('')).toBe('unknown')
    expect(classifyIrWhois('rate limit exceeded')).toBe('unknown')
    expect(classifyIrWhois('% Information related to someone.ir')).toBe('unknown')
  })
})

describe('classifyRdap', () => {
  it('reads a 404 as available', () => {
    expect(classifyRdap(404, null)).toBe('available')
  })

  it('reads a domain object as registered', () => {
    expect(classifyRdap(200, { objectClassName: 'domain', ldhName: 'example.com' })).toBe(
      'registered',
    )
    expect(classifyRdap(200, { ldhName: 'example.com' })).toBe('registered')
  })

  it('never turns a provider error or an empty body into available', () => {
    expect(classifyRdap(429, null)).toBe('unknown')
    expect(classifyRdap(500, null)).toBe('unknown')
    expect(classifyRdap(200, null)).toBe('unknown')
    expect(classifyRdap(200, {})).toBe('unknown')
  })
})
