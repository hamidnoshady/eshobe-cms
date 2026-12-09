// @vitest-environment node
//
// Same reason as `deployments.int.spec.ts`: `createLocalReq({ user })` builds a real
// session, and jsdom's split realms break jose (see `provisioning.int.spec.ts`).
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { Payload, PayloadRequest } from 'payload'

import { createLocalReq, getPayload } from 'payload'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import type { User } from '@/payload-types'
import config from '@/payload.config'
import { cmsTypedUser } from './cmsUser'
import { issueApiKeyEndpoint } from '@/endpoints/apiKeys'
import { themeArtifactRegistrationEndpoint } from '@/endpoints/themeArtifacts'
import {
  platformDeploymentEndpoints,
  routingTableEndpoint,
  siteDeploymentGetEndpoint,
  siteDeploymentRedeployEndpoint,
  siteDeploymentRollbackEndpoint,
} from '@/endpoints/platformDeployments'
import { flushThemeRoutesRegeneration, themeRoutesRegenerationPending } from '@/deploy/routing'
import {
  advanceDeployment,
  createDeployment,
  setDeploymentStatus,
  stopDeployment,
  verifyDeployment,
} from '@/deploy/service'
import { advanceDeployments } from '@/deploy/task'
import { PLATFORM_ENV_OUTDATED_MESSAGE } from '@/deploy/environment'
import { STALE_DOMAIN_MESSAGE } from '@/lib/deploy/status'
import { getSiteByHost } from '@/lib/site-query'

/**
 * WAVE-11 — the deployment lifecycle end to end, against a real database, with only
 * the network faked: Coolify, GitHub and the health check are one `fetch` stub that
 * records every call. Everything between them — the service, the status machine, the
 * site hook, the routing table, the map file — is the real code.
 *
 * What this pins:
 *
 *  - a deploy goes queued → building → live through the queue's own step, persists
 *    `appUuid` before anything can fail, and an edge row keeps the *customer* domain
 *    (which is what the routing table matches on);
 *  - a failed redeploy leaves the live deployment and the site exactly as they were;
 *  - a redeploy re-points the reused Coolify application at the new commit, and the
 *    superseded row is stopped without stopping the application the new row runs on;
 *  - a preview never supersedes production and never moves `renderedBy`;
 *  - suspension/archival stop every application (never delete), reactivation starts
 *    nothing, and repeating a stop is safe;
 *  - a primary-domain change surfaces `needsRedeploy`, drops the route, refuses to
 *    promote a stale build, and a redeploy clears it;
 *  - the map file is regenerated after routing-affecting transitions only, and a
 *    failed regeneration fails nothing;
 *  - update-available is a commit comparison, and redeploy/rollback build the right one;
 *  - no site key reaches any deployment route.
 *
 * Uses the seeded `shop` site and restores it afterwards. Run `pnpm seed` first.
 */

let payload: Payload

const COOLIFY = 'https://coolify.lifecycle.invalid'
const WILDCARD = 'sites.lifecycle.invalid'
const SHA_MAIN = 'a'.repeat(40)
const SHA_NEXT = 'b'.repeat(40)
const SHA_PIN = 'c'.repeat(40)

type Call = { body?: Record<string, unknown>; method: string; url: string }

const net = {
  /** Coolify's own view of each application, `fqdn` included — the domain cut-over reads it. */
  apps: [] as { fqdn: string; name: string; uuid: string }[],
  buildStatus: 'finished',
  calls: [] as Call[],
  counter: 0,
  deployOmitsUuid: false,
  healthStatus: 200,
  /** Answers this many health probes with the proxy's 404 before the real status. */
  healthNotRouted: 0,
  /** Fails this many health probes at the network level (DNS, refused, timeout). */
  healthUnreachable: 0,
  refs: { main: SHA_MAIN } as Record<string, string>,
  stopFails: false,
}

const respond = (data: unknown, status = 200): Response =>
  new Response(JSON.stringify(data), { headers: { 'content-type': 'application/json' }, status })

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
    if (method === 'GET' && appPath) return app ? respond(app) : respond({ message: 'Not found' }, 404)
    if (method === 'POST' && path === '/deploy') {
      if (!body?.uuid) return respond({ message: 'uuid is required' }, 422)
      return net.deployOmitsUuid
        ? respond({ deployments: [] })
        : respond({ deployments: [{ deployment_uuid: `build-${++net.counter}` }] })
    }
    if (method === 'POST' && path.endsWith('/restart')) {
      return respond({ deployment_uuid: `restart-${net.calls.length}` })
    }
    if (method === 'POST' && path.endsWith('/stop')) {
      return net.stopFails ? respond({ message: 'coolify is down' }, 502) : respond({})
    }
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
    if (method === 'GET' && path.startsWith('/deployments/'))
      return respond({ status: net.buildStatus })
    if (method === 'GET' && path.endsWith('/start')) return respond({})
    if (method === 'DELETE') return respond({})
    return respond({ message: 'not stubbed' }, 404)
  }

  if (url.startsWith('https://api.github.com/repos/')) {
    const ref = decodeURIComponent(url.split('/commits/')[1] ?? '')
    return net.refs[ref] ? respond({ sha: net.refs[ref] }) : respond({ message: 'Not Found' }, 404)
  }

  if (url.includes(`.${WILDCARD}`)) {
    if (net.healthUnreachable > 0) {
      net.healthUnreachable -= 1
      throw new TypeError('fetch failed')
    }
    if (net.healthNotRouted > 0) {
      net.healthNotRouted -= 1
      return new Response('404 page not found', { status: 404 })
    }
    return new Response('ok', { status: net.healthStatus })
  }

  return new Response('not stubbed', { status: 404 })
}

const callsTo = (method: string, pattern: RegExp): Call[] =>
  net.calls.filter((call) => call.method === method && pattern.test(call.url))

let siteId = ''
let original: Record<string, unknown> = {}
let originalTheme: Record<string, unknown> = {}
let targetId = ''
let packageId = ''
let siteKey = ''

const rawManifest = (overrides: Record<string, unknown> = {}) => ({
  build: { buildCommand: 'pnpm build', healthCheckPath: '/health', pack: 'nixpacks', port: 3000 },
  contractVersion: 1,
  key: 'lifecycle-theme',
  name: 'Lifecycle Theme',
  proxiesApi: true,
  siteTypes: ['business', 'portfolio', 'store'],
  ...overrides,
})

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

const reqAsAdmin = async (extra?: Partial<PayloadRequest>): Promise<PayloadRequest> => {
  const admin = await userByEmail('admin@bizamiz.test')
  expect(admin.role).toBe('platformAdmin')
  return createLocalReq(
    { ...(extra ? { req: extra } : {}), user: cmsTypedUser(admin) },
    payload,
  )
}

const reqWithKey = (key: string, extra?: Partial<PayloadRequest>): Promise<PayloadRequest> =>
  createLocalReq(
    {
      req: {
        headers: new Headers({ authorization: `Bearer ${key}` }),
        ...extra,
      } as Partial<PayloadRequest>,
    },
    payload,
  )

const withBody = (body: unknown): Partial<PayloadRequest> =>
  ({ json: async () => body }) as Partial<PayloadRequest>
const withParams = (params: Record<string, string>): Partial<PayloadRequest> =>
  ({ routeParams: params }) as Partial<PayloadRequest>

type JsonRecord = Record<string, unknown>

type EndpointBody = JsonRecord & {
  current: JsonRecord
  deployment: string
  domainMode: string
  needsRedeploy: boolean
  ref: string
  routes: unknown[]
  update: JsonRecord
}

const bodyOf = async (res: Response): Promise<EndpointBody> => (await res.json()) as EndpointBody

const site = async (): Promise<Record<string, unknown>> =>
  (await payload.findByID({
    collection: 'sites',
    depth: 0,
    id: siteId,
    overrideAccess: true,
  })) as unknown as Record<string, unknown>

const row = async (id: string): Promise<Record<string, unknown>> =>
  (await payload.findByID({
    collection: 'site-deployments',
    depth: 0,
    id,
    overrideAccess: true,
  })) as unknown as Record<string, unknown>

const themeDoc = async (): Promise<Record<string, unknown>> => {
  const { docs } = await payload.find({
    collection: 'theme',
    depth: 0,
    limit: 1,
    overrideAccess: true,
    pagination: false,
    where: { site: { equals: siteId } },
  })
  if (!docs[0]) throw new Error('theme document missing')
  return docs[0] as unknown as Record<string, unknown>
}

const updateSite = (data: Record<string, unknown>) =>
  payload.update({ collection: 'sites', data, id: siteId, overrideAccess: true })

const updateTheme = async (data: Record<string, unknown>) => {
  const doc = await themeDoc()
  return payload.update({ collection: 'theme', data, id: String(doc.id), overrideAccess: true })
}

const resetSite = async () => {
  await payload.delete({
    collection: 'site-deployments',
    overrideAccess: true,
    where: { site: { equals: siteId } },
  })
  await payload.delete({
    collection: 'theme-bindings',
    overrideAccess: true,
    where: { site: { equals: siteId } },
  })
  // Two writes: a changed domain resets verification in the same save.
  await updateSite({
    activeDeployment: null,
    domain: String(original.domain),
    renderedBy: 'platform',
    status: 'active',
  })
  await updateSite({ domainVerified: true })
}

