// @vitest-environment node
//
// Same reason as `deploy-lifecycle.int.spec.ts`: `createLocalReq({ user })` builds a
// real session, and jsdom's split realms break jose.
import type { Payload, PayloadRequest } from 'payload'

import { createLocalReq, getPayload } from 'payload'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import type { User } from '@/payload-types'
import config from '@/payload.config'
import { cmsTypedUser } from './cmsUser'
import { advanceDeployment, createDeployment, directBindingAliases } from '@/deploy/service'
import { getSiteByHost, getSiteHostResolution } from '@/lib/site-query'

/**
 * Direct-mode deployments and verified alias hostnames.
 *
 * Uses synthetic fixture businesses in the isolated local database: the Coolify
 * network is faked, every write path (create/repoint, domain move, rollback) is real.
 * What this pins:
 *
 *  - a direct application binds the verified primary aliases and nothing else —
 *    unverified, stale, suspended, ambiguous and other tenants' aliases fail closed;
 *  - the promotion/repoint path (redeploying an existing application) keeps aliases
 *    on the application's Coolify domain list;
 *  - switching themes moves aliases with the primary, and a failed cut-over returns
 *    them to the serving application;
 *  - a descendant application belonging to another site holding an alias refuses the
 *    whole cut-over before anything is changed;
 *  - host resolution returns the exact owning site for a verified alias and nothing
 *    for an unverified one.
 */

let payload: Payload

const COOLIFY = 'https://coolify.aliases.invalid'
const WILDCARD = 'sites.aliases.invalid'
const SHA = 'a'.repeat(40)

type Call = { body?: Record<string, unknown>; method: string; url: string }

const net = {
  apps: [] as { fqdn: string; name: string; uuid: string }[],
  buildStatus: 'finished',
  calls: [] as Call[],
  counter: 0,
  healthStatus: 200,
}

const respond = (data: unknown, status = 200): Response =>
  new Response(JSON.stringify(data), { headers: { 'content-type': 'application/json' }, status })

const hostOf = (entry: string): string =>
  entry
    .trim()
    .replace(/^[a-z][a-z0-9+.-]*:\/\//i, '')
    .replace(/[/:].*$/, '')
    .toLowerCase()

const fakeFetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
  const method = String(init?.method ?? 'GET').toUpperCase()
  const body =
    typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : undefined
  net.calls.push({ body, method, url })

  if (url.startsWith(`${COOLIFY}/api/v1`)) {
    const path = url.slice(`${COOLIFY}/api/v1`.length)
    if (method === 'GET' && path === '/applications') return respond(net.apps)
    const appPath = /^\/applications\/([^/]+)$/.exec(path)
    const app = appPath ? net.apps.find((entry) => entry.uuid === appPath[1]) : undefined
    if (method === 'GET' && appPath)
      return app ? respond(app) : respond({ message: 'Not found' }, 404)
    if (method === 'POST' && path === '/deploy') {
      return respond({ deployments: [{ deployment_uuid: `build-${++net.counter}` }] })
    }
    if (method === 'POST' && path.endsWith('/restart')) {
      return respond({ deployment_uuid: `restart-${net.calls.length}` })
    }
    if (method === 'POST' && path.endsWith('/stop')) return respond({})
    if (method === 'POST' && path.startsWith('/applications/')) {
      const uuid = `app-${++net.counter}`
      net.apps.push({ fqdn: String(body?.domains ?? ''), name: String(body?.name ?? ''), uuid })
      return respond({ uuid })
    }
    if (method === 'PATCH' && /^\/applications\/[^/]+\/envs\/bulk$/.test(path)) return respond({})
    if (method === 'PATCH' && appPath) {
      if (app && typeof body?.domains === 'string') app.fqdn = body.domains
      return respond({})
    }
    if (method === 'GET' && path.startsWith('/deployments/')) {
      return respond({ status: net.buildStatus })
    }
    if (method === 'DELETE') return respond({})
    return respond({ message: 'not stubbed' }, 404)
  }

  if (url.startsWith('https://api.github.com/repos/')) {
    return respond({ sha: SHA })
  }

  if (url.includes(`.${WILDCARD}`)) {
    return new Response('ok', { status: net.healthStatus })
  }

  return new Response('not stubbed', { status: 404 })
}

