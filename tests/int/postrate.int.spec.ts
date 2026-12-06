// @vitest-environment node
import type { Payload, PayloadRequest, TypedUser } from 'payload'

import { randomUUID } from 'node:crypto'
import { createServer, type Server } from 'node:http'

import { createLocalReq, getPayload } from 'payload'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import type { Order, Product, ShippingMethod, Site } from '@/payload-types'

import config from '@/payload.config'
import { startCheckout } from '@/endpoints/checkout'
import { shippingQuote } from '@/endpoints/shipping'
import { resetRateLimits } from '@/lib/rate-limit'
import { clearPostrateCache, declaredValueToman, postrateQuote } from '@/postrate/client'
import { postrateCityForIranCityId } from '@/postrate/cities'
import { cmsTypedUser } from './cmsUser'

/**
 * Postrate carrier rates: the client contract, city mapping, the public quote, and the
 * checkout snapshot. The HTTP server is local so the suite is deterministic and never
 * spends a real tenant's Postrate quota.
 */
let payload: Payload
let site: Site
let product: Product
let method: ShippingMethod
let adminUser: TypedUser
let server: Server
let baseUrl = ''
let apiRequests: { body: Record<string, unknown>; headers: Record<string, unknown> }[] = []
let mockTotal = 53900
let mockStatus = 200
const suffix = randomUUID().slice(0, 8)
const createdOrderIds: string[] = []

const request = async ({
  body,
  host,
  path,
}: {
  body?: unknown
  host: string
  path: string
}): Promise<PayloadRequest> => {
  const text = body === undefined ? '' : JSON.stringify(body)

  return createLocalReq(
    {
      req: {
        body,
        headers: new Headers({
          'content-length': String(text.length),
          'content-type': 'application/json',
          host,
        }),
        method: 'POST',
        text: () => Promise.resolve(text),
        url: `http://${host}${path}`,
      } as Partial<PayloadRequest>,
    },
    payload,
  )
}

const bodyOf = async (response: Response): Promise<Record<string, unknown>> =>
  (await response.json()) as Record<string, unknown>

