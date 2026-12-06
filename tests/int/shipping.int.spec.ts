// @vitest-environment node
import type { Payload, PayloadRequest, TypedUser } from 'payload'

import { randomUUID } from 'node:crypto'

import { createLocalReq, getPayload } from 'payload'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import type { Order, Product, ShippingMethod, Site } from '@/payload-types'

import config from '@/payload.config'
import { issueApiKeyEndpoint } from '@/endpoints/apiKeys'
import { startCheckout } from '@/endpoints/checkout'
import { shippingQuote } from '@/endpoints/shipping'
import { resetRateLimits } from '@/lib/rate-limit'
import {
  priceShippingMethod,
  quoteShippingMethods,
  resolveShippingDestination,
} from '@/lib/shipping'
import { signShippingQuote, verifyShippingQuote } from '@/lib/shipping-quote'
import { siteFromRequest } from '@/lib/site-query'
import { cmsTypedUser } from './cmsUser'

/**
 * Retail shipping — calculator, signed quotes, owner writes, checkout and
 * idempotency.
 *
 * Deliberately self-contained: it creates its own store site and catalogue instead of
 * depending on `pnpm seed`, so the suite also runs on a fresh CI database. The one
 * fixture it must create first is a platform admin, because `Users.beforeChange`
 * promotes the first account in an empty database.
 */
let payload: Payload
let site: Site
let otherSite: Site
let product: Product
let method: ShippingMethod
let alwaysFree: ShippingMethod
let otherMethod: ShippingMethod
let editor: TypedUser
let outsider: TypedUser
let adminUser: TypedUser
const suffix = randomUUID().slice(0, 8)
const createdOrderIds: string[] = []

const request = async ({
  body,
  host,
  key,
  method: httpMethod = 'POST',
  path,
  user,
}: {
  body?: unknown
  host?: string
  key?: string
  method?: 'GET' | 'POST'
  path: string
  user?: TypedUser
}): Promise<PayloadRequest> => {
  const text = body === undefined ? '' : JSON.stringify(body)

  return createLocalReq(
    {
      req: {
        body,
        headers: new Headers({
          ...(key ? { authorization: `Bearer ${key}` } : {}),
          'content-length': String(text.length),
          'content-type': 'application/json',
          ...(host ? { host } : {}),
        }),
        method: httpMethod,
        text: () => Promise.resolve(text),
        url: `http://${host ?? 'localhost'}${path}`,
      } as Partial<PayloadRequest>,
      user,
    },
    payload,
  )
}

const createSite = async (name: string, domain: string): Promise<Site> =>
  (await payload.create({
    collection: 'sites',
    data: {
      availableLocales: ['fa', 'en'],
      defaultLocale: 'fa',
      domain,
      name,
      slug: domain.replace(/[^a-z0-9]+/gi, '-'),
      status: 'active',
      type: 'store',
    },
    overrideAccess: true,
  })) as Site

const createStore = async (target: Site) =>
  payload.create({
    collection: 'store',
    data: {
      currency: 'IRT',
      paymentProvider: 'bank',
      shipping: { enabled: false },
      site: target.id,
    },
    overrideAccess: true,
  })

const bodyOf = async (response: Response): Promise<Record<string, unknown>> =>
  (await response.json()) as Record<string, unknown>

/** Payload wraps a hook's field errors in `ValidationError.data.errors`. */
const expectFieldError = async (promise: Promise<unknown>, pattern: RegExp): Promise<void> => {
  try {
    await promise
    throw new Error(`expected a validation failure matching ${pattern}`)
  } catch (error) {
    const messages = (
      (error as { data?: { errors?: { message?: string }[] } }).data?.errors ?? []
    )
      .map((entry) => entry.message ?? '')
      .join(' ')
    expect(messages).toMatch(pattern)
  }
}