const callsTo = (method: string, pattern: RegExp): Call[] =>
  net.calls.filter((call) => call.method === method && pattern.test(call.url))

const domainsOf = (uuid: string): string[] => {
  const app = net.apps.find((entry) => entry.uuid === uuid)
  return String(app?.fqdn ?? '')
    .split(',')
    .map(hostOf)
    .filter(Boolean)
}

const userByEmail = async (email: string): Promise<User> => {
  const { docs } = await payload.find({
    collection: 'users',
    depth: 0,
    limit: 1,
    where: { email: { equals: email } },
  })
  if (!docs[0]) throw new Error(`User ${email} missing — run \`pnpm seed\``)
  return docs[0]
}

const reqAsAdmin = async (): Promise<PayloadRequest> => {
  const admin = await userByEmail('admin@bizamiz.test')
  expect(admin.role).toBe('platformAdmin')
  return createLocalReq({ user: cmsTypedUser(admin) }, payload)
}

const rawManifest = (key: string) => ({
  build: { buildCommand: 'pnpm build', healthCheckPath: '/health', pack: 'nixpacks', port: 3000 },
  contractVersion: 1,
  key,
  name: `Alias Theme ${key}`,
  proxiesApi: true,
  siteTypes: ['business', 'portfolio', 'store'],
})

const ALPHA = {
  aliases: ['shop.alpha.alias-fixture.test', 'www.alpha.alias-fixture.test'],
  domain: 'alpha.alias-fixture.test',
  pending: 'pending.alpha.alias-fixture.test',
  slug: 'direct-alias-alpha',
}
const BETA = {
  alias: 'www.beta.alias-fixture.test',
  domain: 'beta.alias-fixture.test',
  slug: 'direct-alias-beta',
}

let alphaId = ''
let betaId = ''
let targetId = ''
let packageAId = ''
let packageBId = ''

const row = async (id: string): Promise<Record<string, unknown>> =>
  (await payload.findByID({
    collection: 'site-deployments',
    depth: 0,
    id,
    overrideAccess: true,
  })) as unknown as Record<string, unknown>

const site = async (id: string): Promise<Record<string, unknown>> =>
  (await payload.findByID({
    collection: 'sites',
    depth: 0,
    id,
    overrideAccess: true,
  })) as unknown as Record<string, unknown>

const settle = async (req: PayloadRequest, deploymentId: string): Promise<string> => {
  for (let lap = 0; lap < 10; lap += 1) {
    const status = String((await row(deploymentId)).status)
    if (status === 'live' || status === 'failed' || status === 'stopped') return status
    await advanceDeployment(req, deploymentId)
  }
  return String((await row(deploymentId)).status)
}

const deployToLive = async (siteId: string, packageId: string): Promise<string> => {
  const req = await reqAsAdmin()
  const created = await createDeployment({
    domainMode: 'direct',
    packageRef: packageId,
    req,
    site: await site(siteId),
  })
  if (!created.ok) throw new Error(created.message)
  const status = await settle(req, created.deploymentId)
  if (status !== 'live') {
    throw new Error(
      `deployment ended ${status}: ${String((await row(created.deploymentId)).lastError)}`,
    )
  }
  return created.deploymentId
}

const createPackage = async (key: string): Promise<string> => {
  const created = await payload.create({
    collection: 'theme-packages',
    data: {
      buildPack: 'nixpacks',
      contractVersion: 1,
      defaultRef: 'main',
      defaultTarget: targetId,
      envSchema: [],
      healthCheckPath: '/health',
      key,
      manifest: rawManifest(key),
      manifestSyncedAt: new Date().toISOString(),
      name: `پوستهٔ ${key}`,
      port: 3000,
      provider: 'github',
      proxiesApi: true,
      repository: `hamidnoshady/${key}`,
      siteTypes: ['business', 'portfolio', 'store'],
      status: 'published',
      syncedCommitSha: SHA,
      visibility: 'public',
    },
    overrideAccess: true,
  })
  return String(created.id)
}

const createSite = async (input: {
  aliases?: { hostname: string; verified: boolean }[]
  domain: string
  name: string
  slug: string
}): Promise<string> => {
  const created = await payload.create({
    collection: 'sites',
    data: {
      availableLocales: ['fa'],
      defaultLocale: 'fa',
      domain: input.domain,
      domainVerified: true,
      domains: input.aliases ?? [],
      name: input.name,
      slug: input.slug,
      status: 'active',
      type: 'business',
    },
    overrideAccess: true,
  })
  return String(created.id)
}