beforeAll(async () => {
  server = createServer((req, res) => {
    let raw = ''
    req.on('data', (chunk) => {
      raw += chunk
    })
    req.on('end', () => {
      const body = raw ? (JSON.parse(raw) as Record<string, unknown>) : {}
      apiRequests.push({ body, headers: req.headers as Record<string, unknown> })
      res.setHeader('content-type', 'application/json')
      res.statusCode = mockStatus
      res.end(
        JSON.stringify(
          mockStatus === 200
            ? {
                breakdown: {
                  base_tariff: 45000,
                  insurance_fee: 4000,
                  total_payable_toman: mockTotal,
                  vat_tax: 4900,
                },
                carton_size: body.carton_size ?? null,
                carton_size_estimated: body.carton_size === undefined,
                service: body.service,
                status: 'success',
                zone: 'intra_city',
                zone_persian: 'درون‌شهری',
              }
            : { detail: 'mock refusal' },
        ),
      )
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('mock server did not bind')
  baseUrl = `http://127.0.0.1:${address.port}/api/v1`
  process.env.POSTRATE_API_BASE = baseUrl

  payload = await getPayload({ config: await config })
  adminUser = cmsTypedUser(
    (await payload.create({
      collection: 'users',
      data: { email: `postrate-admin-${suffix}@bizamiz.test`, password: 'test', role: 'platformAdmin' },
    })) as never,
  )

  site = (await payload.create({
    collection: 'sites',
    data: {
      availableLocales: ['fa', 'en'],
      defaultLocale: 'fa',
      domain: `postrate-${suffix}.localhost`,
      name: 'فروشگاه آزمایشی پست‌ریت',
      slug: `postrate-${suffix}`,
      status: 'active',
      type: 'store',
    },
    overrideAccess: true,
  })) as Site

  await payload.create({
    collection: 'store',
    data: {
      currency: 'IRT',
      paymentProvider: 'bank',
      postrate: {
        apiKey: 'pr_test_domain_key',
        defaultCartonSize: '3',
        defaultWeightGrams: 500,
        enabled: true,
        originCity: 'tehran',
        service: 'pishtaz',
      },
      shipping: { enabled: false },
      site: site.id,
    },
    overrideAccess: true,
  })

  product = (await payload.create({
    collection: 'products',
    data: {
      _status: 'published',
      price: 1200000,
      site: site.id,
      slug: `postrate-product-${suffix}`,
      title: 'محصول آزمایشی پست‌ریت',
      weightGrams: 1200,
    },
    overrideAccess: true,
  })) as Product

  method = (await payload.create({
    collection: 'shipping-methods',
    data: {
      availabilityMode: 'all',
      name: 'پست پیشتاز',
      packagingFee: 10000,
      postrateService: 'pishtaz',
      rateSource: 'postrate',
      site: site.id,
    },
    overrideAccess: true,
  })) as ShippingMethod
  await payload.update({
    collection: 'shipping-methods',
    data: { active: true },
    id: method.id,
    overrideAccess: true,
  })
  const store = (await payload.find({
    collection: 'store',
    where: { site: { equals: site.id } },
    overrideAccess: true,
  })).docs[0]!
  await payload.update({
    collection: 'store',
    data: { shipping: { enabled: true } },
    id: store.id,
    overrideAccess: true,
  })
}, 180_000)

afterAll(async () => {
  if (server) await new Promise<void>((resolve) => server.close(() => resolve()))
  if (!site?.id) return
  if (createdOrderIds.length) {
    await payload.delete({ collection: 'orders', overrideAccess: true, where: { id: { in: createdOrderIds } } })
  }
  const store = (await payload.find({
    collection: 'store',
    where: { site: { equals: site.id } },
    overrideAccess: true,
  })).docs[0]
  if (store?.id) {
    await payload.update({
      collection: 'store',
      data: { shipping: { enabled: false } },
      id: store.id,
      overrideAccess: true,
    })
  }
  await payload.delete({ collection: 'shipping-methods', overrideAccess: true, where: { site: { equals: site.id } } })
  await payload.delete({ collection: 'store', overrideAccess: true, where: { site: { equals: site.id } } })
  await payload.delete({ collection: 'products', overrideAccess: true, where: { site: { equals: site.id } } })
  await payload.delete({ collection: 'users', overrideAccess: true, where: { email: { like: 'postrate-admin-' } } })
  await payload.delete({ collection: 'sites', overrideAccess: true, where: { id: { equals: site.id } } })
})

beforeEach(() => {
  resetRateLimits()
  clearPostrateCache()
  apiRequests = []
  mockStatus = 200
  mockTotal = 53900
})

describe('postrate client', () => {
  it('maps the eight supported city codes', () => {
    expect(postrateCityForIranCityId('te-10')?.code).toBe('tehran')
    expect(postrateCityForIranCityId('is-6')?.code).toBe('isfahan')
    expect(postrateCityForIranCityId('kv-39')?.code).toBe('mashhad')
    expect(postrateCityForIranCityId('te-1')).toBeNull()
  })

  it('never treats a Rial figure with a fractional Toman as valid', () => {
    expect(declaredValueToman(1500000, 'IRT')).toBe(1500000)
    expect(declaredValueToman(15000000, 'IRR')).toBe(1500000)
    expect(declaredValueToman(15, 'USD')).toBeNull()
  })

  it('sends the browser-shaped origin headers and the exact weight/value', async () => {
    const result = await postrateQuote({
      baseUrl,
      declaredValueToman: 1500000,
      destination: 'isfahan',
      domain: 'shop.example.com',
      settings: {
        apiKey: 'pr_test_key',
        defaultCartonSize: 3,
        defaultWeightGrams: 500,
        enabled: true,
        originCity: 'tehran',
        service: 'pishtaz',
      },
      weightGrams: 1250,
    })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.quote.totalPayableToman).toBe(53900)
    expect(apiRequests).toHaveLength(1)
    expect(apiRequests[0]!.body).toMatchObject({
      carton_size: 3,
      declared_value_toman: 1500000,
      destination: 'isfahan',
      origin: 'tehran',
      service: 'pishtaz',
      weight_grams: 1250,
    })
    expect(apiRequests[0]!.headers.origin).toBe('https://shop.example.com')
    expect(apiRequests[0]!.headers['sec-fetch-mode']).toBe('cors')
  })

  it('caches identical quotes for five minutes', async () => {
    const settings = {
      apiKey: 'pr_test_key',
      defaultCartonSize: null,
      defaultWeightGrams: 500,
      enabled: true,
      originCity: 'tehran' as const,
      service: 'pishtaz' as const,
    }
    const first = await postrateQuote({
      baseUrl,
      declaredValueToman: 100000,
      destination: 'isfahan',
      domain: 'shop.example.com',
      settings,
      weightGrams: 500,
    })
    const second = await postrateQuote({
      baseUrl,
      declaredValueToman: 100000,
      destination: 'isfahan',
      domain: 'shop.example.com',
      settings,
      weightGrams: 500,
    })
    expect(first.ok && second.ok).toBe(true)
    expect(apiRequests).toHaveLength(1)
  })

  it('turns an auth failure into a carrier refusal', async () => {
    mockStatus = 401
    const result = await postrateQuote({
      baseUrl,
      declaredValueToman: 100000,
      destination: 'isfahan',
      domain: 'shop.example.com',
      settings: {
        apiKey: 'pr_bad',
        defaultCartonSize: null,
        defaultWeightGrams: 500,
        enabled: true,
        originCity: 'tehran',
        service: 'pishtaz',
      },
      weightGrams: 500,
    })
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.reason).toBe('carrier_invalid_key')
  })
})

describe('postrate quote and checkout', () => {
  it('never exposes the domain API key through a public store read', async () => {
    const publicStore = await payload.find({
      collection: 'store',
      overrideAccess: false,
      where: { site: { equals: site.id } },
    })
    expect((publicStore.docs[0] as { postrate?: { apiKey?: string } }).postrate?.apiKey).toBeUndefined()
  })

  it('quotes the carrier rate with packaging and a signed reference', async () => {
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
    const methods = body.methods as Array<Record<string, unknown>>
    expect(methods).toHaveLength(1)
    expect(methods[0]!.rateSource).toBe('postrate')
    expect(methods[0]!.shippingFee).toBe(53900)
    expect(methods[0]!.packagingFee).toBe(10000)
    expect(methods[0]!.total).toBe(63900)
    expect(methods[0]!.carrier).toMatchObject({ zone: 'intra_city', totalPayableToman: 53900 })
    expect(apiRequests[0]!.body.weight_grams).toBe(1200)
    expect(apiRequests[0]!.body.declared_value_toman).toBe(1200000)
  })

  it('does not quote a city Postrate does not support', async () => {
    const response = await shippingQuote(
      await request({
        body: {
          cityId: 'te-1',
          items: [{ product: product.id, quantity: 1 }],
          provinceId: 'te',
        },
        host: site.domain,
        path: '/api/checkout/shipping-quote',
      }),
    )
    const body = await bodyOf(response)
    expect(body.code).toBe('carrier_destination_unsupported')
    expect(body.methods).toEqual([])
  })

  it('does not quote when the carrier is unavailable', async () => {
    mockStatus = 500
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
    expect(body.code).toBe('shipping_carrier_unavailable')
    expect(body.methods).toEqual([])
  })

  it('stores the carrier snapshot and amount on the order', async () => {
    const quoteResponse = await shippingQuote(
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
    const quoteBody = await bodyOf(quoteResponse)
    const quoteMethod = (quoteBody.methods as Array<Record<string, unknown>>)[0]!

    const response = await startCheckout(
      await request({
        body: {
          items: [{ product: product.id, quantity: 1 }],
          name: 'علی رضایی',
          phone: '09121234567',
          retailCheckoutId: `postrate-retail-${suffix}`,
          shippingAddress: { address1: 'خیابان ولیعصر', cityId: 'te-10', provinceId: 'te' },
          shippingMethodId: quoteMethod.methodId,
          shippingQuote: quoteMethod.quoteReference,
        },
        host: site.domain,
        path: '/api/checkout',
      }),
    )
    expect(response.status).toBe(200)
    const body = await bodyOf(response)
    const match = String(body.confirmationUrl ?? '').match(/checkout\/([^?]+)/)
    const orderId = String(match?.[1] ?? '')
    expect(orderId).toBeTruthy()
    createdOrderIds.push(orderId)

    const order = (await payload.findByID({ collection: 'orders', id: orderId, overrideAccess: true })) as Order
    expect(order.shippingTotal).toBe(53900)
    expect(order.total).toBe(1200000 + 53900 + 10000)
    expect(order.shippingLines?.[0]?.rateSource).toBe('postrate')
    expect(order.shippingLines?.[0]?.carrier).toMatchObject({
      service: 'pishtaz',
      totalPayableToman: 53900,
      weightGrams: 1200,
    })
    expect(order.fees?.[0]?.total).toBe(10000)
  })
})
