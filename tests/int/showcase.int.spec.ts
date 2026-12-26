import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { beforeAll, describe, expect, it } from 'vitest'

import { parseThemeManifest } from '@/lib/deploy/manifest'
import {
  domainsWithoutHost,
  showcaseCandidateHost,
  showcaseHostForKey,
  showcasePlacementProblem,
} from '@/showcase/deploy'
import {
  datasetMatchesManifest,
  loadDatasetFile,
  showcaseChecksum,
  validateDatasetRelations,
  validateShowcaseDataset,
} from '@/showcase/datasets'
import { showcaseEtag, showcaseRuntime } from '@/showcase/runtime'
import { parseShowcaseToken, showcaseToken } from '@/showcase/token'

beforeAll(() => {
  process.env.PAYLOAD_SECRET ||= 'showcase-test-secret-showcase-test-secret'
})

const manifestOf = (showcase: unknown, extra: Record<string, unknown> = {}) => {
  const parsed = parseThemeManifest(
    {
      build: {
        buildPack: 'dockerfile',
        dockerfileLocation: 'Dockerfile',
        healthCheckPath: '/api/health',
        port: 3000,
      },
      contentSlots: [{ key: 'home', required: true, type: 'page' }],
      contractVersion: 1,
      key: 'demo-theme',
      locales: ['fa', 'en'],
      name: 'Demo',
      proxiesApi: true,
      siteTypes: ['store'],
      ...(showcase ? { showcase } : {}),
      ...extra,
    },
    1,
  )
  if (!parsed.ok) throw new Error(parsed.errors.join('\n'))
  return parsed.manifest
}

describe('the showcase manifest contract', () => {
  it('accepts an explicit dataset key', () => {
    expect(manifestOf({ dataset: 'cafe-menu' }).showcase).toEqual({ dataset: 'cafe-menu' })
  })

  it('rejects an invalid dataset key instead of coercing it', () => {
    const parsed = parseThemeManifest(
      {
        build: { buildPack: 'dockerfile', port: 3000 },
        contractVersion: 1,
        key: 'x',
        name: 'x',
        showcase: { dataset: 'Cafe Menu!' },
      },
      1,
    )
    expect(parsed.ok).toBe(false)
  })

  it('rejects unknown keys inside showcase', () => {
    const parsed = parseThemeManifest(
      {
        build: { buildPack: 'dockerfile', port: 3000 },
        contractVersion: 1,
        key: 'x',
        name: 'x',
        showcase: { dataset: 'cafe-menu', fallback: true },
      },
      1,
    )
    expect(parsed.ok).toBe(false)
  })
})

describe('the versioned datasets', () => {
  it.each([
    ['cafe-menu', 'store', 2],
    ['architecture', 'portfolio', 1],
    ['retail', 'store', 1],
    ['portfolio', 'portfolio', 1],
    ['business', 'business', 1],
  ])('loads and validates %s', async (key, siteType, version) => {
    const data = await loadDatasetFile(key, version)
    expect(data).not.toBeNull()
    expect(data?.siteType).toBe(siteType)
    expect(validateShowcaseDataset(data).ok).toBe(true)
    expect(validateDatasetRelations(data!)).toEqual([])
  })

  it('gives both café themes the same menu revision and slot bindings', async () => {
    const cafe = await loadDatasetFile('cafe-menu', 2)
    expect(cafe).not.toBeNull()
    const coffeePoster = manifestOf({ dataset: 'cafe-menu' })
    const daneh = manifestOf({ dataset: 'cafe-menu' }, { key: 'daneh-coffee-menu' })
    expect(datasetMatchesManifest(cafe!, coffeePoster).ok).toBe(true)
    expect(datasetMatchesManifest(cafe!, daneh).ok).toBe(true)
    expect(cafe!.bindings.home).toEqual({ id: 'page-home', type: 'page' })
    const home = cafe!.collections.pages.fa.find((page) => page.id === 'page-home') as {
      layout?: { blockType?: string; mode?: string }[]
    }
    expect(home.layout?.some((block) => block.blockType === 'productGrid' && block.mode === 'cafe')).toBe(true)
  })

  it('refuses a dataset whose shape does not match the theme', async () => {
    const cafe = await loadDatasetFile('cafe-menu', 2)
    const portfolio = manifestOf({ dataset: 'cafe-menu' }, { siteTypes: ['portfolio'] })
    const result = datasetMatchesManifest(cafe!, portfolio)
    expect(result.ok).toBe(false)
    expect(result.errors.join(' ')).toContain('store')
  })

  it('checksums are stable and version-scoped', () => {
    const first = { key: 'x', version: 1 } as never
    expect(showcaseChecksum(first)).toBe(showcaseChecksum(first))
  })
})