beforeAll(async () => {
  payload = await getPayload({ config })
  vi.stubGlobal('fetch', fakeFetch)

  const fixtureSlugs = [ALPHA.slug, BETA.slug]
  const staleSites = await payload.find({
    collection: 'sites',
    depth: 0,
    limit: 10,
    overrideAccess: true,
    pagination: false,
    where: { slug: { in: fixtureSlugs } },
  })
  const staleSiteIds = staleSites.docs.map((doc) => String(doc.id))
  if (staleSiteIds.length) {
    await payload.delete({
      collection: 'site-deployments',
      overrideAccess: true,
      where: { site: { in: staleSiteIds } },
    })
    await payload.delete({
      collection: 'theme-bindings',
      overrideAccess: true,
      where: { site: { in: staleSiteIds } },
    })
    await payload.delete({
      collection: 'site-theme-settings',
      overrideAccess: true,
      where: { site: { in: staleSiteIds } },
    })
    await payload.delete({
      collection: 'api-keys',
      overrideAccess: true,
      where: { site: { in: staleSiteIds } },
    })
    await payload.delete({
      collection: 'sites',
      overrideAccess: true,
      where: { id: { in: staleSiteIds } },
    })
  }

  const stalePackages = await payload.find({
    collection: 'theme-packages',
    depth: 0,
    limit: 10,
    overrideAccess: true,
    pagination: false,
    where: { key: { in: ['direct-alias-a', 'direct-alias-b'] } },
  })
  const stalePackageIds = stalePackages.docs.map((doc) => String(doc.id))
  if (stalePackageIds.length) {
    await payload.delete({
      collection: 'theme-artifacts',
      overrideAccess: true,
      where: { themePackage: { in: stalePackageIds } },
    })
  }
  await payload.delete({
    collection: 'theme-packages',
    overrideAccess: true,
    where: { key: { in: ['direct-alias-a', 'direct-alias-b'] } },
  })
  await payload.delete({
    collection: 'deploy-targets',
    overrideAccess: true,
    where: { key: { equals: 'direct-alias-target' } },
  })

  const target = await payload.create({
    collection: 'deploy-targets',
    data: {
      active: true,
      apiToken: 'coolify_alias_token',
      baseUrl: COOLIFY,
      environmentName: 'production',
      gitSource: 'public',
      key: 'direct-alias-target',
      name: 'سرور تست نام‌های مستعار',
      projectUuid: 'project-uuid',
      provider: 'coolify',
      serverUuid: 'server-uuid',
      wildcardDomain: `*.${WILDCARD}`,
    },
    overrideAccess: true,
  })
  targetId = String(target.id)

  packageAId = await createPackage('direct-alias-a')
  packageBId = await createPackage('direct-alias-b')

  alphaId = await createSite({
    aliases: [
      { hostname: ALPHA.aliases[0]!, verified: true },
      { hostname: ALPHA.aliases[1]!, verified: true },
      { hostname: ALPHA.pending, verified: false },
    ],
    domain: ALPHA.domain,
    name: 'سایت الف',
    slug: ALPHA.slug,
  })
  betaId = await createSite({
    aliases: [{ hostname: BETA.alias, verified: true }],
    domain: BETA.domain,
    name: 'سایت ب',
    slug: BETA.slug,
  })
})

beforeEach(async () => {
  net.apps = []
  net.buildStatus = 'finished'
  net.calls = []
  net.counter = 0
  net.healthStatus = 200

  const siteIds = [alphaId, betaId].filter(Boolean)
  if (siteIds.length) {
    await payload.delete({
      collection: 'site-deployments',
      overrideAccess: true,
      where: { site: { in: siteIds } },
    })
    await payload.delete({
      collection: 'theme-bindings',
      overrideAccess: true,
      where: { site: { in: siteIds } },
    })
    for (const id of siteIds) {
      await payload.update({
        collection: 'sites',
        data: { activeDeployment: null, renderedBy: 'platform' },
        id,
        overrideAccess: true,
      })
    }
  }
})