beforeAll(async () => {
  payload = await getPayload({ config: await config })

  // First user in a fresh database: the platform admin the tenant users must follow.
  adminUser = cmsTypedUser(
    (await payload.create({
      collection: 'users',
      data: { email: `ship-admin-${suffix}@bizamiz.test`, password: 'test', role: 'platformAdmin' },
    })) as never,
  )

  site = await createSite('فروشگاه آزمایشی ارسال', `shipping-${suffix}.localhost`)
  otherSite = await createSite('فروشگاه دیگر', `shipping-other-${suffix}.localhost`)
  await createStore(site)
  await createStore(otherSite)

  product = (await payload.create({
    collection: 'products',
    data: {
      _status: 'published',
      price: 500000,
      site: site.id,
      slug: `shipping-product-${suffix}`,
      title: 'محصول آزمایشی ارسال',
    },
    overrideAccess: true,
  })) as Product

  method = (await payload.create({
    collection: 'shipping-methods',
    data: {
      availabilityMode: 'all',
      freeShippingPolicy: 'threshold',
      freeShippingThreshold: 2000000,
      name: 'پست پیشتاز',
      packagingFee: 30000,
      shippingFee: 80000,
      site: site.id,
      waivePackagingWhenFree: false,
    },
    overrideAccess: true,
  })) as ShippingMethod

  alwaysFree = (await payload.create({
    collection: 'shipping-methods',
    data: {
      availabilityMode: 'selected',
      destinations: [{ cityId: 'te-10', provinceId: 'te' }],
      freeShippingPolicy: 'always',
      name: 'پیک تهران',
      packagingFee: 0,
      shippingFee: 999999,
      site: site.id,
    },
    overrideAccess: true,
  })) as ShippingMethod

  otherMethod = (await payload.create({
    collection: 'shipping-methods',
    data: {
      availabilityMode: 'all',
      freeShippingPolicy: 'fixed',
      name: 'روش سایت دیگر',
      shippingFee: 10000,
      site: otherSite.id,
    },
    overrideAccess: true,
  })) as ShippingMethod

  editor = cmsTypedUser(
    (await payload.create({
      collection: 'users',
      data: {
        email: `ship-editor-${suffix}@bizamiz.test`,
        name: 'ویرایشگر فروشگاه',
        password: 'test',
        role: 'user',
        tenants: [{ role: 'editor', tenant: site.id }],
      },
    })) as never,
  )
  outsider = cmsTypedUser(
    (await payload.create({
      collection: 'users',
      data: {
        email: `ship-outsider-${suffix}@bizamiz.test`,
        name: 'کاربر سایت دیگر',
        password: 'test',
        role: 'user',
        tenants: [{ role: 'editor', tenant: otherSite.id }],
      },
    })) as never,
  )
}, 180_000)

afterAll(async () => {
  if (!site?.id || !otherSite?.id) return

  if (createdOrderIds.length) {
    await payload.delete({
      collection: 'orders',
      overrideAccess: true,
      where: { id: { in: createdOrderIds } },
    })
  }
  // Leave the shared CI database as we found it: other suites assert exact site and
  // collection counts, and an extra store site would read as a regression there.
  // Disable shipping first: the trigger intentionally refuses to delete an active
  // method while the shop is still shipping.
  await payload.update({
    collection: 'store',
    data: { shipping: { enabled: false } },
    overrideAccess: true,
    where: { site: { in: [site.id, otherSite.id] } },
  })
  await payload.delete({
    collection: 'shipping-methods',
    overrideAccess: true,
    where: { site: { in: [site.id, otherSite.id] } },
  })
  await payload.delete({ collection: 'store', overrideAccess: true, where: { site: { in: [site.id, otherSite.id] } } })
  await payload.delete({ collection: 'products', overrideAccess: true, where: { site: { in: [site.id, otherSite.id] } } })
  await payload.delete({
    collection: 'users',
    overrideAccess: true,
    where: { email: { like: `ship-` } },
  })
  await payload.delete({ collection: 'sites', overrideAccess: true, where: { id: { in: [site.id, otherSite.id] } } })
})

beforeEach(() => {
  resetRateLimits()
})

