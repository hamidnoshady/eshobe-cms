import { createHmac, timingSafeEqual } from 'node:crypto'

/**
 * The short-lived signed fact a storefront sends back with a shipping choice.
 *
 * A quote is not an order and not a coupon: it claims only "at this moment, for this
 * cart and this destination, these were the eligible method amounts". Checkout never
 * trusts the amounts in it — it recalculates them — but it needs a way to tell "the
 * buyer confirmed the price they were shown" from "the price changed while they were
 * typing". Recalculating alone cannot tell those apart.
 *
 * The token is HMAC-signed with `PAYLOAD_SECRET` under its own context string, so a
 * token from another feature cannot be replayed here and a quote for another site or
 * cart cannot be edited into this one. It expires; the checkout answers with fresh
 * choices instead of creating an order at a price nobody confirmed.
 */

const CONTEXT = 'eshobe-shipping-quote:v1'
const TTL_MS = 30 * 60_000

export type ShippingQuotePayload = {
  cityId: null | string
  currency: string
  discountTotal: number
  exp: number
  merchandiseSubtotal: number
  methodId: string
  packagingFee: number
  provinceId: string
  shippingFee: number
  siteId: string
  subtotal: number
  total: number
  v: 1
  cartFingerprint: string
}

const secret = (): string => {
  const value = process.env.PAYLOAD_SECRET
  if (!value) throw new Error('PAYLOAD_SECRET is not set — shipping quotes cannot be signed.')

  return value
}

const signBody = (body: string): string =>
  createHmac('sha256', secret()).update(`${CONTEXT}:${body}`).digest('base64url')

const assertInteger = (name: string, value: unknown): number => {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new TypeError(`shipping quote: ${name} must be a non-negative integer`)
  }

  return value
}

export const signShippingQuote = (
  input: Omit<ShippingQuotePayload, 'exp' | 'v'> & { ttlMs?: number },
): { expiresAt: string; reference: string } => {
  const payload: ShippingQuotePayload = {
    cartFingerprint: String(input.cartFingerprint),
    cityId: input.cityId ?? null,
    currency: String(input.currency),
    discountTotal: assertInteger('discountTotal', input.discountTotal),
    exp: Date.now() + (input.ttlMs ?? TTL_MS),
    merchandiseSubtotal: assertInteger('merchandiseSubtotal', input.merchandiseSubtotal),
    methodId: String(input.methodId),
    packagingFee: assertInteger('packagingFee', input.packagingFee),
    provinceId: String(input.provinceId),
    shippingFee: assertInteger('shippingFee', input.shippingFee),
    siteId: String(input.siteId),
    subtotal: assertInteger('subtotal', input.subtotal),
    total: assertInteger('total', input.total),
    v: 1,
  }
  const body = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url')

  return {
    expiresAt: new Date(payload.exp).toISOString(),
    reference: `${body}.${signBody(body)}`,
  }
}

export const verifyShippingQuote = (reference: unknown): null | ShippingQuotePayload => {
  if (typeof reference !== 'string') return null
  const [body, signature, extra] = reference.split('.')
  if (!body || !signature || extra !== undefined) return null

  const expected = Buffer.from(signBody(body), 'utf8')
  const given = Buffer.from(signature, 'utf8')
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null

  let parsed: unknown
  try {
    parsed = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'))
  } catch {
    return null
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null

  const quote = parsed as Record<string, unknown>
  if (quote.v !== 1 || typeof quote.exp !== 'number' || quote.exp < Date.now()) return null
  if (typeof quote.siteId !== 'string' || typeof quote.currency !== 'string') return null
  if (typeof quote.provinceId !== 'string' || typeof quote.methodId !== 'string') return null
  if (typeof quote.cartFingerprint !== 'string') return null

  for (const key of [
    'discountTotal',
    'merchandiseSubtotal',
    'packagingFee',
    'shippingFee',
    'subtotal',
    'total',
  ]) {
    if (
      typeof quote[key] !== 'number' ||
      !Number.isSafeInteger(quote[key] as number) ||
      (quote[key] as number) < 0
    ) {
      return null
    }
  }

  return quote as ShippingQuotePayload
}