/** Create a deployment and walk it through the queue's own steps until it is live. */
const deployToLive = async (
  domainMode: 'direct' | 'edge' | 'preview',
  ref?: string,
): Promise<string> => {
  const req = await reqAsAdmin()
  const created = await createDeployment({
    domainMode,
    packageRef: packageId,
    ref,
    req,
    site: await site(),
  })
  if (!created.ok) throw new Error(created.message)
  await settle(req, created.deploymentId)
  return created.deploymentId
}

/**
 * Advance a deployment until it stops moving. A `direct` production deploy takes one
 * lap more than the others: proven healthy on its own hostname, it is restarted onto
 * the customer's domain and checked again before it goes live.
 */
const settle = async (req: PayloadRequest, deploymentId: string): Promise<string> => {
  for (let lap = 0; lap < 8; lap += 1) {
    const status = String((await row(deploymentId)).status)
    if (status === 'live' || status === 'failed' || status === 'stopped') return status
    await advanceDeployment(req, deploymentId)
  }
  return String((await row(deploymentId)).status)
}

const getDeployment = async () =>
  bodyOf(await siteDeploymentGetEndpoint.handler!(await reqAsAdmin(withParams({ id: siteId }))))

beforeAll(async () => {
  vi.stubEnv('ESHOBE_LEGACY_CADDY_EDGE', '1')
  payload = await getPayload({ config })
  vi.stubGlobal('fetch', fakeFetch)

  const { docs } = await payload.find({
    collection: 'sites',
    depth: 0,
    limit: 1,
    where: { slug: { equals: 'shop' } },
  })
  if (!docs[0]) throw new Error('Site shop missing — run `pnpm seed`')
  siteId = String(docs[0].id)
  original = { ...(docs[0] as unknown as Record<string, unknown>) }
  const themeRows = await payload.find({
    collection: 'theme',
    depth: 0,
    limit: 1,
    overrideAccess: true,
    pagination: false,
    where: { site: { equals: siteId } },
  })
  if (!themeRows.docs[0]) {
    const createdTheme = await payload.create({
      collection: 'theme',
      data: { site: siteId },
      overrideAccess: true,
    })
    originalTheme = { ...(createdTheme as unknown as Record<string, unknown>) }
  } else {
    originalTheme = { ...(themeRows.docs[0] as unknown as Record<string, unknown>) }
  }

  // Re-runnable from any state, like the sibling spec.
  await payload.delete({
    collection: 'site-deployments',
    overrideAccess: true,
    where: { site: { equals: siteId } },
  })
  // `theme_artifacts` restricts package deletion — a previous run's rows for the
  // fixture keys go first, or the package cleanup below is refused.
  const stalePackages = await payload.find({
    collection: 'theme-packages',
    depth: 0,
    limit: 10,
    overrideAccess: true,
    pagination: false,
    where: { key: { in: ['lifecycle-theme', 'lifecycle-theme-two', 'lifecycle-theme-switch'] } },
  })
  const staleIds = stalePackages.docs.map((doc) => String(doc.id))
  if (staleIds.length) {
    await payload.delete({
      collection: 'theme-artifacts',
      overrideAccess: true,
      where: { themePackage: { in: staleIds } },
    })
  }
  await payload.delete({
    collection: 'theme-packages',
    overrideAccess: true,
    where: { key: { in: ['lifecycle-theme', 'lifecycle-theme-two', 'lifecycle-theme-switch'] } },
  })
  await payload.delete({
    collection: 'deploy-targets',
    overrideAccess: true,
    where: { key: { equals: 'lifecycle-target' } },
  })

  const target = await payload.create({
    collection: 'deploy-targets',
    data: {
      active: true,
      apiToken: 'coolify_lifecycle_token',
      baseUrl: COOLIFY,
      environmentName: 'production',
      gitSource: 'public',
      key: 'lifecycle-target',
      name: 'سرور چرخهٔ عمر',
      projectUuid: 'project-uuid',
      provider: 'coolify',
      serverUuid: 'server-uuid',
      wildcardDomain: `*.${WILDCARD}`,
    },
    overrideAccess: true,
  })
  targetId = String(target.id)

  const pkg = await payload.create({
    collection: 'theme-packages',
    data: {
      buildPack: 'nixpacks',
      contractVersion: 1,
      defaultRef: 'main',
      defaultTarget: targetId,
      envSchema: [],
      healthCheckPath: '/health',
      key: 'lifecycle-theme',
      manifest: rawManifest(),
      manifestSyncedAt: new Date().toISOString(),
      name: 'پوستهٔ چرخهٔ عمر',
      port: 3000,
      provider: 'github',
      proxiesApi: true,
      repository: 'hamidnoshady/lifecycle-theme',
      siteTypes: ['business', 'portfolio', 'store'],
      status: 'published',
      syncedCommitSha: SHA_MAIN,
      visibility: 'public',
    },
    overrideAccess: true,
  })
  packageId = String(pkg.id)

  const issued = await issueApiKeyEndpoint.handler!(
    await reqAsAdmin(withBody({ name: 'کلید سایت فروشگاه (تست چرخه)', role: 'site', siteId })),
  )
  siteKey = String(((await issued.json()) as { key?: string }).key ?? '')
  if (!siteKey) throw new Error('site key issue failed')

  await resetSite()
})

beforeEach(async () => {
  net.apps = []
  net.buildStatus = 'finished'
  net.calls = []
  net.counter = 0
  net.deployOmitsUuid = false
  net.healthStatus = 200
  net.healthNotRouted = 0
  net.healthUnreachable = 0
  net.refs = { main: SHA_MAIN }
  net.stopFails = false
  await flushThemeRoutesRegeneration()
  delete process.env.THEME_ROUTES_FILE
  await payload.update({
    collection: 'theme-packages',
    context: { bizamizThemePackageSync: true },
    data: {
      defaultRef: 'main',
      deploymentStrategy: 'coolify_build',
      designDefaults: {},
      pinnedCommit: null,
      registryImageRepository: null,
      registryProvider: null,
      registryVisibility: 'public',
      syncedCommitSha: SHA_MAIN,
    },
    id: packageId,
    overrideAccess: true,
  })
  // The registry-lane tests register their own artifacts per test; their
  // immutable key is unique per (package, commit, digest).
  await payload.delete({
    collection: 'theme-artifacts',
    overrideAccess: true,
    where: { themePackage: { equals: packageId } },
  })
  await resetSite()
  await updateTheme({
    accent: originalTheme.accent,
    background: originalTheme.background,
    foreground: originalTheme.foreground,
    lineHeight: originalTheme.lineHeight,
    primary: originalTheme.primary,
    radius: originalTheme.radius,
  })
})

afterAll(async () => {
  await flushThemeRoutesRegeneration()
  delete process.env.THEME_ROUTES_FILE
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  await payload.delete({
    collection: 'theme-bindings',
    overrideAccess: true,
    where: { site: { equals: siteId } },
  })
  await payload.delete({
    collection: 'site-deployments',
    overrideAccess: true,
    where: { site: { equals: siteId } },
  })
  await updateTheme({
    accent: originalTheme.accent,
    background: originalTheme.background,
    foreground: originalTheme.foreground,
    lineHeight: originalTheme.lineHeight,
    primary: originalTheme.primary,
    radius: originalTheme.radius,
  })
  await updateSite({
    activeDeployment: null,
    domain: original.domain,
    renderedBy: 'platform',
    status: original.status,
  })
  await updateSite({ domainVerified: original.domainVerified })
  // `theme_artifacts` restricts package deletion — this run's rows go first.
  await payload.delete({
    collection: 'theme-artifacts',
    overrideAccess: true,
    where: { themePackage: { equals: packageId } },
  })
  await payload.delete({
    collection: 'theme-packages',
    overrideAccess: true,
    where: { key: { in: ['lifecycle-theme', 'lifecycle-theme-two', 'lifecycle-theme-switch'] } },
  })
  await payload.delete({
    collection: 'deploy-targets',
    overrideAccess: true,
    where: { key: { equals: 'lifecycle-target' } },
  })
})

// ---------------------------------------------------------------------------
// The boundary, for the whole family
// ---------------------------------------------------------------------------

describe('who may reach the deployment routes', () => {
  it('refuses a site key and an anonymous caller on every deployment route, redeploy included', async () => {
    expect(platformDeploymentEndpoints).toContain(siteDeploymentRedeployEndpoint)

    for (const endpoint of platformDeploymentEndpoints) {
      const asSite = await endpoint.handler!(
        await reqWithKey(siteKey, {
          ...withParams({ id: siteId }),
          ...withBody({ package: packageId }),
        }),
      )
      expect(asSite.status, `${endpoint.method} ${endpoint.path} with a site key`).toBe(403)

      const anonymous = await endpoint.handler!(
        await createLocalReq(
          { req: { ...withParams({ id: siteId }), ...withBody({}) } as Partial<PayloadRequest> },
          payload,
        ),
      )
      if (endpoint === themeArtifactRegistrationEndpoint) {
        // This machine callback uses HMAC rather than the operator guard.
        expect(
          anonymous.status,
          `${endpoint.method} ${endpoint.path} unsigned`,
        ).toBeGreaterThanOrEqual(400)
      } else {
        expect(anonymous.status, `${endpoint.method} ${endpoint.path} anonymously`).toBe(403)
      }
    }

    // Nothing was created by any of those attempts.
    const { totalDocs } = await payload.count({
      collection: 'site-deployments',
      where: { site: { equals: siteId } },
    })
    expect(totalDocs).toBe(0)
  })
})

