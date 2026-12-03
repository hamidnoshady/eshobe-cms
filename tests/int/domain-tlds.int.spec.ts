import { describe, expect, it } from 'vitest'

import { DOMAIN_TLD_SEED } from '../../scripts/domain-tlds'

describe('domain TLD seed', () => {
  it('covers the Iranian family and the common gTLDs', () => {
    const tlds = new Set(DOMAIN_TLD_SEED.map((row) => row.tld))
    for (const tld of ['ir', 'co.ir', 'com', 'net', 'org', 'store', 'shop', 'online']) {
      expect(tlds.has(tld)).toBe(true)
    }
  })

  it('has a positive integer cost for every row and unique suffixes', () => {
    const tlds = DOMAIN_TLD_SEED.map((row) => row.tld)
    expect(new Set(tlds).size).toBe(tlds.length)
    for (const row of DOMAIN_TLD_SEED) {
      expect(Number.isSafeInteger(row.registrationCost)).toBe(true)
      expect(Number.isSafeInteger(row.renewalCost)).toBe(true)
      expect(Number.isSafeInteger(row.transferCost)).toBe(true)
      expect(row.registrationCost).toBeGreaterThan(0)
      expect(row.renewalCost).toBeGreaterThan(0)
      expect(row.transferCost).toBeGreaterThan(0)
    }
  })
})