describe('shipping calculator', () => {
  const fixed = {
    active: true,
    availabilityMode: 'all' as const,
    currency: 'IRT',
    freeShippingPolicy: 'fixed' as const,
    id: 'fixed',
    name: 'ثابت',
    packagingFee: 30000,
    shippingFee: 80000,
  }

  it('charges each amount once and keeps the smallest currency unit exact', () => {
    const quote = priceShippingMethod({ merchandiseSubtotal: 1000000, method: fixed })
    expect(quote).not.toBeNull()
    expect(quote!.shippingFee).toBe(80000)
    expect(quote!.packagingFee).toBe(30000)
    expect(quote!.total).toBe(110000)
    expect(quote!.freeShippingApplied).toBe(false)
  })

  it('applies an inclusive threshold after discounts, before shipping', () => {
    const threshold = {
      ...fixed,
      freeShippingPolicy: 'threshold' as const,
      freeShippingThreshold: 2000000,
    }

    const below = priceShippingMethod({ merchandiseSubtotal: 1999999, method: threshold })
    expect(below!.shippingFee).toBe(80000)
    expect(below!.remainingToFree).toBe(1)

    const at = priceShippingMethod({ merchandiseSubtotal: 2000000, method: threshold })
    expect(at!.shippingFee).toBe(0)
    expect(at!.freeShippingApplied).toBe(true)
    expect(at!.remainingToFree).toBe(0)
    expect(at!.packagingFee).toBe(30000)

    const above = priceShippingMethod({ merchandiseSubtotal: 2000001, method: threshold })
    expect(above!.shippingFee).toBe(0)
  })

  it('waives packaging only when the method says so and shipping is free', () => {
    const waived = priceShippingMethod({
      merchandiseSubtotal: 2000000,
      method: {
        ...fixed,
        freeShippingPolicy: 'threshold',
        freeShippingThreshold: 2000000,
        waivePackagingWhenFree: true,
      },
    })
    expect(waived!.shippingFee).toBe(0)
    expect(waived!.packagingFee).toBe(0)
    expect(waived!.packagingWaived).toBe(true)

    const kept = priceShippingMethod({
      merchandiseSubtotal: 2000000,
      method: {
        ...fixed,
        freeShippingPolicy: 'threshold',
        freeShippingThreshold: 2000000,
        waivePackagingWhenFree: false,
      },
    })
    expect(kept!.packagingFee).toBe(30000)
    expect(kept!.packagingWaived).toBe(false)
  })

  it('makes an always-free method free without touching packaging', () => {
    const quote = priceShippingMethod({
      merchandiseSubtotal: 1,
      method: { ...fixed, freeShippingPolicy: 'always' },
    })
    expect(quote!.shippingFee).toBe(0)
    expect(quote!.packagingFee).toBe(30000)
  })

  it('matches all, province and city destinations and explains an invalid pair', () => {
    const destination = resolveShippingDestination({ cityId: 'te-10', provinceId: 'te' })
    expect(destination.ok).toBe(true)

    const all = quoteShippingMethods({
      currency: 'IRT',
      destination: destination.ok ? destination.destination : (null as never),
      merchandiseSubtotal: 100000,
      methods: [
        fixed,
        { ...fixed, id: 'tehran', availabilityMode: 'selected', destinations: [{ provinceId: 'te' }] },
        { ...fixed, id: 'tehran-city', availabilityMode: 'selected', destinations: [{ cityId: 'te-10', provinceId: 'te' }] },
        { ...fixed, id: 'isfahan', availabilityMode: 'selected', destinations: [{ provinceId: 'is' }] },
      ],
    })
    expect(all.eligible.map((row) => row.methodId)).toEqual(['fixed', 'tehran', 'tehran-city'])

    const inIsfahan = resolveShippingDestination({ cityId: 'is-6', provinceId: 'is' })
    const there = quoteShippingMethods({
      currency: 'IRT',
      destination: inIsfahan.ok ? inIsfahan.destination : (null as never),
      merchandiseSubtotal: 100000,
      methods: [
        { ...fixed, id: 'tehran', availabilityMode: 'selected', destinations: [{ provinceId: 'te' }] },
        { ...fixed, id: 'isfahan', availabilityMode: 'selected', destinations: [{ provinceId: 'is' }] },
      ],
    })
    expect(there.eligible.map((row) => row.methodId)).toEqual(['isfahan'])

    expect(resolveShippingDestination({ cityId: 'is-6', provinceId: 'te' })).toEqual({
      error: 'invalid_city_province_pair',
      ok: false,
    })
    expect(resolveShippingDestination({ provinceId: 'te' }).ok).toBe(true)
  })

  it('excludes a method whose stored currency no longer matches the shop', () => {
    const destination = resolveShippingDestination({ provinceId: 'te' })
    const result = quoteShippingMethods({
      currency: 'IRT',
      destination: destination.ok ? destination.destination : (null as never),
      merchandiseSubtotal: 100000,
      methods: [{ ...fixed, currency: 'IRR' }],
    })
    expect(result.eligible).toHaveLength(0)
    expect(result.rejected[0]?.reason).toBe('currency_mismatch')
  })
})

