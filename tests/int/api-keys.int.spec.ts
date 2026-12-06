// @vitest-environment node
//
// jose's JWT bits aren't in play here, but `createLocalReq({ user })` builds a
// real session the same way `provisioning.int.spec.ts` does, and that spec
// documents the jsdom/jose incompatibility for the whole suite to share.
import { randomUUID } from 'node:crypto'

import type { Payload, PayloadRequest } from 'payload'

import { createLocalReq, getPayload } from 'payload'
import sharp from 'sharp'
import { beforeAll, describe, expect, it, vi } from 'vitest'

import type { User } from '@/payload-types'
import config from '@/payload.config'
import { cmsTypedUser } from './cmsUser'
import { requestApiKey } from '@/access/siteApiKey'
import { issueApiKeyEndpoint, listApiKeysEndpoint, revokeApiKeyEndpoint } from '@/endpoints/apiKeys'
import { updateSiteDomain } from '@/endpoints/updateSiteDomain'
import { idOf } from '@/lib/ids'
import { richText } from '@/provisioning/richText'

/**
 * docs/history/WAVE-9.md §9.4 — the credential a headless client (the cafe-restaurant-pos POS)
 * authenticates with from a non-customer origin. Run `pnpm seed` first.
 */
let payload: Payload

const siteId = { acme: '', studio: '' }

const userByEmail = async (email: string): Promise<User> => {
  const { docs } = await payload.find({ collection: 'users', depth: 0, limit: 1, where: { email: { equals: email } } })
  if (!docs[0]) throw new Error(`User ${email} missing — run \`pnpm seed\``)
  return docs[0]
}

const reqAsAdmin = async (): Promise<PayloadRequest> => {
  const admin = await userByEmail('admin@bizamiz.test')
  expect(admin.role).toBe('platformAdmin')
  return createLocalReq({ user: cmsTypedUser(admin) }, payload)
}

/**
 * A request carrying a bearer key. `host` mirrors the real client
 * (`cafe-restaurant-pos`'s `src/lib/cms/client.ts` forwards the site's own
 * domain as `Host` on every call, key included) — pass one to test the
 * realistic shape, omit it to test the key alone (the platform-key checks
 * below, which have no site to name a `Host` for).
 */
const reqWithKey = (key: string, host?: string): Promise<PayloadRequest> =>
  createLocalReq(
    {
      req: {
        headers: new Headers({ authorization: `Bearer ${key}`, ...(host ? { host } : {}) }),
      } as Partial<PayloadRequest>,
    },
    payload,
  )

/** An admin-session request whose body is `body` — for the JSON POST endpoints. */
const adminReqWithBody = async (body: unknown): Promise<PayloadRequest> => {
  const admin = await reqAsAdmin()
  return createLocalReq(
    { req: { json: async () => body } as Partial<PayloadRequest>, user: admin.user ?? undefined },
    payload,
  )
}

/** A keyed request (see `reqWithKey`) whose body is `body` — for the JSON PATCH endpoints. */
const reqWithKeyAndBody = (key: string, body: unknown): Promise<PayloadRequest> =>
  createLocalReq(
    {
      req: {
        headers: new Headers({ authorization: `Bearer ${key}` }),
        json: async () => body,
      } as Partial<PayloadRequest>,
    },
    payload,
  )

const issueKey = async (input: { name: string; role: 'platform' | 'site'; siteId?: string }) => {
  const req = await adminReqWithBody(input)
  const response = await issueApiKeyEndpoint.handler(req)
  expect(response.status).toBe(201)
  return (await response.json()) as { id: string; key: string; prefix: string; role: string }
}

const read = <T = Record<string, unknown>>(req: PayloadRequest, collection: string, where?: Record<string, unknown>) =>
  (payload.find as (args: unknown) => Promise<{ docs: T[] }>)({
    collection,
    depth: 0,
    overrideAccess: false,
    pagination: false,
    req,
    where,
  }).then(({ docs }) => docs)

beforeAll(async () => {
  payload = await getPayload({ config: await config })

  const { docs } = await payload.find({ collection: 'sites', depth: 0, pagination: false })
  for (const site of docs as { domain: string; id: string }[]) {
    if (site.domain === 'acme.localhost') siteId.acme = site.id
    if (site.domain === 'studio.localhost') siteId.studio = site.id
  }
  expect(siteId.acme).toBeTruthy()
  expect(siteId.studio).toBeTruthy()
})