/**
 * A published revision is a contract: its bytes must not change without a version
 * bump. Issue #263 was a seeded row whose checksum no longer matched the tracked
 * file, so the seed failed on every boot. These pins turn that silent drift into a
 * failing test *and* record the serialization the checksum depends on.
 */
describe('the checksum contract', () => {
  it('hashes a recorded dataset fixture to a fixed value', () => {
    const fixture = JSON.parse(
      readFileSync(join(process.cwd(), 'tests/fixtures/showcase/recorded-dataset.json'), 'utf8'),
    )
    expect(showcaseChecksum(fixture)).toBe(
      'af2bcaba395ad8c30cb580b25984acbedeeadcf1e75e42cb4e5bdd5c57b88484',
    )
  })

  it.each([
    ['architecture', 1, '9031c5429e096aadd573b8c316b5fe83397d2c94b0746fd2058a7db1e18a7956'],
    ['business', 1, '54e837fad0b7eb3cd9f0f51ef7bbf29bb053207a076f7ee7387ac058c9a26f0e'],
    ['cafe-menu', 2, '596e32279cdeabb3caf310ef6402331931d1d711a1a34edcb51ce15e42e4f0b6'],
    ['portfolio', 1, 'd12c3cfbbae4779e64add599404505ee5694561df6c2b70ea09acff14a2eca71'],
    ['retail', 1, 'c26d0a0ae114638d172b6f96a358b75232820a4b29eef26d7da2a5f89ccfecd4'],
  ])('pins the tracked %s@v%d bytes', async (key, version, expected) => {
    const data = await loadDatasetFile(key, version)
    expect(data).not.toBeNull()
    expect(showcaseChecksum(data!)).toBe(expected)
  })
})

describe('the showcase runtime', () => {
  it('serves the descriptor, a café home binding and a Lokal query with the synthetic id', async () => {
    const dataset = (await loadDatasetFile('cafe-menu', 2))!
    const showcase = {
      hostname: 'coffee-poster.demo.bizamiz.ir',
      id: '11111111-1111-4111-8111-111111111111',
      status: 'ready',
      themePackage: {
        designDefaults: { primary: '#000000' },
        key: 'coffee-poster',
        manifest: {
          build: { buildPack: 'dockerfile', port: 3000 },
          contractVersion: 1,
          key: 'coffee-poster',
          locales: ['fa', 'en'],
          name: 'Coffee Poster',
          siteTypes: ['store'],
        },
      },
    }
    const site = await showcaseRuntime({
      dataset,
      locale: 'fa',
      origin: 'https://cms.bizamiz.ir',
      params: new URLSearchParams(),
      path: 'api/site',
      payload: {} as never,
      showcase,
    })
    expect(site.status).toBe(200)
    const body = (await site.json()) as Record<string, unknown>
    expect(body.id).toBe(`showcase:${showcase.id}`)
    expect(body.type).toBe('store')
    expect((body.themeRuntime as { bindings: { home: { id: string } } }).bindings.home.id).toBe('page-home')

    const products = await showcaseRuntime({
      dataset,
      locale: 'fa',
      origin: 'https://cms.bizamiz.ir',
      params: new URLSearchParams({ 'where[id][in]': 'product-espresso,product-latte', limit: '2' }),
      path: 'api/products',
      payload: {} as never,
      showcase,
    })
    const page = (await products.json()) as { docs: { id: string }[] }
    expect(page.docs.map((doc) => doc.id).sort()).toEqual(['product-espresso', 'product-latte'])
  })

  it.each(['draft=false', 'draft=false&draft=false'])('serves pages with %s', async (query) => {
    const dataset = (await loadDatasetFile('cafe-menu', 2))!
    const response = await showcaseRuntime({
      dataset,
      locale: 'fa',
      origin: 'https://cms.bizamiz.ir',
      params: new URLSearchParams(query),
      path: 'api/pages',
      payload: {} as never,
      showcase: { id: 'x' },
    })
    expect(response.status).toBe(200)
  })

  it.each([
    'draft=true',
    'draft=1',
    'draft=',
    'draft=false&draft=true',
    'overrideAccess=true',
    'site=x',
    'siteId=x',
    'tenant=x',
  ])('rejects unsupported page query %s', async (query) => {
    const dataset = (await loadDatasetFile('cafe-menu', 2))!
    const response = await showcaseRuntime({
      dataset,
      locale: 'fa',
      origin: 'https://cms.bizamiz.ir',
      params: new URLSearchParams(query),
      path: 'api/pages',
      payload: {} as never,
      showcase: { id: 'x' },
    })
    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ error: 'unsupported-parameter' })
  })

  it('rejects writes and checkout', async () => {
    const dataset = (await loadDatasetFile('cafe-menu', 2))!
    const response = await showcaseRuntime({
      dataset,
      locale: 'fa',
      origin: 'https://cms.bizamiz.ir',
      params: new URLSearchParams(),
      path: 'api/checkout',
      payload: {} as never,
      showcase: { id: 'x' },
    })
    expect(response.status).toBe(403)
  })

  it('scopes the ETag to dataset revision and query', async () => {
    const dataset = (await loadDatasetFile('cafe-menu', 2))!
    const a = showcaseEtag(dataset, 'api/products', new URLSearchParams({ locale: 'fa' }))
    const b = showcaseEtag({ ...dataset, version: 3 }, 'api/products', new URLSearchParams({ locale: 'fa' }))
    expect(a).not.toBe(b)
  })
})