afterAll(async () => {
  vi.unstubAllGlobals()
  const siteIds = [alphaId, betaId].filter(Boolean)
  if (siteIds.length) {
    // A live deployment records one billing usage event for its site. Delete those rows
    // before the fixtures go away, otherwise the site relation is nulled and the pending
    // row is later leased by billing.int.spec.ts, which requires every outbox row to have a site.
    await payload.delete({
      collection: 'billing-usage-outbox',
      overrideAccess: true,
      where: { site: { in: siteIds } },
    })
    await payload.delete({
      collection: 'site-deployments',
      overrideAccess: true,
      where: { site: { in: siteIds } },
    })
    await payload.delete({
      collection: 'theme-bindings',
      overrideAccess: true,
      where: { site: { in: siteIds } },
    })
    await payload.delete({
      collection: 'site-theme-settings',
      overrideAccess: true,
      where: { site: { in: siteIds } },
    })
    await payload.delete({
      collection: 'api-keys',
      overrideAccess: true,
      where: { site: { in: siteIds } },
    })
    await payload.delete({
      collection: 'sites',
      overrideAccess: true,
      where: { id: { in: siteIds } },
    })
  }
  const packageIds = [packageAId, packageBId].filter(Boolean)
  if (packageIds.length) {
    await payload.delete({
      collection: 'theme-artifacts',
      overrideAccess: true,
      where: { themePackage: { in: packageIds } },
    })
    await payload.delete({
      collection: 'theme-packages',
      overrideAccess: true,
      where: { id: { in: packageIds } },
    })
  }
  if (targetId) {
    await payload.delete({
      collection: 'deploy-targets',
      overrideAccess: true,
      where: { id: { equals: targetId } },
    })
  }
})