describe('issuing a key', () => {
  it('refuses anyone who is not a platform admin or a platform key', async () => {
    const acmeOwner = await userByEmail('acme@bizamiz.test')
    const req = await createLocalReq(
      {
        req: { json: async () => ({ name: 'x', role: 'site', siteId: siteId.acme }) } as Partial<PayloadRequest>,
        user: cmsTypedUser(acmeOwner),
      },
      payload,
    )

    const response = await issueApiKeyEndpoint.handler(req)
    expect(response.status).toBe(403)
  })

  it('refuses a direct create even for a platform admin — only the issuer can mint', async () => {
    // A key created through the collection's own create route (REST, GraphQL, the
    // admin form) is a credential nobody can ever read back: the mint happens in a
    // hook and only `/issue` hands the raw value out. `access.create` is therefore
    // `false` outright — and this is the Local-API half of that pin;
    // `tests/e2e/api-keys.e2e.spec.ts` holds the HTTP half.
    const req = await reqAsAdmin()

    await expect(
      payload.create({
        collection: 'api-keys',
        data: { name: 'must not exist', role: 'platform' },
        overrideAccess: false,
        req,
      }),
    ).rejects.toThrow()
  })

  it('mints a site key, returns the raw value once, and never stores it', async () => {
    const issued = await issueKey({ name: 'POS test key', role: 'site', siteId: siteId.acme })

    expect(issued.key).toMatch(/^eshobe_live_[0-9a-f]{40}$/)
    expect(issued.prefix).toBe(issued.key.slice(0, issued.prefix.length))

    const stored = await payload.findByID({ id: issued.id, collection: 'api-keys', depth: 0, overrideAccess: true, showHiddenFields: true })
    expect(JSON.stringify(stored)).not.toContain(issued.key)
  })
})