// ---------------------------------------------------------------------------
// A deploy, through the queue
// ---------------------------------------------------------------------------

describe('an edge deployment, from queued to live', () => {
  it('runs in the queue, persists appUuid, keeps the customer domain and flips the site only once healthy', async () => {
    const req = await reqAsAdmin()
    const shop = await site()
    const created = await createDeployment({
      domainMode: 'edge',
      packageRef: packageId,
      req,
      site: shop,
    })
    expect(created.ok).toBe(true)
    if (!created.ok) return

    // Creating is fast and does no network work.
    expect(net.calls).toHaveLength(0)
    expect((await row(created.deploymentId)).status).toBe('queued')

    // The queue task picks it up.
    await advanceDeployments(req)
    const building = await row(created.deploymentId)
    expect(building.status).toBe('building')
    expect(building.appUuid).toBe('app-1')
    expect(building.commitSha).toBe(SHA_MAIN)
    // The row describes the customer's hostname; Caddy's upstream is the preview one.
    expect(building.domain).toBe(String(shop.domain))
    expect(String(building.previewDomain)).toMatch(
      new RegExp(`\\.${WILDCARD.replace(/\./g, '\\.')}$`),
    )
    expect(String(building.previewDomain)).not.toContain('-preview.')

    // In edge mode the application must not claim the customer's domain in Coolify.
    const create = callsTo('POST', /\/applications\/public$/)[0]!
    expect(String(create.body?.domains)).toBe(`https://${String(building.previewDomain)}`)
    expect(create.body?.is_auto_deploy_enabled).toBe(false)

    // The theme builds links from its public origin, which in edge mode is the
    // customer's domain (Caddy proxies it) — not the preview name it answers on.
    const env = callsTo('PATCH', /\/envs\/bulk$/)[0]!
    const vars = (env.body?.data ?? []) as { key: string; value: string }[]
    expect(vars.find((v) => v.key === 'ESHOBE_PUBLIC_ORIGIN')?.value).toBe(
      `https://${String(shop.domain)}`,
    )
    expect(vars.find((v) => v.key === 'ESHOBE_SITE_DOMAIN')?.value).toBe(String(shop.domain))

    // Current Coolify accepts this action only as POST. Pin the method and JSON shape;
    // reverting to the former GET query endpoint produces a 405 on a real server.
    const deploy = callsTo('POST', /\/api\/v1\/deploy$/)[0]!
    expect(deploy.body).toEqual({ force: false, uuid: 'app-1' })
    expect(callsTo('GET', /\/api\/v1\/deploy(?:\?|$)/)).toHaveLength(0)

    // Not live yet: the site is untouched until the health check answers.
    expect((await site()).renderedBy).toBe('platform')

    await advanceDeployments(req)
    const live = await row(created.deploymentId)
    expect(live.status).toBe('live')
    // The health check went to the application itself, not the customer domain.
    expect(
      callsTo('GET', new RegExp(`^https://${String(building.previewDomain)}/health$`)),
    ).toHaveLength(1)

    const after = await site()
    expect(after.renderedBy).toBe('deployment')
    expect(after.activeDeployment).toBe(created.deploymentId)

    const routes = await bodyOf(await routingTableEndpoint.handler!(await reqAsAdmin()))
    expect(routes.routes).toContainEqual({
      host: String(shop.domain),
      upstream: String(building.previewDomain),
    })
  })

  it('applies design defaults only after a successful first production adoption', async () => {
    await payload.update({
      collection: 'theme-packages',
      data: { designDefaults: { accent: '#222222', primary: '#111111' } },
      id: packageId,
      overrideAccess: true,
    })
    await updateTheme({ accent: '#aaaaaa', primary: '#bbbbbb' })

    const req = await reqAsAdmin()
    const created = await createDeployment({
      domainMode: 'edge',
      packageRef: packageId,
      req,
      site: await site(),
    })
    if (!created.ok) throw new Error(created.message)

    await advanceDeployment(req, created.deploymentId)
    expect(await themeDoc()).toMatchObject({ accent: '#aaaaaa', primary: '#bbbbbb' })

    await advanceDeployment(req, created.deploymentId)
    expect(await themeDoc()).toMatchObject({ accent: '#222222', primary: '#111111' })
  })

  it('waits out the proxy not knowing the hostname yet instead of failing the first publish', async () => {
    net.healthNotRouted = 2

    const id = await deployToLive('preview')

    expect((await row(id)).status).toBe('live')
    expect(callsTo('GET', new RegExp("/health$"))).toHaveLength(3)
  })

  it('keeps probing an unreachable application on later ticks, and promotes it once it answers', async () => {
    process.env.DEPLOY_HEALTH_DEADLINE_MS = String(10 * 60_000)
    try {
      net.healthUnreachable = 1_000
      const id = await deployToLive('preview')

      const waiting = await row(id)
      expect(waiting.status).toBe('verifying')
      expect(String(waiting.lastError)).toContain('پوسته پاسخ نداد')
      const firstMiss = String(waiting.healthCheckedAt)
      expect(firstMiss).toBeTruthy()

      // A retry does not move the first-miss stamp forward.
      await advanceDeployment(await reqAsAdmin(), id)
      expect((await row(id)).healthCheckedAt).toBe(firstMiss)

      net.healthUnreachable = 0
      await advanceDeployment(await reqAsAdmin(), id)
      expect((await row(id)).status).toBe('live')
    } finally {
      process.env.DEPLOY_HEALTH_DEADLINE_MS = '0'
    }
  })

  it('fails an application that is still unreachable at the deadline instead of probing it forever', async () => {
    process.env.DEPLOY_HEALTH_DEADLINE_MS = String(10 * 60_000)
    try {
      net.healthUnreachable = 1_000
      const id = await deployToLive('preview')
      expect((await row(id)).status).toBe('verifying')

      await payload.update({
        collection: 'site-deployments',
        data: { healthCheckedAt: new Date(Date.now() - 11 * 60_000).toISOString() },
        id,
        overrideAccess: true,
      })
      await advanceDeployment(await reqAsAdmin(), id)

      const failed = await row(id)
      expect(failed.status).toBe('failed')
      expect(String(failed.lastError)).toContain('پوسته پاسخ نداد')
    } finally {
      process.env.DEPLOY_HEALTH_DEADLINE_MS = '0'
    }
  })

  it('does not count a redirect from the declared health path as healthy', async () => {
    net.healthStatus = 302

    const id = await deployToLive('preview')

    const failed = await row(id)
    expect(failed.status).toBe('failed')
    expect(String(failed.lastError)).toContain('302')
  })

  it('does not apply production design defaults when health verification fails', async () => {
    await payload.update({
      collection: 'theme-packages',
      data: { designDefaults: { accent: '#333333', primary: '#444444' } },
      id: packageId,
      overrideAccess: true,
    })
    await updateTheme({ accent: '#aaaaaa', primary: '#bbbbbb' })
    net.healthStatus = 503

    const created = await createDeployment({
      domainMode: 'edge',
      packageRef: packageId,
      req: await reqAsAdmin(),
      site: await site(),
    })
    if (!created.ok) throw new Error(created.message)
    await advanceDeployment(await reqAsAdmin(), created.deploymentId)
    await advanceDeployment(await reqAsAdmin(), created.deploymentId)

    expect((await row(created.deploymentId)).status).toBe('failed')
    expect(await themeDoc()).toMatchObject({ accent: '#aaaaaa', primary: '#bbbbbb' })
  })

  it('never applies design defaults for preview and never overwrites same-theme customizations', async () => {
    await payload.update({
      collection: 'theme-packages',
      data: { designDefaults: { accent: '#222222', primary: '#111111' } },
      id: packageId,
      overrideAccess: true,
    })
    await updateTheme({ accent: '#aaaaaa', primary: '#bbbbbb' })

    await deployToLive('preview')
    expect(await themeDoc()).toMatchObject({ accent: '#aaaaaa', primary: '#bbbbbb' })

    await deployToLive('edge')
    expect(await themeDoc()).toMatchObject({ accent: '#222222', primary: '#111111' })

    await updateTheme({ accent: '#abcdef', primary: '#123456' })
    await payload.update({
      collection: 'theme-packages',
      data: { designDefaults: { accent: '#010101', primary: '#020202' } },
      id: packageId,
      overrideAccess: true,
    })
    await deployToLive('edge')

    expect(await themeDoc()).toMatchObject({ accent: '#abcdef', primary: '#123456' })
  })

  it('applies new design defaults after switching to a different production theme', async () => {
    await payload.update({
      collection: 'theme-packages',
      data: { designDefaults: { accent: '#222222', primary: '#111111' } },
      id: packageId,
      overrideAccess: true,
    })
    await deployToLive('edge')
    await updateTheme({ accent: '#abcdef', primary: '#123456' })

    const second = await payload.create({
      collection: 'theme-packages',
      data: {
        buildPack: 'nixpacks',
        contractVersion: 1,
        defaultRef: 'main',
        defaultTarget: targetId,
        designDefaults: { accent: '#555555', primary: '#666666' },
        envSchema: [],
        healthCheckPath: '/health',
        key: 'lifecycle-theme-two',
        manifest: rawManifest({ key: 'lifecycle-theme-two', name: 'Lifecycle Theme Two' }),
        manifestSyncedAt: new Date().toISOString(),
        name: 'پوستهٔ چرخهٔ عمر دو',
        port: 3000,
        provider: 'github',
        proxiesApi: true,
        repository: 'hamidnoshady/lifecycle-theme-two',
        siteTypes: ['business', 'portfolio', 'store'],
        status: 'published',
        syncedCommitSha: SHA_MAIN,
        visibility: 'public',
      },
      overrideAccess: true,
    })

    const req = await reqAsAdmin()
    const created = await createDeployment({
      domainMode: 'edge',
      packageRef: String(second.id),
      req,
      site: await site(),
    })
    if (!created.ok) throw new Error(created.message)
    await advanceDeployment(req, created.deploymentId)
    await advanceDeployment(req, created.deploymentId)

    expect(await themeDoc()).toMatchObject({ accent: '#555555', primary: '#666666' })
  })

  it('keeps renderedBy/activeDeployment out of reach of a stale admin form', async () => {
    const liveId = await deployToLive('edge')
    // A platform admin's form opened before the deploy went live, saved afterwards.
    await payload.update({
      collection: 'sites',
      data: { activeDeployment: null, name: String(original.name), renderedBy: 'platform' },
      id: siteId,
      overrideAccess: false,
      user: await userByEmail('admin@bizamiz.test'),
    })
    const after = await site()
    expect(after.renderedBy).toBe('deployment')
    expect(after.activeDeployment).toBe(liveId)
  })

  it('persists appUuid before a later step can fail', async () => {
    const req = await reqAsAdmin()
    const created = await createDeployment({
      domainMode: 'edge',
      packageRef: packageId,
      req,
      site: await site(),
    })
    if (!created.ok) throw new Error(created.message)

    // Coolify accepts the create, then refuses the environment write.
    const refuseEnv = async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      if (/\/envs\/bulk$/.test(url)) return respond({ message: 'env write refused' }, 500)
      return fakeFetch(input, init)
    }
    vi.stubGlobal('fetch', refuseEnv)
    try {
      await advanceDeployment(req, created.deploymentId)
    } finally {
      vi.stubGlobal('fetch', fakeFetch)
    }

    const failed = await row(created.deploymentId)
    expect(failed.status).toBe('failed')
    expect(failed.appUuid).toBe('app-1')
    expect((await site()).renderedBy).toBe('platform')
  })

  it('fails immediately when Coolify accepts deploy but omits its deployment id', async () => {
    const req = await reqAsAdmin()
    const created = await createDeployment({
      domainMode: 'edge',
      packageRef: packageId,
      req,
      site: await site(),
    })
    if (!created.ok) throw new Error(created.message)
    net.deployOmitsUuid = true

    await advanceDeployment(req, created.deploymentId)

    const failed = await row(created.deploymentId)
    expect(failed.status).toBe('failed')
    expect(failed.lastDeploymentUuid).toBeFalsy()
    expect(String(failed.lastError)).toContain('شناسهٔ استقرار')
    expect((await site()).renderedBy).toBe('platform')
  })

  it('refuses to run a queued deployment for a site that was suspended meanwhile', async () => {
    const req = await reqAsAdmin()
    const created = await createDeployment({
      domainMode: 'preview',
      packageRef: packageId,
      req,
      site: await site(),
    })
    if (!created.ok) throw new Error(created.message)

    // Suspension stops the queued row outright — it never reaches Coolify.
    await updateSite({ status: 'suspended' })
    await advanceDeployment(req, created.deploymentId)

    expect((await row(created.deploymentId)).status).toBe('stopped')
    expect(callsTo('POST', /\/applications\//)).toHaveLength(0)
  })
})

describe('redeploy, upgrade and rollback', () => {
  it('a failed redeploy leaves the live deployment and the site exactly as they were', async () => {
    const liveId = await deployToLive('edge')
    net.buildStatus = 'failed'

    const res = await siteDeploymentRedeployEndpoint.handler!(
      await reqAsAdmin({ ...withParams({ id: siteId }), ...withBody({}) }),
    )
    expect(res.status).toBe(202)
    const { deployment } = await bodyOf(res)

    const req = await reqAsAdmin()
    await advanceDeployment(req, deployment)
    await advanceDeployment(req, deployment)

    expect((await row(deployment)).status).toBe('failed')
    expect((await row(liveId)).status).toBe('live')
    const after = await site()
    expect(after.renderedBy).toBe('deployment')
    expect(after.activeDeployment).toBe(liveId)
    // Nothing was stopped and nothing was deleted.
    expect(callsTo('POST', /\/stop$/)).toHaveLength(0)
    expect(net.calls.filter((call) => call.method === 'DELETE')).toHaveLength(0)
  })

  it('surfaces a new synced version, and redeploy builds it on the reused application', async () => {
    const liveId = await deployToLive('edge')

    expect((await getDeployment()).update).toMatchObject({
      deployedCommit: SHA_MAIN,
      latestCommit: SHA_MAIN,
      updateAvailable: false,
    })

    // A sync resolved `main` to a newer commit.
    net.refs.main = SHA_NEXT
    await payload.update({
      collection: 'theme-packages',
      context: { bizamizThemePackageSync: true },
      data: { syncedCommitSha: SHA_NEXT },
      id: packageId,
      overrideAccess: true,
    })

    const status = await getDeployment()
    expect(status.update).toMatchObject({
      deployedCommit: SHA_MAIN,
      latestCommit: SHA_NEXT,
      packageRef: 'main',
      updateAvailable: true,
    })
    // Nothing about another site's packages or secrets rides along.
    expect(JSON.stringify(status)).not.toMatch(/enc:|revalidateSecret|apiToken|eshobe_live_/)

    const res = await siteDeploymentRedeployEndpoint.handler!(
      await reqAsAdmin({ ...withParams({ id: siteId }), ...withBody({ upgrade: true }) }),
    )
    const { deployment, domainMode, ref } = await bodyOf(res)
    expect(res.status).toBe(202)
    expect(domainMode).toBe('edge')
    expect(ref).toBe('main')

    net.calls = []
    const req = await reqAsAdmin()
    await advanceDeployment(req, deployment)

    // Same application (deterministic name), re-pointed at the new commit before the build.
    const fresh = await row(deployment)
    expect(fresh.appUuid).toBe('app-1')
    expect(fresh.commitSha).toBe(SHA_NEXT)
    expect(callsTo('POST', /\/applications\//)).toHaveLength(0)
    const repoint = callsTo('PATCH', /\/applications\/app-1$/)[0]
    expect(repoint?.body).toMatchObject({ git_branch: 'main', git_commit_sha: SHA_NEXT })

    await advanceDeployment(req, deployment)
    expect((await row(deployment)).status).toBe('live')

    // The old row is history now — but its application is the new row's application,
    // so it must not have been stopped.
    const superseded = await row(liveId)
    expect(superseded.status).toBe('stopped')
    expect(callsTo('POST', /\/applications\/app-1\/stop$/)).toHaveLength(0)

    // Its key is revoked; the new row has its own.
    const oldKey = await payload.findByID({
      collection: 'api-keys',
      id: String(superseded.apiKey),
      overrideAccess: true,
    })
    expect(oldKey.disabledAt).toBeTruthy()
    expect(String(fresh.apiKey)).not.toBe(String(superseded.apiKey))

    expect((await getDeployment()).update.updateAvailable).toBe(false)
  })

  it('re-runs the deployed commit of a source build, not the branch HEAD, unless upgrading', async () => {
    await deployToLive('edge')

    // `main` moved on after the live build: a push nobody has reviewed yet.
    net.refs.main = SHA_NEXT
    await payload.update({
      collection: 'theme-packages',
      context: { bizamizThemePackageSync: true },
      data: { syncedCommitSha: SHA_NEXT },
      id: packageId,
      overrideAccess: true,
    })

    const res = await siteDeploymentRedeployEndpoint.handler!(
      await reqAsAdmin({ ...withParams({ id: siteId }), ...withBody({}) }),
    )
    expect(res.status).toBe(202)
    const { deployment, ref } = await bodyOf(res)
    expect(ref).toBe(SHA_MAIN)

    net.calls = []
    await advanceDeployment(await reqAsAdmin(), deployment)
    expect((await row(deployment)).commitSha).toBe(SHA_MAIN)
    const repoint = callsTo('PATCH', /\/applications\/app-1$/)[0]
    expect(repoint?.body).toMatchObject({ git_commit_sha: SHA_MAIN })
  })

  it('treats a pin as the package’s version, and a rollback beats the pin', async () => {
    const liveId = await deployToLive('edge')

    await payload.update({
      collection: 'theme-packages',
      data: { pinnedCommit: SHA_PIN },
      id: packageId,
      overrideAccess: true,
    })
    expect((await getDeployment()).update).toMatchObject({
      latestCommit: SHA_PIN,
      updateAvailable: true,
    })

    // Rolling back to the commit the live row runs must build *that* commit, not the pin.
    const res = await siteDeploymentRollbackEndpoint.handler!(
      await reqAsAdmin({ ...withParams({ id: siteId }), ...withBody({ deployment: liveId }) }),
    )
    expect(res.status).toBe(202)
    const { deployment } = await bodyOf(res)

    await advanceDeployment(await reqAsAdmin(), deployment)
    const rolled = await row(deployment)
    expect(rolled.ref).toBe(SHA_MAIN)
    expect(rolled.commitSha).toBe(SHA_MAIN)
    // A sha is not a branch: Coolify clones the default branch and checks the commit out.
    const repoint = callsTo('PATCH', /\/applications\/app-1$/).at(-1)
    expect(repoint?.body).toMatchObject({ git_branch: 'main', git_commit_sha: SHA_MAIN })

    await payload.update({
      collection: 'theme-packages',
      data: { pinnedCommit: null },
      id: packageId,
      overrideAccess: true,
    })
  })

  it('withholds the notice when the package was never synced, and forgets a sync when the ref is edited', async () => {
    await deployToLive('edge')

    await payload.update({
      collection: 'theme-packages',
      data: { defaultRef: 'develop' },
      id: packageId,
      overrideAccess: true,
    })
    const pkg = await payload.findByID({
      collection: 'theme-packages',
      id: packageId,
      overrideAccess: true,
    })
    expect(pkg.syncedCommitSha).toBeFalsy()
    expect((await getDeployment()).update).toMatchObject({
      latestCommit: null,
      updateAvailable: false,
    })

    await payload.update({
      collection: 'theme-packages',
      context: { bizamizThemePackageSync: true },
      data: { defaultRef: 'main', syncedCommitSha: SHA_MAIN },
      id: packageId,
      overrideAccess: true,
    })
  })

  it('answers 409 when there is nothing to redeploy, and 400 for a bad ref', async () => {
    const none = await siteDeploymentRedeployEndpoint.handler!(
      await reqAsAdmin({ ...withParams({ id: siteId }), ...withBody({}) }),
    )
    expect(none.status).toBe(409)

    const bad = await siteDeploymentRedeployEndpoint.handler!(
      await reqAsAdmin({ ...withParams({ id: siteId }), ...withBody({ ref: '../../etc' }) }),
    )
    expect(bad.status).toBe(400)
  })

  it('takes package, repository and target from the source row, never from the body', async () => {
    const liveId = await deployToLive('edge')
    const res = await siteDeploymentRedeployEndpoint.handler!(
      await reqAsAdmin({
        ...withParams({ id: siteId }),
        ...withBody({ package: 'something-else', repository: 'evil/repo', target: 'elsewhere' }),
      }),
    )
    expect(res.status).toBe(202)
    const fresh = await row((await bodyOf(res)).deployment)
    const source = await row(liveId)
    expect(fresh.themePackage).toBe(source.themePackage)
    expect(fresh.target).toBe(source.target)
  })
})

describe('a preview is a rehearsal', () => {
  it('never supersedes production, never moves renderedBy, and runs on its own application', async () => {
    const productionId = await deployToLive('edge')
    const previewId = await deployToLive('preview')

    expect((await row(previewId)).status).toBe('live')
    expect((await row(productionId)).status).toBe('live')

    const preview = await row(previewId)
    expect(String(preview.domain)).toContain('-preview.')
    expect(preview.appUuid).not.toBe((await row(productionId)).appUuid)

    const after = await site()
    expect(after.renderedBy).toBe('deployment')
    expect(after.activeDeployment).toBe(productionId)
    expect(callsTo('POST', /\/stop$/)).toHaveLength(0)
  })

  it('a production promotion — a re-run of the current version included — never stops the preview', async () => {
    const previewId = await deployToLive('preview')
    const firstProductionId = await deployToLive('direct')
    const previewApp = String((await row(previewId)).appUuid)

    // «اجرای دوبارهٔ نسخهٔ فعلی»: the redeploy of the production lane.
    const res = await siteDeploymentRedeployEndpoint.handler!(
      await reqAsAdmin({ ...withParams({ id: siteId }), ...withBody({ lane: 'production' }) }),
    )
    expect(res.status).toBe(202)
    const { deployment: rerunId } = await bodyOf(res)
    expect(await settle(await reqAsAdmin(), rerunId)).toBe('live')

    // Only its own lane was superseded.
    expect((await row(firstProductionId)).status).toBe('stopped')
    const preview = await row(previewId)
    expect(preview.status).toBe('live')
    expect(preview.lastError ?? null).toBeNull()
    expect(callsTo('POST', new RegExp(`/applications/${previewApp}/stop$`))).toHaveLength(0)
  })

  it('a preview promotion supersedes the previous preview and never stops production', async () => {
    const productionId = await deployToLive('direct')
    const firstPreviewId = await deployToLive('preview')
    const productionApp = String((await row(productionId)).appUuid)

    const secondPreviewId = await deployToLive('preview')
    expect((await row(secondPreviewId)).status).toBe('live')
    expect((await row(firstPreviewId)).status).toBe('stopped')
    expect((await row(productionId)).status).toBe('live')
    expect(callsTo('POST', new RegExp(`/applications/${productionApp}/stop$`))).toHaveLength(0)
    expect((await site()).activeDeployment).toBe(productionId)
  })

  it('supersedes by the domainMode mapping for a legacy row with no lane', async () => {
    const productionId = await deployToLive('direct')
    const previewId = await deployToLive('preview')
    // A row written before the `lane` column: the collection hook would derive it, so
    // clear it underneath the hook, the way old rows sit in the database.
    await payload.db.updateOne({
      collection: 'site-deployments',
      data: { lane: null },
      id: previewId,
      req: await reqAsAdmin(),
    })
    expect((await row(previewId)).lane ?? null).toBeNull()

    const rerunId = await deployToLive('direct')
    expect((await row(rerunId)).status).toBe('live')
    expect((await row(productionId)).status).toBe('stopped')
    expect((await row(previewId)).status).toBe('live')
  })
})

// ---------------------------------------------------------------------------
// Platform env drift and the binding's hostname
// ---------------------------------------------------------------------------

describe('a running application whose platform env has moved on', () => {
  it('reports needsRedeploy when DEPLOY_CMS_URL changes, and a redeploy writes the new value', async () => {
    const previous = process.env.DEPLOY_CMS_URL
    try {
      delete process.env.DEPLOY_CMS_URL
      const liveId = await deployToLive('direct')
      expect((await row(liveId)).platformEnvFingerprint).toBeTruthy()

      let state = await getDeployment()
      expect(state.current).toMatchObject({ envOutdated: false, needsRedeploy: false, attention: null })
      expect(state.needsRedeploy).toBe(false)

      process.env.DEPLOY_CMS_URL = 'http://eshobe-cms-web:3000'
      state = await getDeployment()
      expect(state.current).toMatchObject({
        attention: PLATFORM_ENV_OUTDATED_MESSAGE,
        envOutdated: true,
        needsRedeploy: true,
      })
      expect(state.needsRedeploy).toBe(true)
      // Display only: a stale env never drops the row from routing or blocks promotion.
      expect((await row(liveId)).status).toBe('live')

      net.calls = []
      const res = await siteDeploymentRedeployEndpoint.handler!(
        await reqAsAdmin({ ...withParams({ id: siteId }), ...withBody({ lane: 'production' }) }),
      )
      const { deployment: rerunId } = await bodyOf(res)
      expect(await settle(await reqAsAdmin(), rerunId)).toBe('live')

      const env = callsTo('PATCH', /\/envs\/bulk$/)[0]
      const written = (env?.body?.data as { key: string; value: string }[]) ?? []
      expect(written.find((variable) => variable.key === 'ESHOBE_CMS_URL')?.value).toBe(
        'http://eshobe-cms-web:3000',
      )
      state = await getDeployment()
      expect(state.current).toMatchObject({ envOutdated: false, needsRedeploy: false })
    } finally {
      if (previous === undefined) delete process.env.DEPLOY_CMS_URL
      else process.env.DEPLOY_CMS_URL = previous
    }
  })

  it('reports a live row built before fingerprints existed, but not a stopped one', async () => {
    const liveId = await deployToLive('direct')
    await payload.db.updateOne({
      collection: 'site-deployments',
      data: { platformEnvFingerprint: null },
      id: liveId,
      req: await reqAsAdmin(),
    })
    expect((await getDeployment()).current).toMatchObject({ envOutdated: true, needsRedeploy: true })

    await stopDeployment(await reqAsAdmin(), liveId, 'test')
    const stopped = (await getDeployment()).deployments as unknown as JsonRecord[]
    expect(stopped.find((entry) => entry.id === liveId)).toMatchObject({ envOutdated: false })
  })

  it('keeps the binding hostname in step with the hostname actually deployed', async () => {
    const firstId = await deployToLive('preview')
    const deployedHost = String((await row(firstId)).previewDomain)
    const bindingId = String((await row(firstId)).themeBinding)

    // The drift seen in production: the binding kept an older hostname format.
    await payload.update({
      collection: 'theme-bindings',
      data: { applicationHostname: `${siteId}-cms-a-preview.${WILDCARD}` },
      id: bindingId,
      overrideAccess: true,
    })

    const secondId = await deployToLive('preview')
    expect(String((await row(secondId)).themeBinding)).toBe(bindingId)
    const binding = await payload.findByID({
      collection: 'theme-bindings',
      depth: 0,
      id: bindingId,
      overrideAccess: true,
    })
    expect(binding.applicationHostname).toBe(deployedHost)
  })
})

// ---------------------------------------------------------------------------
// Registry images — the immutable-artifact lane, including the rows that used to
// arrive without one
// ---------------------------------------------------------------------------

/** Flip the fixture package to the registry lane. undone by `beforeEach`. */
const asRegistryPackage = async () => {
  await payload.update({
    collection: 'theme-packages',
    context: { bizamizThemePackageSync: true },
    data: {
      deploymentStrategy: 'registry_image',
      registryImageRepository: 'ghcr.io/owner/lifecycle-theme',
      registryProvider: 'ghcr',
      registryVisibility: 'public',
    },
    id: packageId,
    overrideAccess: true,
  })
}

const DIGEST_MAIN = `sha256:${'d'.repeat(64)}`
const DIGEST_NEXT = `sha256:${'e'.repeat(64)}`

/** A ready `theme-artifacts` row for a commit, as the CI callback would register. */
const readyArtifact = async (commitSha: string, digest: string) =>
  payload.create({
    collection: 'theme-artifacts',
    data: {
      // The collection's hook recomputes this; the field is required at the type
      // level, so it is supplied rather than relied on to be absent.
      immutableKey: `${packageId}:${commitSha}:${digest}`,
      commitSha,
      imageDigest: digest,
      imageRepository: 'ghcr.io/owner/lifecycle-theme',
      imageTag: `sha-${commitSha.slice(0, 8)}`,
      ref: 'main',
      registryProvider: 'ghcr',
      repository: 'hamidnoshady/lifecycle-theme',
      source: 'github_actions',
      status: 'ready',
      themePackage: packageId,
    },
    overrideAccess: true,
  })

describe('a registry-image deployment', () => {
  it('is created with its artifact and preview hostname already on the row', async () => {
    await asRegistryPackage()
    const artifact = await readyArtifact(SHA_MAIN, DIGEST_MAIN)
    const req = await reqAsAdmin()

    const created = await createDeployment({
      domainMode: 'preview',
      packageRef: packageId,
      req,
      site: await site(),
    })
    expect(created.ok).toBe(true)
    if (!created.ok) return

    const queued = await row(created.deploymentId)
    expect(queued.artifactSource).toBe('registry_image')
    expect(String(queued.themeArtifact)).toBe(String((artifact as { id: string }).id))
    expect(queued.imageRepository).toBe('ghcr.io/owner/lifecycle-theme')
    expect(queued.imageDigest).toBe(DIGEST_MAIN)
    expect(queued.commitSha).toBe(SHA_MAIN)
    expect(String(queued.previewDomain)).toMatch(/-preview\.sites\.lifecycle\.invalid$/)
    expect(queued.domain).toBe(queued.previewDomain)

    // …and the row's fields are what actually runs: the application Coolify is
    // asked for is the artifact's image at the artifact's digest.
    await advanceDeployments(req)
    const build = callsTo('POST', /\/applications\/dockerimage$/)[0]!
    expect(build.body?.docker_registry_image_name).toBe(
      `ghcr.io/owner/lifecycle-theme@${DIGEST_MAIN}`,
    )
    expect(build.body?.docker_registry_image_tag).toBe('')
    expect(build.body?.health_check_host).toBe('127.0.0.1')
    expect((await row(created.deploymentId)).status).toBe('building')
  })

  it('is created complete on the production lane too, with no database trigger to fill it', async () => {
    await asRegistryPackage()
    const artifact = await readyArtifact(SHA_MAIN, DIGEST_MAIN)
    const req = await reqAsAdmin()

    const created = await createDeployment({
      lane: 'production',
      packageRef: packageId,
      req,
      site: await site(),
    })
    if (!created.ok) throw new Error(created.message)

    const queued = await row(created.deploymentId)
    expect(queued.status).toBe('queued')
    expect(queued.artifactSource).toBe('registry_image')
    expect(String(queued.themeArtifact)).toBe(String((artifact as { id: string }).id))
    expect(queued.imageRepository).toBe('ghcr.io/owner/lifecycle-theme')
    expect(queued.imageTag).toBe(`sha-${SHA_MAIN.slice(0, 8)}`)
    expect(queued.imageDigest).toBe(DIGEST_MAIN)
    expect(String(queued.previewDomain)).toMatch(/\.sites\.lifecycle\.invalid$/)
    expect(String(queued.previewDomain)).not.toContain('-preview.')
    expect(queued.domain).toBe(String(original.domain))
  })

  it('repairs a bare queued row — artifact link, ref, preview hostname — before planning', async () => {
    await asRegistryPackage()
    const artifact = await readyArtifact(SHA_MAIN, DIGEST_MAIN)
    const req = await reqAsAdmin()

    // The row the «انتشارها» create form used to produce: no artifact, no ref,
    // no hostnames. It reached runDeployment and failed with «برای این کامیت هنوز
    // تصویر آماده و تأییدشده‌ای وجود ندارد» while GHCR and theme_artifacts were
    // both ready.
    const bare = await payload.create({
      collection: 'site-deployments',
      data: {
        artifactSource: 'source_build',
        domainMode: 'preview',
        lane: 'preview',
        site: siteId,
        status: 'queued',
        target: targetId,
        themePackage: packageId,
      },
      overrideAccess: true,
    })
    const bareId = String((bare as { id: string }).id)

    await advanceDeployments(req)

    const repaired = await row(bareId)
    expect(repaired.status).toBe('building')
    expect(repaired.artifactSource).toBe('registry_image')
    expect(String(repaired.themeArtifact)).toBe(String((artifact as { id: string }).id))
    expect(repaired.imageDigest).toBe(DIGEST_MAIN)
    expect(repaired.commitSha).toBe(SHA_MAIN)
    expect(repaired.ref).toBe('main')
    expect(String(repaired.previewDomain)).toMatch(/-preview\.sites\.lifecycle\.invalid$/)
    expect(repaired.domain).toBe(repaired.previewDomain)
    expect(repaired.appUuid).toBe('app-1')

    // The application Coolify is asked for is the repaired artifact, not a source
    // build of the repository.
    const build = callsTo('POST', /\/applications\/dockerimage$/)[0]!
    expect(build.body?.docker_registry_image_name).toBe(
      `ghcr.io/owner/lifecycle-theme@${DIGEST_MAIN}`,
    )

    await advanceDeployments(req)
    expect((await row(bareId)).status).toBe('live')
  })

  it('still refuses, with the reason on the row, when no artifact is ready for the commit', async () => {
    await asRegistryPackage()
    const req = await reqAsAdmin()

    const bare = await payload.create({
      collection: 'site-deployments',
      data: {
        artifactSource: 'source_build',
        domainMode: 'preview',
        lane: 'preview',
        site: siteId,
        status: 'queued',
        target: targetId,
        themePackage: packageId,
      },
      overrideAccess: true,
    })
    const bareId = String((bare as { id: string }).id)

    await advanceDeployments(req)

    const failed = await row(bareId)
    expect(failed.status).toBe('failed')
    expect(String(failed.lastError)).toContain(
      'برای این کامیت هنوز تصویر آماده و تأییدشده‌ای وجود ندارد',
    )
    // Nothing was asked of Coolify — no half-created application.
    expect(callsTo('POST', /\/applications\//)).toHaveLength(0)
  })

  it('re-points an existing application through the PATCH-only contract', async () => {
    await asRegistryPackage()
    const first = await readyArtifact(SHA_MAIN, DIGEST_MAIN)
    const req = await reqAsAdmin()

    const created = await createDeployment({
      domainMode: 'direct',
      lane: 'production',
      packageRef: packageId,
      req,
      site: await site(),
    })
    if (!created.ok) throw new Error(created.message)
    await settle(req, created.deploymentId)
    expect((await row(created.deploymentId)).status).toBe('live')

    // A newer synced commit with its own artifact: the redeploy reuses the
    // application and must PATCH only what Coolify's update route accepts.
    await payload.update({
      collection: 'theme-packages',
      context: { bizamizThemePackageSync: true },
      data: { syncedCommitSha: SHA_NEXT },
      id: packageId,
      overrideAccess: true,
    })
    await readyArtifact(SHA_NEXT, DIGEST_NEXT)

    const redeploy = await siteDeploymentRedeployEndpoint.handler!(
      await reqAsAdmin({ ...withParams({ id: siteId }), ...withBody({ upgrade: true }) }),
    )
    expect(redeploy.status).toBe(202)
    const { deployment: redeployedId } = await bodyOf(redeploy)

    await settle(req, redeployedId)
    expect((await row(redeployedId)).status).toBe('live')

    // Production also PATCHes domains during the cut-over; the digest re-point is
    // the last PATCH this application receives.
    const patch = callsTo('PATCH', /\/applications\/app-1$/).at(-1)!
    expect(patch.body).toMatchObject({
      // The stored shape, not the create shape — the full `image@sha256:hash`
      // reference in the name column is `docker_registry_image_name is invalid`
      // on PATCH, and placement/credential fields are `not allowed`.
      docker_registry_image_name: 'ghcr.io/owner/lifecycle-theme@sha256',
      docker_registry_image_tag: DIGEST_NEXT.replace('sha256:', ''),
      health_check_host: '127.0.0.1',
    })
    const body = (patch.body ?? {}) as Record<string, unknown>
    for (const forbidden of [
      'project_uuid',
      'server_uuid',
      'environment_name',
      'docker_registry_uuid',
      'github_app_uuid',
      'private_key_uuid',
    ]) {
      expect(body, forbidden).not.toHaveProperty(forbidden)
    }

    // The row that ran is the new artifact's, and it reuses the application.
    const live = await row(redeployedId)
    expect(live.imageDigest).toBe(DIGEST_NEXT)
    expect(live.appUuid).toBe('app-1')
    expect(String(live.themeArtifact)).not.toBe(String((first as { id: string }).id))
  })

  it('repairs the preview hostname of a row that arrived without one, for any strategy', async () => {
    // A source-build row can also arrive bare (the same hand-made-row path); the
    // repair is not registry-specific.
    const req = await reqAsAdmin()
    const bare = await payload.create({
      collection: 'site-deployments',
      data: {
        domainMode: 'preview',
        lane: 'preview',
        site: siteId,
        status: 'queued',
        target: targetId,
        themePackage: packageId,
      },
      overrideAccess: true,
    })
    const bareId = String((bare as { id: string }).id)

    await advanceDeployments(req)

    const repaired = await row(bareId)
    expect(repaired.status).toBe('building')
    expect(String(repaired.previewDomain)).toMatch(/-preview\.sites\.lifecycle\.invalid$/)
    expect(repaired.domain).toBe(repaired.previewDomain)
    expect(callsTo('POST', /\/applications\/public$/)).toHaveLength(1)
  })
})

// ---------------------------------------------------------------------------
// Site lifecycle
// ---------------------------------------------------------------------------

describe('suspension and archival', () => {
  it('suspending stops a live edge deployment — application kept, key revoked, route gone', async () => {
    const liveId = await deployToLive('edge')
    const before = await row(liveId)

    await updateSite({ status: 'suspended' })

    const stopped = await row(liveId)
    expect(stopped.status).toBe('stopped')
    expect(
      callsTo('POST', new RegExp(`/applications/${String(before.appUuid)}/stop$`)),
    ).toHaveLength(1)
    expect(net.calls.filter((call) => call.method === 'DELETE')).toHaveLength(0)
    const key = await payload.findByID({
      collection: 'api-keys',
      id: String(before.apiKey),
      overrideAccess: true,
    })
    expect(key.disabledAt).toBeTruthy()

    const after = await site()
    expect(after.status).toBe('suspended')
    expect(after.renderedBy).toBe('platform')
    expect(after.activeDeployment).toBeFalsy()
    expect((await bodyOf(await routingTableEndpoint.handler!(await reqAsAdmin()))).routes).toEqual(
      [],
    )
  })

  it('suspending stops a live direct deployment too — its DNS never passed through Caddy', async () => {
    const liveId = await deployToLive('direct')
    const preview = String((await row(liveId)).previewDomain)
    // Built on its own hostname only — the customer's domain may belong to the theme
    // being replaced, and Coolify refuses a hostname two applications claim — then
    // given the domain once healthy, and restarted onto it without a rebuild.
    const created = String(callsTo('POST', /\/applications\/public$/)[0]?.body?.domains)
    expect(created.split(',')).toEqual([`https://${preview}`])
    const routed = String(net.apps.find((app) => app.uuid === 'app-1')?.fqdn).split(',')
    expect(routed).toEqual(
      expect.arrayContaining([`https://${String(original.domain)}`, `https://${preview}`]),
    )
    expect(callsTo('POST', /\/applications\/app-1\/restart$/)).toHaveLength(1)

    // The health check reached the application on its own hostname, before and after
    // the cut-over: the customer's domain may still point elsewhere.
    expect(callsTo('GET', new RegExp(`^https://${preview}/health$`))).toHaveLength(2)
    expect(callsTo('GET', new RegExp(`^https://${String(original.domain)}/`))).toHaveLength(0)

    await updateSite({ status: 'suspended' })

    expect((await row(liveId)).status).toBe('stopped')
    expect(callsTo('POST', /\/applications\/app-1\/stop$/)).toHaveLength(1)
    expect((await site()).renderedBy).toBe('platform')
  })

  it('archiving stops live, preview and queued deployments alike', async () => {
    const liveId = await deployToLive('edge')
    const previewId = await deployToLive('preview')
    const req = await reqAsAdmin()
    const queued = await createDeployment({
      domainMode: 'edge',
      packageRef: packageId,
      req,
      site: await site(),
    })
    if (!queued.ok) throw new Error(queued.message)

    await updateSite({ status: 'archived' })

    for (const id of [liveId, previewId, queued.deploymentId])
      expect((await row(id)).status).toBe('stopped')
    // Two applications (production and preview), each stopped once; the queued row had none.
    expect(callsTo('POST', /\/stop$/)).toHaveLength(2)
  })

  it('reactivating restarts nothing, and a second suspension is harmless', async () => {
    const liveId = await deployToLive('edge')
    await updateSite({ status: 'suspended' })
    net.calls = []

    await updateSite({ status: 'active' })
    expect((await row(liveId)).status).toBe('stopped')
    expect((await site()).renderedBy).toBe('platform')
    expect(callsTo('POST', /\/(?:start|deploy)$/)).toHaveLength(0)
    const { totalDocs: queued } = await payload.count({
      collection: 'site-deployments',
      where: { and: [{ site: { equals: siteId } }, { status: { equals: 'queued' } }] },
    })
    expect(queued).toBe(0)

    await updateSite({ status: 'suspended' })
    expect((await row(liveId)).status).toBe('stopped')

    // Stopping an already stopped row again only repeats the Coolify stop.
    const again = await stopDeployment(await reqAsAdmin(), liveId, 'دوباره')
    expect(again.ok).toBe(true)
    expect((await row(liveId)).status).toBe('stopped')
  })

  it('a Coolify outage does not block the suspension; the row says so and a retry works', async () => {
    const liveId = await deployToLive('edge')
    net.stopFails = true

    await updateSite({ status: 'suspended' })

    expect((await site()).status).toBe('suspended')
    const stopped = await row(liveId)
    expect(stopped.status).toBe('stopped')
    expect(String(stopped.lastError)).toContain('Coolify')

    net.stopFails = false
    const retry = await stopDeployment(await reqAsAdmin(), liveId, 'تلاش دوباره')
    expect(retry.applicationStopped).toBe(true)
  })

  it('hands the domain back to the built-in renderer, which answers with the holding page', async () => {
    await deployToLive('edge')
    await updateSite({ status: 'suspended' })

    // No theme route for the host, so Caddy sends it to web:3000; there the site still
    // resolves (a holding page, not a 404) and is not `serving` (`getSiteContext`).
    expect((await bodyOf(await routingTableEndpoint.handler!(await reqAsAdmin()))).routes).toEqual(
      [],
    )
    const resolved = await getSiteByHost(String(original.domain))
    expect(resolved?.id).toBe(siteId)
    expect(resolved?.status).toBe('suspended')
    expect((await site()).renderedBy).toBe('platform')
  })
})

// ---------------------------------------------------------------------------
// Primary domain changes
// ---------------------------------------------------------------------------

describe('a primary-domain change after a production deployment', () => {
  const newDomain = 'shop-moved.localhost'

  for (const mode of ['edge', 'direct'] as const) {
    it(`${mode}: reports needsRedeploy, drops the route, and a redeploy on the verified new domain clears it`, async () => {
      const liveId = await deployToLive(mode)
      expect((await getDeployment()).needsRedeploy).toBe(false)

      await updateSite({ domain: newDomain })
      expect((await site()).domainVerified).toBe(false)

      const status = await getDeployment()
      expect(status.needsRedeploy).toBe(true)
      expect(status.current.id).toBe(liveId)
      expect(status.current.attention).toBe(STALE_DOMAIN_MESSAGE)
      // The deployment ran fine; this is not a failure.
      expect(status.current.status).toBe('live')
      expect(
        (await bodyOf(await routingTableEndpoint.handler!(await reqAsAdmin()))).routes,
      ).toEqual([])

      // Not before the new domain is verified.
      const early = await siteDeploymentRedeployEndpoint.handler!(
        await reqAsAdmin({ ...withParams({ id: siteId }), ...withBody({}) }),
      )
      expect(early.status).toBe(409)

      await updateSite({ domainVerified: true })
      const res = await siteDeploymentRedeployEndpoint.handler!(
        await reqAsAdmin({ ...withParams({ id: siteId }), ...withBody({}) }),
      )
      expect(res.status).toBe(202)
      const { deployment } = await bodyOf(res)
      const req = await reqAsAdmin()
      await advanceDeployment(req, deployment)
      expect((await row(deployment)).domain).toBe(newDomain)
      expect(await settle(req, deployment)).toBe('live')

      const cleared = await getDeployment()
      expect(cleared.needsRedeploy).toBe(false)
      expect((await row(liveId)).status).toBe('stopped')
    })
  }

  it('refuses to promote a build made for the previous domain', async () => {
    const req = await reqAsAdmin()
    const created = await createDeployment({
      domainMode: 'edge',
      packageRef: packageId,
      req,
      site: await site(),
    })
    if (!created.ok) throw new Error(created.message)
    await advanceDeployment(req, created.deploymentId)
    expect((await row(created.deploymentId)).status).toBe('building')

    // The domain moves (and is re-verified) while the build runs.
    await updateSite({ domain: newDomain })
    await updateSite({ domainVerified: true })
    await setDeploymentStatus(req, created.deploymentId, 'verifying')

    const verified = await verifyDeployment(req, created.deploymentId)
    expect(verified.ok).toBe(false)
    expect(verified.message).toBe(STALE_DOMAIN_MESSAGE)
    expect((await row(created.deploymentId)).status).toBe('failed')
    expect((await site()).renderedBy).toBe('platform')
  })

  it('leaves a preview alone', async () => {
    const previewId = await deployToLive('preview')
    await updateSite({ domain: newDomain })
    const status = await getDeployment()
    expect(status.needsRedeploy).toBe(false)
    expect((await row(previewId)).status).toBe('live')
  })
})

// ---------------------------------------------------------------------------
// The map file
// ---------------------------------------------------------------------------

describe('theme-routes.caddy regeneration', () => {
  let dir = ''
  let file = ''

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'theme-routes-'))
    file = join(dir, 'theme-routes.caddy')
    writeFileSync(file, 'map {host} {theme_upstream} {\n\tdefault ""\n}\n')
    process.env.THEME_ROUTES_FILE = file
  })

  afterAll(() => {
    if (dir) rmSync(dir, { force: true, recursive: true })
  })

  it('is requested when an edge deployment goes live and when it stops', async () => {
    const liveId = await deployToLive('edge')
    expect(themeRoutesRegenerationPending()).toBe(true)
    const written = await flushThemeRoutesRegeneration()
    expect(written).toMatchObject({ count: 1, outcome: 'written' })

    const preview = String((await row(liveId)).previewDomain)
    expect(readFileSync(file, 'utf8')).toContain(`\t${String(original.domain)} ${preview}`)

    await stopDeployment(await reqAsAdmin(), liveId, 'توقف دستی')
    expect(themeRoutesRegenerationPending()).toBe(true)
    await flushThemeRoutesRegeneration()
    expect(readFileSync(file, 'utf8')).not.toContain(String(original.domain))
  })

  it('is requested by suspension and by a domain change', async () => {
    await deployToLive('edge')
    await flushThemeRoutesRegeneration()

    await updateSite({ domain: 'shop-moved.localhost' })
    expect(themeRoutesRegenerationPending()).toBe(true)
    await flushThemeRoutesRegeneration()
    expect(readFileSync(file, 'utf8')).not.toContain(String(original.domain))
  })

  it('is not requested for transitions that cannot change the map', async () => {
    const previewId = await deployToLive('preview')
    expect(themeRoutesRegenerationPending()).toBe(false)
    await stopDeployment(await reqAsAdmin(), previewId, 'توقف')
    expect(themeRoutesRegenerationPending()).toBe(false)
    // An unrelated edit to a site with no deployed theme.
    await updateSite({ name: String(original.name) })
    expect(themeRoutesRegenerationPending()).toBe(false)
  })

  it('a failed regeneration fails nothing and leaves the previous map in place', async () => {
    process.env.THEME_ROUTES_FILE = join(dir, 'missing-directory', 'theme-routes.caddy')
    const liveId = await deployToLive('edge')
    const result = await flushThemeRoutesRegeneration()
    expect(result).toBeNull()
    expect((await row(liveId)).status).toBe('live')
    expect(readFileSync(file, 'utf8')).toBe('map {host} {theme_upstream} {\n\tdefault ""\n}\n')
  })

  it('does nothing at all when this process does not own the map', async () => {
    delete process.env.THEME_ROUTES_FILE
    await deployToLive('edge')
    expect(themeRoutesRegenerationPending()).toBe(false)
  })
})

describe('changing the theme on a production domain', () => {
  const domainOf = (uuid: string): string[] =>
    String(net.apps.find((app) => app.uuid === uuid)?.fqdn ?? '')
      .split(',')
      .filter(Boolean)

  /** A second theme for the same site — what an operator switches to and back from. */
  const switchPackage = async (): Promise<string> => {
    const { docs } = await payload.find({
      collection: 'theme-packages',
      depth: 0,
      limit: 1,
      overrideAccess: true,
      where: { key: { equals: 'lifecycle-theme-switch' } },
    })
    if (docs[0]) return String(docs[0].id)
    const created = await payload.create({
      collection: 'theme-packages',
      data: {
        buildPack: 'nixpacks',
        contractVersion: 1,
        defaultRef: 'main',
        defaultTarget: targetId,
        envSchema: [],
        healthCheckPath: '/health',
        key: 'lifecycle-theme-switch',
        manifest: rawManifest({ key: 'lifecycle-theme-switch', name: 'Lifecycle Switch' }),
        manifestSyncedAt: new Date().toISOString(),
        name: 'پوستهٔ جایگزین',
        port: 3000,
        provider: 'github',
        proxiesApi: true,
        repository: 'hamidnoshady/lifecycle-theme-switch',
        siteTypes: ['business', 'portfolio', 'store'],
        status: 'published',
        syncedCommitSha: SHA_MAIN,
        visibility: 'public',
      },
      overrideAccess: true,
    })
    return String(created.id)
  }

  const deployDirect = async (pkg: string): Promise<string> => {
    const created = await createDeployment({
      domainMode: 'direct',
      packageRef: pkg,
      req: await reqAsAdmin(),
      site: await site(),
    })
    if (!created.ok) throw new Error(created.message)
    return created.deploymentId
  }

  const indexOf = (method: string, pattern: RegExp, from = 0): number =>
    net.calls.findIndex((call, i) => i >= from && call.method === method && pattern.test(call.url))

  it('moves the domain to the new theme only once it is healthy, then back again', async () => {
    const domain = `https://${String(original.domain)}`
    const firstId = await deployToLive('direct')
    const firstApp = String((await row(firstId)).appUuid)
    expect(domainOf(firstApp)).toContain(domain)

    const secondId = await deployDirect(await switchPackage())
    expect(await settle(await reqAsAdmin(), secondId)).toBe('live')
    const second = await row(secondId)
    const secondApp = String(second.appUuid)

    // Created on its own hostname only: Coolify refuses a hostname two apps claim.
    const createdWith = callsTo('POST', /\/applications\/public$/).at(-1)?.body?.domains
    expect(String(createdWith)).toBe(`https://${String(second.previewDomain)}`)

    expect(domainOf(secondApp)).toContain(domain)
    expect(domainOf(firstApp)).not.toContain(domain)
    // The old theme keeps its own hostname, so it can be switched back to later.
    expect(domainOf(firstApp)).toContain(`https://${String((await row(firstId)).previewDomain)}`)

    // No gap: the old app is stopped only after the new one was restarted onto the domain.
    const released = net.calls.findIndex(
      (call) =>
        call.method === 'PATCH' &&
        call.url.endsWith(`/applications/${firstApp}`) &&
        !String(call.body?.domains ?? domain).includes(domain),
    )
    const restarted = indexOf('POST', new RegExp(`/applications/${secondApp}/restart$`))
    const stopped = indexOf('POST', new RegExp(`/applications/${firstApp}/stop$`))
    expect(released).toBeGreaterThan(-1)
    expect(restarted).toBeGreaterThan(released)
    expect(stopped).toBeGreaterThan(restarted)

    expect((await row(firstId)).status).toBe('stopped')
    expect((await site()).activeDeployment).toBe(secondId)
    expect(net.calls.filter((call) => call.method === 'DELETE')).toHaveLength(0)

    // And back: the first theme's application is reused, not rebuilt from scratch.
    const backId = await deployDirect(packageId)
    expect(await settle(await reqAsAdmin(), backId)).toBe('live')
    expect(String((await row(backId)).appUuid)).toBe(firstApp)
    expect(domainOf(firstApp)).toContain(domain)
    expect(domainOf(secondApp)).not.toContain(domain)
    expect(callsTo('POST', /\/applications\/public$/)).toHaveLength(2)
    expect((await row(secondId)).status).toBe('stopped')
    expect((await site()).activeDeployment).toBe(backId)
  })

  it('gives the domain back when the new theme fails after the cut-over', async () => {
    const domain = `https://${String(original.domain)}`
    const firstId = await deployToLive('direct')
    const firstApp = String((await row(firstId)).appUuid)

    const req = await reqAsAdmin()
    const secondId = await deployDirect(await switchPackage())
    await advanceDeployment(req, secondId) // queued → building
    await advanceDeployment(req, secondId) // healthy → domain moved → building (restart)
    const moving = await row(secondId)
    expect(moving.status).toBe('building')
    expect(domainOf(String(moving.appUuid))).toContain(domain)

    net.buildStatus = 'failed'
    expect(await settle(req, secondId)).toBe('failed')

    expect(domainOf(firstApp)).toContain(domain)
    expect(domainOf(String(moving.appUuid))).not.toContain(domain)
    expect(callsTo('POST', new RegExp(`/applications/${String(moving.appUuid)}/stop$`))).toHaveLength(1)
    expect(callsTo('POST', new RegExp(`/applications/${firstApp}/stop$`))).toHaveLength(0)
    expect((await row(firstId)).status).toBe('live')
    expect((await site()).activeDeployment).toBe(firstId)
  })

  it('never takes the domain from an application that is not this site\'s', async () => {
    const domain = `https://${String(original.domain)}`
    net.apps.push({ fqdn: domain, name: 'someone-else', uuid: 'foreign-1' })

    const id = await deployDirect(packageId)
    expect(await settle(await reqAsAdmin(), id)).toBe('failed')
    expect(String((await row(id)).lastError)).toContain('someone-else')
    expect(domainOf('foreign-1')).toEqual([domain])
    expect(callsTo('POST', /\/restart$/)).toHaveLength(0)
  })
})