describe('direct-mode verified aliases', () => {
  it('binds the verified aliases beside the primary and drops unverified and other tenants’ hosts', async () => {
    const liveId = await deployToLive(alphaId, packageAId)
    const live = await row(liveId)
    const appUuid = String(live.appUuid)

    expect(domainsOf(appUuid)).toEqual(
      expect.arrayContaining([ALPHA.domain, ...ALPHA.aliases, String(live.previewDomain)]),
    )
    expect(domainsOf(appUuid)).not.toContain(ALPHA.pending)
    expect(domainsOf(appUuid)).not.toContain(BETA.alias)
    expect(domainsOf(appUuid)).not.toContain(BETA.domain)

    expect((await site(alphaId)).renderedBy).toBe('deployment')
  })

  it('keeps aliases when the promotion path re-points an existing application', async () => {
    const firstId = await deployToLive(alphaId, packageAId)
    const appUuid = String((await row(firstId)).appUuid)
    expect(domainsOf(appUuid)).toEqual(expect.arrayContaining(ALPHA.aliases))

    net.calls = []
    const secondId = await deployToLive(alphaId, packageAId)
    expect(secondId).not.toBe(firstId)
    const repoints = callsTo('PATCH', new RegExp(`/applications/${appUuid}$`)).filter(
      (call) => typeof call.body?.domains === 'string',
    )
    expect(repoints.length).toBeGreaterThan(0)
    expect(String(repoints.at(-1)?.body?.domains)).toContain(`https://${ALPHA.aliases[0]}`)
    expect(String(repoints.at(-1)?.body?.domains)).toContain(`https://${ALPHA.aliases[1]}`)
    expect(domainsOf(appUuid)).not.toContain(ALPHA.pending)
  })

  it('moves aliases with the primary on a theme switch and returns them when the new theme fails', async () => {
    const firstId = await deployToLive(alphaId, packageAId)
    const firstApp = String((await row(firstId)).appUuid)

    const secondId = await deployToLive(alphaId, packageBId)
    const second = await row(secondId)
    const secondApp = String(second.appUuid)

    expect(domainsOf(secondApp)).toEqual(expect.arrayContaining([ALPHA.domain, ...ALPHA.aliases]))
    expect(domainsOf(firstApp)).not.toContain(ALPHA.domain)
    expect(domainsOf(firstApp)).not.toContain(ALPHA.aliases[0])
    expect(domainsOf(firstApp)).not.toContain(ALPHA.aliases[1])

    // A theme switch that fails after the cut-over hands every moved host back.
    const req = await reqAsAdmin()
    const third = await createDeployment({
      domainMode: 'direct',
      packageRef: packageAId,
      req,
      site: await site(alphaId),
    })
    if (!third.ok) throw new Error(third.message)
    await advanceDeployment(req, third.deploymentId) // queued -> building
    await advanceDeployment(req, third.deploymentId) // healthy -> domain moved -> building
    const moving = await row(third.deploymentId)
    expect(domainsOf(String(moving.appUuid))).toEqual(
      expect.arrayContaining([ALPHA.domain, ...ALPHA.aliases]),
    )

    net.buildStatus = 'failed'
    expect(await settle(req, third.deploymentId)).toBe('failed')

    expect(domainsOf(secondApp)).toEqual(expect.arrayContaining([ALPHA.domain, ...ALPHA.aliases]))
    expect(domainsOf(String(moving.appUuid))).not.toContain(ALPHA.domain)
    expect(domainsOf(String(moving.appUuid))).not.toContain(ALPHA.aliases[0])
    expect(domainsOf(String(moving.appUuid))).not.toContain(ALPHA.aliases[1])
    expect((await site(alphaId)).activeDeployment).toBe(secondId)
  })

  it('refuses the whole cut-over when another application holds a verified alias', async () => {
    net.apps.push({
      fqdn: `https://${ALPHA.aliases[0]}`,
      name: 'foreign-alias-holder',
      uuid: 'foreign-alias',
    })

    const req = await reqAsAdmin()
    const created = await createDeployment({
      domainMode: 'direct',
      packageRef: packageAId,
      req,
      site: await site(alphaId),
    })
    if (!created.ok) throw new Error(created.message)
    expect(await settle(req, created.deploymentId)).toBe('failed')

    const failed = await row(created.deploymentId)
    expect(String(failed.lastError)).toContain('foreign-alias-holder')
    expect(domainsOf('foreign-alias')).toEqual([ALPHA.aliases[0]])
    // The primary was never moved to the new application.
    expect(domainsOf(String(failed.appUuid))).not.toContain(ALPHA.domain)
  })

  it('drops stale, suspended, unverified, ambiguous and cross-tenant aliases', async () => {
    const req = await reqAsAdmin()
    const alpha = await site(alphaId)
    const live = await row(await deployToLive(alphaId, packageAId))

    // baseline: both verified aliases, unverified pending excluded.
    expect(await directBindingAliases(req, alpha, live)).toEqual([...ALPHA.aliases].sort())

    // stale: the deployment was built for a different primary.
    expect(
      await directBindingAliases(req, alpha, { ...live, domain: 'old.alias-fixture.test' }),
    ).toEqual([])

    // suspended: the site cannot serve anything.
    expect(await directBindingAliases(req, { ...alpha, status: 'suspended' }, live)).toEqual([])

    // unverified primary: aliases do not stand alone.
    expect(await directBindingAliases(req, { ...alpha, domainVerified: false }, live)).toEqual([])

    // cross-tenant / ambiguous: a hostname persisted on another site is dropped
    // even when this row claims it verified.
    const persistedAliases = (Array.isArray(alpha.domains) ? alpha.domains : []) as {
      hostname?: string
      verified?: boolean
    }[]
    const contested = await directBindingAliases(
      req,
      {
        ...alpha,
        domains: [
          ...persistedAliases,
          { hostname: BETA.alias, verified: true },
          { hostname: BETA.domain, verified: true },
        ],
      },
      live,
    )
    expect(contested).toEqual([...ALPHA.aliases].sort())
    expect(contested).not.toContain(BETA.alias)
    expect(contested).not.toContain(BETA.domain)
  })

  it('resolves a verified alias to its own tenant and refuses an unverified alias', async () => {
    // Uppercase and a trailing dot normalize to the persisted alias.
    const exact = await getSiteHostResolution(`${ALPHA.aliases[1]!.toUpperCase()}.`)
    expect(exact?.canonical).toBe(false)
    expect(String(exact?.site.id)).toBe(alphaId)

    expect(await getSiteByHost(ALPHA.pending)).toBeNull()
    expect(String((await getSiteByHost(BETA.alias))?.id)).toBe(betaId)
    expect(String((await getSiteByHost(ALPHA.domain))?.id)).toBe(alphaId)
  })
})