describe('a site key', () => {
  it('reads only its own site, drafts included, and cannot be widened to another', async () => {
    const issued = await issueKey({ name: 'read test', role: 'site', siteId: siteId.acme })

    // Draft an existing acme page — an anonymous host-scoped read would never
    // see it (`_status: published` is required there); a site key should,
    // being that site's own editor token.
    const { docs: acmePages } = await payload.find({
      collection: 'pages',
      depth: 0,
      limit: 1,
      overrideAccess: true,
      where: { and: [{ site: { equals: siteId.acme } }, { _status: { equals: 'published' } }] },
    })
    const page = acmePages[0]
    if (!page) throw new Error('acme.localhost has no published page — run `pnpm seed`')

    await payload.update({ id: page.id, collection: 'pages', data: { _status: 'draft' }, overrideAccess: true })

    try {
      // A realistic call: the client forwards the site's own domain as `Host`
      // alongside the key (`src/lib/cms/client.ts`).
      const req = await reqWithKey(issued.key, 'acme.localhost')
      const onOwnSite = await read(req, 'pages', { id: { equals: page.id } })
      expect(onOwnSite).toHaveLength(1)

      // A `where` that names a different site intersects with the key's own
      // site and yields nothing — the same "narrow, never widen" property
      // `src/access/siteRead.ts` documents for the host-scoped case.
      const widened = await read(req, 'pages', { site: { equals: siteId.studio } })
      expect(widened).toHaveLength(0)

      // Without the key at all (an anonymous visitor on the same host), the
      // draft is invisible — the key is what unlocked it, not the host alone.
      const anonymousReq = await createLocalReq(
        { req: { headers: new Headers({ host: 'acme.localhost' }) } as Partial<PayloadRequest> },
        payload,
      )
      const anonymously = await read(anonymousReq, 'pages', { id: { equals: page.id } })
      expect(anonymously).toHaveLength(0)
    } finally {
      await payload.update({ id: page.id, collection: 'pages', data: { _status: 'published' }, overrideAccess: true })
    }
  })

  it('creates a product on its own site and cannot be made to name a different one', async () => {
    const issued = await issueKey({ name: 'write test', role: 'site', siteId: siteId.acme })
    const req = await reqWithKey(issued.key)

    const created = await payload.create({
      collection: 'products',
      locale: 'fa',
      overrideAccess: false,
      req,
      // Attempting to name a different site is exactly what `forceApiKeySite`
      // (`src/access/siteApiKey.ts`) exists to ignore.
      data: {
        price: 1000,
        site: siteId.studio,
        slug: `api-key-product-${randomUUID()}`,
        title: 'محصول آزمایشی WAVE-9',
      } as never,
    })

    try {
      expect(idOf((created as { site: unknown }).site)).toBe(siteId.acme)
    } finally {
      await payload.delete({ id: created.id, collection: 'products', overrideAccess: true })
    }
  })

  it('uploads media into its own site and cannot edit another site\'s', async () => {
    // The POS's media library posts a featured image to `/api/media` with its site
    // key and no session. `create` used to be `authenticated` for every caller, so
    // the upload was refused with the same 403 an anonymous visitor gets — a key is
    // not a `users` session. `forceApiKeySite` then files the bytes under the site
    // the key names, never the `site` a client happened to send.
    const issued = await issueKey({ name: 'media write test', role: 'site', siteId: siteId.acme })
    const req = await reqWithKey(issued.key)

    const png = await sharp({
      create: { width: 4, height: 4, channels: 3, background: { r: 10, g: 110, b: 104 } },
    })
      .png()
      .toBuffer()

    const created = await payload.create({
      collection: 'media',
      locale: 'fa',
      overrideAccess: false,
      req,
      data: { alt: 'تصویر آزمایشی WAVE-9', site: siteId.studio } as never,
      file: {
        data: png,
        mimetype: 'image/png',
        name: `api-key-media-${randomUUID()}.png`,
        size: png.length,
      },
    })

    try {
      expect(idOf((created as { site: unknown }).site)).toBe(siteId.acme)

      // The real caller names no site at all (`/api/media` multipart carries only
      // the file): the create must still land on the key's own library.
      const fileOnly = await payload.create({
        collection: 'media',
        locale: 'fa',
        overrideAccess: false,
        req,
        data: {} as never,
        file: {
          data: png,
          mimetype: 'image/png',
          name: `api-key-media-bare-${randomUUID()}.png`,
          size: png.length,
        },
      })
      expect(idOf((fileOnly as { site: unknown }).site)).toBe(siteId.acme)
      await payload.delete({ id: fileOnly.id, collection: 'media', overrideAccess: true })

      const { docs: studioMedia } = await payload.find({
        collection: 'media',
        depth: 0,
        limit: 1,
        overrideAccess: true,
        where: { site: { equals: siteId.studio } },
      })
      if (studioMedia[0]) {
        await expect(
          payload.update({
            id: studioMedia[0].id,
            collection: 'media',
            overrideAccess: false,
            req,
            data: { alt: 'نباید نوشته شود' } as never,
          }),
        ).rejects.toThrow()
      }
    } finally {
      await payload.delete({ id: created.id, collection: 'media', overrideAccess: true })
    }
  })

  it('creates and updates a post on its own site, but never publishes it over the API', async () => {
    const issued = await issueKey({ name: 'post write test', role: 'site', siteId: siteId.acme })
    const req = await reqWithKey(issued.key)

    const created = await payload.create({
      collection: 'posts',
      locale: 'fa',
      overrideAccess: false,
      req,
      data: {
        content: richText([{ text: 'یک نوشتهٔ آزمایشی WAVE-9', type: 'paragraph' }]),
        site: siteId.studio, // forceApiKeySite must overwrite this to acme
        slug: `api-key-post-${randomUUID()}`,
        title: 'نوشتهٔ آزمایشی WAVE-9',
      } as never,
    })

    try {
      expect(idOf((created as { site: unknown }).site)).toBe(siteId.acme)
      expect(created._status).not.toBe('published')

      await expect(
        payload.create({
          collection: 'posts',
          locale: 'fa',
          overrideAccess: false,
          req,
          data: {
            _status: 'published',
            content: richText([{ text: 'x', type: 'paragraph' }]),
            slug: `api-key-post-${randomUUID()}`,
            title: 'نباید منتشر شود',
          } as never,
        }),
      ).rejects.toThrow()

      const updated = await payload.update({
        id: created.id,
        collection: 'posts',
        locale: 'fa',
        overrideAccess: false,
        req,
        data: { title: 'عنوان ویرایش‌شده' } as never,
      })
      expect((updated as { title: unknown }).title).toBe('عنوان ویرایش‌شده')

      await expect(
        payload.update({
          id: created.id,
          collection: 'posts',
          overrideAccess: false,
          req,
          data: { _status: 'published' } as never,
        }),
      ).rejects.toThrow()
    } finally {
      await payload.delete({ id: created.id, collection: 'posts', overrideAccess: true })
    }
  })

  it('scopes Host-only collections to its own site when called on the CMS\'s own host', async () => {
    // A deployed theme calls the CMS's public address with the key and no customer
    // `Host` — the proxy in front routes by `Host`. Categories, header, footer and media
    // are scoped by `scopedPublicRead`, which used to treat "key present, host names no
    // site" as unscoped and hand back every tenant's rows.
    const issued = await issueKey({ name: 'host-only test', role: 'site', siteId: siteId.acme })
    const req = await reqWithKey(issued.key, 'cms.example.test')

    for (const collection of ['categories', 'header', 'footer', 'media']) {
      const docs = await read<{ site: unknown }>(req, collection)
      const sites = new Set(docs.map((d) => (typeof d.site === 'object' ? (d.site as { id: string }).id : d.site)))
      expect([...sites], collection).toEqual(docs.length ? [siteId.acme] : [])
    }
    expect(await read(req, 'categories', { site: { equals: siteId.studio } })).toHaveLength(0)
  })

  it('reads only its own redirect rules for an external theme', async () => {
    const issued = await issueKey({ name: 'redirect read test', role: 'site', siteId: siteId.acme })
    const suffix = randomUUID()
    const ownFrom = `/legacy-own-${suffix}`
    const otherFrom = `/legacy-other-${suffix}`

    const own = await payload.create({
      collection: 'redirects',
      data: { from: ownFrom, site: siteId.acme, to: { type: 'custom', url: '/about' } },
      overrideAccess: true,
    })
    const other = await payload.create({
      collection: 'redirects',
      data: { from: otherFrom, site: siteId.studio, to: { type: 'custom', url: '/about' } },
      overrideAccess: true,
    })

    try {
      const req = await reqWithKey(issued.key, 'cms.example.test')
      expect(await read(req, 'redirects', { from: { equals: ownFrom } })).toHaveLength(1)
      expect(await read(req, 'redirects', { from: { equals: otherFrom } })).toHaveLength(0)
      expect(await read(req, 'redirects', { site: { equals: siteId.studio } })).toHaveLength(0)

      // The built-in renderer's Local-API exception must not turn the table
      // into an anonymous HTTP list on the customer's own host.
      const anonymousReq = await createLocalReq(
        { req: { headers: new Headers({ host: 'acme.localhost' }) } as Partial<PayloadRequest> },
        payload,
      )
      await expect(read(anonymousReq, 'redirects', { from: { equals: ownFrom } })).rejects.toThrow()
    } finally {
      await payload.delete({ id: own.id, collection: 'redirects', overrideAccess: true })
      await payload.delete({ id: other.id, collection: 'redirects', overrideAccess: true })
    }
  })

  it('cannot read or write a collection it holds no grant on', async () => {
    const issued = await issueKey({ name: 'sites test', role: 'site', siteId: siteId.acme })
    const req = await reqWithKey(issued.key)

    await expect(read(req, 'sites')).rejects.toThrow()
  })

  it('loses its elevated grant immediately once revoked', async () => {
    const issued = await issueKey({ name: 'revoke test', role: 'site', siteId: siteId.acme })

    const { docs: acmePages } = await payload.find({
      collection: 'pages',
      depth: 0,
      limit: 1,
      overrideAccess: true,
      where: { and: [{ site: { equals: siteId.acme } }, { _status: { equals: 'published' } }] },
    })
    const page = acmePages[0]
    if (!page) throw new Error('acme.localhost has no published page — run `pnpm seed`')
    await payload.update({ id: page.id, collection: 'pages', data: { _status: 'draft' }, overrideAccess: true })

    try {
      // While live, the key still unlocks the draft — proves the fixture and
      // the key actually agree before revocation is the thing under test.
      const before = await read(await reqWithKey(issued.key, 'acme.localhost'), 'pages', { id: { equals: page.id } })
      expect(before).toHaveLength(1)

      const revokeResponse = await revokeApiKeyEndpoint.handler(await adminReqWithBody({ id: issued.id }))
      expect(revokeResponse.status).toBe(200)

      // `apiKeyAware` no longer recognises the key, so the request falls back
      // to the ordinary anonymous, `Host`-scoped, published-only read — the
      // draft is invisible again, immediately, with no separate cache to bust.
      const after = await read(await reqWithKey(issued.key, 'acme.localhost'), 'pages', { id: { equals: page.id } })
      expect(after).toHaveLength(0)
    } finally {
      await payload.update({ id: page.id, collection: 'pages', data: { _status: 'published' }, overrideAccess: true })
    }
  })
})