describe('signed shipping quotes', () => {
  it('round-trips and rejects tampering or expiry', () => {
    const signed = signShippingQuote({
      cartFingerprint: 'cart',
      cityId: 'te-10',
      currency: 'IRT',
      discountTotal: 0,
      merchandiseSubtotal: 2000000,
      methodId: 'method',
      packagingFee: 30000,
      provinceId: 'te',
      shippingFee: 0,
      siteId: 'site',
      subtotal: 2000000,
      total: 30000,
    })
    const verified = verifyShippingQuote(signed.reference)
    expect(verified?.methodId).toBe('method')
    expect(verified?.shippingFee).toBe(0)

    const [body, signature] = signed.reference.split('.')
    const tampered = `${body}.${signature!.slice(0, -1)}x`
    expect(verifyShippingQuote(tampered)).toBeNull()

    const expired = signShippingQuote({
      cartFingerprint: 'cart',
      cityId: 'te-10',
      currency: 'IRT',
      discountTotal: 0,
      merchandiseSubtotal: 1,
      methodId: 'method',
      packagingFee: 0,
      provinceId: 'te',
      shippingFee: 0,
      siteId: 'site',
      subtotal: 1,
      total: 0,
      ttlMs: -1,
    })
    expect(verifyShippingQuote(expired.reference)).toBeNull()
  })
})

describe('owner writes', () => {
  it('starts every new method inactive', () => {
    expect(method.active).toBe(false)
    expect(alwaysFree.active).toBe(false)
  })

  it('enables shipping only after an active method exists', async () => {
    await expectFieldError(
      payload.update({
        collection: 'store',
        data: { shipping: { enabled: true } },
        id: (await payload.find({ collection: 'store', where: { site: { equals: site.id } }, overrideAccess: true })).docs[0]!.id,
        overrideAccess: true,
      }),
      /روش ارسال فعال/,
    )

    await payload.update({
      collection: 'shipping-methods',
      data: { active: true },
      id: method.id,
      overrideAccess: true,
    })

    await payload.update({
      collection: 'store',
      data: { shipping: { enabled: true } },
      id: (await payload.find({ collection: 'store', where: { site: { equals: site.id } }, overrideAccess: true })).docs[0]!.id,
      overrideAccess: true,
    })
  })

  it('refuses to deactivate the last active method while shipping is enabled', async () => {
    await expectFieldError(
      payload.update({
        collection: 'shipping-methods',
        data: { active: false },
        id: method.id,
        overrideAccess: true,
      }),
      /آخرین روش ارسال/,
    )
  })

  it('activates a second, city-scoped method once there is already an active one', async () => {
    await payload.update({
      collection: 'shipping-methods',
      data: { active: true },
      id: alwaysFree.id,
      overrideAccess: true,
    })
    const refreshed = await payload.findByID({
      collection: 'shipping-methods',
      id: alwaysFree.id,
      overrideAccess: true,
    })
    expect((refreshed as ShippingMethod).active).toBe(true)
  })

  it('scopes reads to the member site and hides the other site’s rows', async () => {
    const own = await payload.find({
      collection: 'shipping-methods',
      overrideAccess: false,
      user: editor,
      where: { site: { equals: site.id } },
    })
    expect(own.docs.some((row) => String(row.id) === String(method.id))).toBe(true)

    const foreign = await payload.find({
      collection: 'shipping-methods',
      overrideAccess: false,
      user: editor,
      where: { site: { equals: otherSite.id } },
    })
    expect(foreign.docs).toHaveLength(0)

    const byId = await payload.findByID({
      collection: 'shipping-methods',
      disableErrors: true,
      id: otherMethod.id,
      overrideAccess: false,
      user: editor,
    })
    expect(byId).toBeNull()

    const outsiderRead = await payload.find({
      collection: 'shipping-methods',
      overrideAccess: false,
      user: outsider,
      where: { site: { equals: site.id } },
    })
    expect(outsiderRead.docs).toHaveLength(0)
  })
})