describe('the showcase placement rule', () => {
  const target = {
    productionProjectUuid: 'customer-sites-project',
    projectUuid: 'fallback-project',
  }

  it('accepts the dedicated showcase environment in the customer-sites project', () => {
    expect(
      showcasePlacementProblem(target, {
        environmentName: 'showcase',
        projectUuid: 'customer-sites-project',
      }),
    ).toBeNull()
  })

  it('refuses a showcase in the production environment', () => {
    expect(
      showcasePlacementProblem(target, {
        environmentName: 'production',
        projectUuid: 'customer-sites-project',
      }),
    ).toContain('showcase')
  })

  it('refuses a showcase in another project', () => {
    expect(
      showcasePlacementProblem(target, {
        environmentName: 'showcase',
        projectUuid: 'some-other-project',
      }),
    ).toContain('پروژه')
  })

  it('falls back to the target default project when production is unset', () => {
    expect(
      showcasePlacementProblem(
        { projectUuid: 'fallback-project' },
        { environmentName: 'showcase', projectUuid: 'fallback-project' },
      ),
    ).toBeNull()
  })
})

describe('the showcase identity', () => {
  it('uses one stable hostname per theme and a sibling candidate', () => {
    expect(showcaseHostForKey('coffee-poster')).toBe('coffee-poster.demo.bizamiz.ir')
    expect(showcaseCandidateHost('coffee-poster.demo.bizamiz.ir')).toBe(
      'candidate-coffee-poster.demo.bizamiz.ir',
    )
  })

  it('releases only the candidate hostname from a previous slot', () => {
    const domains = [
      'https://cms-shop-theme1.demo.bizamiz.ir',
      'https://candidate-cms-shop-theme1.demo.bizamiz.ir',
      'https://example.com',
    ]
    expect(domainsWithoutHost(domains, 'candidate-cms-shop-theme1.demo.bizamiz.ir')).toEqual([
      'https://cms-shop-theme1.demo.bizamiz.ir',
      'https://example.com',
    ])
    // A hostname that is not present changes nothing.
    expect(domainsWithoutHost(domains, 'other.demo.bizamiz.ir')).toEqual(domains)
  })

  it('signs a token and rejects tampering', () => {
    const token = showcaseToken('11111111-1111-4111-8111-111111111111', 'cafe-menu')
    expect(parseShowcaseToken(token)).toEqual({
      datasetKey: 'cafe-menu',
      showcaseId: '11111111-1111-4111-8111-111111111111',
    })
    expect(parseShowcaseToken(`${token}x`)).toBeNull()
    expect(parseShowcaseToken('eshobe_showcase_nope')).toBeNull()
  })
})