describe('recording when a key was last used', () => {
  // A deployed theme proxies every image on a page through the CMS with its site key, so
  // one page view is a burst of parallel keyed requests. Each used to fire an un-awaited
  // `payload.update` on the key's row *with the visitor's own `req`*: the update opened
  // its transaction on that request, so the file lookup that followed ran inside it, and
  // every parallel image request queued on the same row lock while holding a pooled
  // connection. Ten images exhausted the pool and the rest timed out — broken images
  // "sometimes".
  it('never opens a transaction on the request it is resolving', async () => {
    const issued = await issueKey({ name: 'tx test', role: 'site', siteId: siteId.acme })
    const req = await reqWithKey(issued.key, 'acme.localhost')

    let sawTransaction = false
    const watch = setInterval(() => {
      if (req.transactionID) sawTransaction = true
    }, 1)
    try {
      expect((await requestApiKey(req))?.siteId).toBe(siteId.acme)
      for (let i = 0; i < 50; i++) {
        if (req.transactionID) sawTransaction = true
        await new Promise((resolve) => setTimeout(resolve, 5))
      }
    } finally {
      clearInterval(watch)
    }

    expect(sawTransaction).toBe(false)
  })

  it('writes lastUsedAt once for a burst of parallel requests, not once per request', async () => {
    const issued = await issueKey({ name: 'burst test', role: 'site', siteId: siteId.acme })
    const update = vi.spyOn(payload, 'update')
    try {
      const reqs = await Promise.all(Array.from({ length: 20 }, () => reqWithKey(issued.key, 'acme.localhost')))
      const resolved = await Promise.all(reqs.map((req) => requestApiKey(req)))
      expect(resolved.every((key) => key?.siteId === siteId.acme)).toBe(true)

      const writes = update.mock.calls.filter(([args]) => (args as { collection?: string }).collection === 'api-keys')
      expect(writes).toHaveLength(1)
    } finally {
      update.mockRestore()
    }

    await expect
      .poll(async () => (await payload.findByID({ id: issued.id, collection: 'api-keys', depth: 0, overrideAccess: true })).lastUsedAt)
      .toBeTruthy()
  })
})