describe('quote endpoint and checkout', () => {
  let quoteReference = ''
  let quoteTotal = 0
  let orderId = ''

  it('resolves the tenant from a site key when there is no Host header', async () => {
    const keyReq = await createLocalReq(
      {
        req: {
          json: async () => ({ name: 'shipping test', role: 'site', siteId: site.id }),
        } as Partial<PayloadRequest>,
        user: adminUser,
      },
      payload,
    )
    const keyResponse = await issueApiKeyEndpoint.handler(keyReq)
    expect(keyResponse.status).toBe(201)
    const key = (await keyResponse.json()) as { key: string }
    expect(key.key).toBeTruthy()

    const response = await shippingQuote(
      await request({
        body: {
          cityId: 'te-10',
          items: [{ product: product.id, quantity: 1 }],
          provinceId: 'te',
        },
        key: key.key,
        path: '/api/checkout/shipping-quote',
      }),
    )
    expect(response.status).toBe(200)
    const body = await bodyOf(response)
    expect(body.ok).toBe(true)
    const methods = body.methods as Array<Record<string, unknown>>
    expect(methods.length).toBeGreaterThan(0)

    // The same key must also create the order: a deployed theme proxies checkout
    // with the key and no customer Host, and that is the real storefront path.
    const checkout = await startCheckout(
      await request({
        body: {
          items: [{ product: product.id, quantity: 1 }],
          name: 'علی رضایی',
          phone: '09121234567',
          retailCheckoutId: `retail-key-${suffix}`,
          shippingAddress: { address1: 'خیابان ولیعصر', cityId: 'te-10', provinceId: 'te' },
          shippingMethodId: methods[0]!.methodId,
          shippingQuote: methods[0]!.quoteReference,
        },
        key: key.key,
        path: '/api/checkout',
      }),
    )
    expect(checkout.status).toBe(200)
    const checkoutBody = await bodyOf(checkout)
    const match = String(checkoutBody.confirmationUrl ?? '').match(/checkout\/([^?]+)/)
    expect(match?.[1]).toBeTruthy()
    createdOrderIds.push(String(match![1]))
  })

  it('quotes every eligible method without creating an order or using stock', async () => {
    const before = await payload.count({ collection: 'orders', overrideAccess: true })
    const response = await shippingQuote(
      await request({
        body: {
          cityId: 'te-10',
          items: [{ product: product.id, quantity: 1 }],
          provinceId: 'te',
        },
        host: site.domain,
        path: '/api/checkout/shipping-quote',
      }),
    )
    expect(response.status).toBe(200)
    const body = await bodyOf(response)
    expect(body.ok).toBe(true)
    expect(body.shippingEnabled).toBe(true)
    const methods = body.methods as Array<Record<string, unknown>>
    expect(methods).toHaveLength(2)
    const post = methods.find((row) => row.methodId === String(method.id))!
    const courier = methods.find((row) => row.methodId === String(alwaysFree.id))!
    expect(post.shippingFee).toBe(80000)
    expect(post.packagingFee).toBe(30000)
    expect(post.total).toBe(110000)
    expect(courier.shippingFee).toBe(0)
    expect(courier.total).toBe(0)

    quoteReference = String(post.quoteReference)
    quoteTotal = Number(post.total)
    const verified = verifyShippingQuote(quoteReference)
    expect(verified?.methodId).toBe(String(method.id))

    const after = await payload.count({ collection: 'orders', overrideAccess: true })
    expect(after.totalDocs).toBe(before.totalDocs)
  })

  it('quotes the city-scoped method only for its own city and applies the threshold', async () => {
    const isfahan = await shippingQuote(
      await request({
        body: {
          cityId: 'is-6',
          items: [{ product: product.id, quantity: 1 }],
          provinceId: 'is',
        },
        host: site.domain,
        path: '/api/checkout/shipping-quote',
      }),
    )
    const isfahanBody = await bodyOf(isfahan)
    const isfahanMethods = isfahanBody.methods as Array<Record<string, unknown>>
    expect(isfahanMethods).toHaveLength(1)
    expect(isfahanMethods[0]!.methodId).toBe(String(method.id))

    const atThreshold = await shippingQuote(
      await request({
        body: {
          cityId: 'te-10',
          items: [{ product: product.id, quantity: 4 }],
          provinceId: 'te',
        },
        host: site.domain,
        path: '/api/checkout/shipping-quote',
      }),
    )
    const thresholdBody = await bodyOf(atThreshold)
    const thresholdMethods = thresholdBody.methods as Array<Record<string, unknown>>
    const post = thresholdMethods.find((row) => row.methodId === String(method.id))!
    expect(post.shippingFee).toBe(0)
    expect(post.freeShippingApplied).toBe(true)
    expect(post.packagingFee).toBe(30000)
    expect(post.remainingToFree).toBe(0)
  })

  it('creates one shipping order and stores the method snapshot, fee and total', async () => {
    const body = {
      items: [{ product: product.id, quantity: 1 }],
      name: 'علی رضایی',
      phone: '09121234567',
      retailCheckoutId: `retail-${suffix}-1`,
      shippingAddress: { address1: 'خیابان ولیعصر، پلاک ۱۲', cityId: 'te-10', provinceId: 'te' },
      shippingMethodId: String(method.id),
      shippingQuote: quoteReference,
    }
    const response = await startCheckout(
      await request({ body, host: site.domain, path: '/api/checkout' }),
    )
    expect(response.status).toBe(200)
    const result = await bodyOf(response)
    const match = String(result.confirmationUrl ?? '').match(/checkout\/([^?]+)/)
    expect(match?.[1]).toBeTruthy()
    orderId = String(match![1])
    createdOrderIds.push(orderId)

    const order = (await payload.findByID({
      collection: 'orders',
      id: orderId,
      overrideAccess: true,
    })) as Order

    expect(order.shippingTotal).toBe(80000)
    expect(order.shippingLines?.[0]?.methodId).toBe(String(method.id))
    expect(order.shippingLines?.[0]?.methodTitle).toBe('پست پیشتاز')
    expect(order.shippingLines?.[0]?.packagingTotal).toBe(30000)
    expect(order.fees?.[0]?.feeType).toBe('packaging')
    expect(order.fees?.[0]?.total).toBe(30000)
    expect(order.shippingAddress?.provinceId).toBe('te')
    expect(order.shippingAddress?.cityId).toBe('te-10')
    expect(order.total).toBe(500000 + 80000 + 30000)
    expect(order.retail?.checkoutRequestId).toBe(`retail-${suffix}-1`)
    expect(quoteTotal).toBe(110000)
  })

  it('returns the existing order for a retry with the same retail key', async () => {
    const body = {
      items: [{ product: product.id, quantity: 1 }],
      name: 'علی رضایی',
      phone: '09121234567',
      retailCheckoutId: `retail-${suffix}-1`,
      shippingAddress: { address1: 'خیابان ولیعصر، پلاک ۱۲', cityId: 'te-10', provinceId: 'te' },
      shippingMethodId: String(method.id),
      shippingQuote: quoteReference,
    }
    const response = await startCheckout(
      await request({ body, host: site.domain, path: '/api/checkout' }),
    )
    expect(response.status).toBe(200)
    const result = await bodyOf(response)
    expect(result.retry).toBe(true)
    expect(String(result.confirmationUrl)).toContain(orderId)
    const count = await payload.count({
      collection: 'orders',
      overrideAccess: true,
      where: { 'retail.checkoutRequestId': { equals: `retail-${suffix}-1` } },
    })
    expect(count.totalDocs).toBe(1)
  })

  it('resolves a retry to the existing order even when the quote has expired', async () => {
    const body = {
      items: [{ product: product.id, quantity: 1 }],
      name: 'علی رضایی',
      phone: '09121234567',
      retailCheckoutId: `retail-${suffix}-1`,
      shippingAddress: { address1: 'خیابان ولیعصر، پلاک ۱۲', cityId: 'te-10', provinceId: 'te' },
      shippingMethodId: String(method.id),
      shippingQuote: 'expired-or-lost',
    }
    const response = await startCheckout(
      await request({ body, host: site.domain, path: '/api/checkout' }),
    )
    expect(response.status).toBe(200)
    const result = await bodyOf(response)
    expect(result.retry).toBe(true)
    expect(String(result.confirmationUrl)).toContain(orderId)
  })

  it('ignores client-supplied prices', async () => {
    const body = {
      items: [{ product: product.id, quantity: 2 }],
      name: 'علی رضایی',
      phone: '09121234567',
      retailCheckoutId: `retail-${suffix}-2`,
      shippingAddress: { address1: 'خیابان ولیعصر، پلاک ۱۲', cityId: 'te-10', provinceId: 'te' },
      shippingMethodId: String(method.id),
      shippingQuote: quoteReference,
      total: 1,
      unitPrice: 1,
    }
    const response = await startCheckout(
      await request({ body, host: site.domain, path: '/api/checkout' }),
    )
    // The quote was for one item, so the server refuses it rather than trusting the
    // client total. No order is created.
    expect(response.status).toBe(409)
    const result = await bodyOf(response)
    expect(result.code).toBe('shipping_quote_changed')
    expect(Array.isArray(result.methods)).toBe(true)
  })

  it('rejects a changed rate with fresh choices and creates no order', async () => {
    await payload.update({
      collection: 'shipping-methods',
      data: { shippingFee: 90000 },
      id: method.id,
      overrideAccess: true,
    })

    const before = await payload.count({ collection: 'orders', overrideAccess: true })
    const response = await startCheckout(
      await request({
        body: {
          items: [{ product: product.id, quantity: 1 }],
          name: 'علی رضایی',
          phone: '09121234567',
          retailCheckoutId: `retail-${suffix}-3`,
          shippingAddress: { address1: 'خیابان ولیعصر، پلاک ۱۲', cityId: 'te-10', provinceId: 'te' },
          shippingMethodId: String(method.id),
          shippingQuote: quoteReference,
        },
        host: site.domain,
        path: '/api/checkout',
      }),
    )
    expect(response.status).toBe(409)
    const result = await bodyOf(response)
    expect(result.code).toBe('shipping_quote_changed')
    const methods = result.methods as Array<Record<string, unknown>>
    expect(methods[0]?.shippingFee).toBe(90000)

    const after = await payload.count({ collection: 'orders', overrideAccess: true })
    expect(after.totalDocs).toBe(before.totalDocs)
  })

  it('refuses a shipping-enabled order with no retail key', async () => {
    const response = await startCheckout(
      await request({
        body: {
          items: [{ product: product.id, quantity: 1 }],
          name: 'علی رضایی',
          phone: '09121234567',
          shippingAddress: { address1: 'خیابان ولیعصر', cityId: 'te-10', provinceId: 'te' },
          shippingMethodId: String(method.id),
          shippingQuote: quoteReference,
        },
        host: site.domain,
        path: '/api/checkout',
      }),
    )
    expect(response.status).toBe(400)
  })

  it('does not quote a method from another site', async () => {
    const response = await shippingQuote(
      await request({
        body: {
          cityId: 'te-10',
          items: [{ product: product.id, quantity: 1 }],
          provinceId: 'te',
        },
        host: site.domain,
        path: '/api/checkout/shipping-quote',
      }),
    )
    const body = await bodyOf(response)
    const methods = body.methods as Array<Record<string, unknown>>
    expect(methods.some((row) => row.methodId === String(otherMethod.id))).toBe(false)
  })

  it('resolves the tenant from the Host, not from a body site id', async () => {
    const req = await request({ host: site.domain, method: 'GET', path: '/api/site' })
    const resolved = await siteFromRequest(req)
    expect(String(resolved?.id)).toBe(String(site.id))
  })
})