describe('a site key changing its domain', () => {
  it('moves its own site, resets verification, and refuses a clash', async () => {
    const issued = await issueKey({ name: 'domain write test', role: 'site', siteId: siteId.acme })

    // Verified beforehand, so the reset below is actually observed.
    await payload.update({ id: siteId.acme, collection: 'sites', data: { domainVerified: true }, overrideAccess: true })

    // A domain already in use (studio's) must be refused, and must not touch
    // acme's row at all.
    const clashResponse = await updateSiteDomain.handler(await reqWithKeyAndBody(issued.key, { domain: 'studio.localhost' }))
    expect(clashResponse.status).toBe(409)
    const unchanged = await payload.findByID({ id: siteId.acme, collection: 'sites', depth: 0, overrideAccess: true })
    expect(unchanged.domain).toBe('acme.localhost')

    try {
      const response = await updateSiteDomain.handler(await reqWithKeyAndBody(issued.key, { domain: 'acme-new.localhost' }))
      expect(response.status).toBe(200)
      const body = (await response.json()) as { domain: string; domainVerified: boolean }
      expect(body.domain).toBe('acme-new.localhost')
      expect(body.domainVerified).toBe(false)

      const moved = await payload.findByID({ id: siteId.acme, collection: 'sites', depth: 0, overrideAccess: true })
      expect(moved.domain).toBe('acme-new.localhost')
      expect(moved.domainVerified).toBe(false)
    } finally {
      await payload.update({ id: siteId.acme, collection: 'sites', data: { domain: 'acme.localhost', domainVerified: true }, overrideAccess: true })
    }
  })

  it('refuses a platform key — domain is a site key operation only', async () => {
    const issued = await issueKey({ name: 'platform domain test', role: 'platform' })
    const response = await updateSiteDomain.handler(await reqWithKeyAndBody(issued.key, { domain: 'nope.localhost' }))
    expect(response.status).toBe(403)
  })
})

describe('a platform key', () => {
  it('lists every site but reads no content', async () => {
    const issued = await issueKey({ name: 'platform test', role: 'platform' })
    const req = await reqWithKey(issued.key)

    const sites = await read(req, 'sites')
    expect(sites.length).toBeGreaterThanOrEqual(2)

    await expect(read(req, 'pages')).rejects.toThrow()
    for (const collection of ['categories', 'header', 'footer', 'media']) {
      const onCmsHost = await reqWithKey(issued.key, 'cms.example.test')
      await expect(read(onCmsHost, collection), collection).rejects.toThrow()
    }
  })

  it('is listed back masked, never with the raw key', async () => {
    const issued = await issueKey({ name: 'list test', role: 'platform' })

    const listReq = await createLocalReq({ user: (await reqAsAdmin()).user ?? undefined }, payload)
    const response = await listApiKeysEndpoint.handler(listReq)
    const body = (await response.json()) as { docs: { id: string; prefix: string }[] }

    const row = body.docs.find((doc) => doc.id === issued.id)
    expect(row?.prefix).toBe(issued.prefix)
    expect(JSON.stringify(body)).not.toContain(issued.key)
  })
})
