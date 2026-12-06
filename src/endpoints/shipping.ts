import type { Endpoint } from 'payload'

import { addDataAndFileToRequest } from 'payload'

import { resolveCheckoutCart, type CheckoutLineRequest } from '@/lib/checkout-cart'
import { resolveCheckoutCoupon } from '@/lib/checkout-coupon'
import { MAX_ORDER_QUANTITY } from '@/lib/checkout'
import { isUuid } from '@/lib/ids'
import { readOrderDocs, verifyOrderReceipt } from '@/lib/order-receipt'
import { isLocale } from '@/lib/locales'
import { clientKey, consume } from '@/lib/rate-limit'
import { publicIranRegions } from '@/lib/iran-regions'
import { buildShippingChoices } from '@/lib/shipping-service'
import { postrateSettingsForSite } from '@/postrate/settings'
import { siteFromRequestOrSiteKey } from '@/lib/site-request'
import { storeSettingsForSite } from '@/lib/store'

/**
 * The buyer-facing shipping quote.
 *
 * A read-only operation with money in its response and no money in its side effects:
 * it creates no order, consumes no coupon and no stock, calls no payment provider and
 * writes nothing. That is what lets a cart ask on every keystroke. The reference it
 * returns is a signed statement of what the buyer was shown; checkout recalculates and
 * compares, so a stale reference becomes fresh choices rather than an order at a price
 * nobody confirmed.
 *
 * Tenant resolution follows the rest of `/api/checkout*`: the `Host` header, or a
 * `role: "site"` API key for a headless renderer with no customer host to send. A
 * platform key is refused — it names every tenant, and a quote names one.
 */

const noStore = { 'cache-control': 'no-store' }

const json = (payload: Record<string, unknown>, status = 200): Response =>
  Response.json(payload, { headers: noStore, status })

const parseRequestedLines = (
  raw: unknown,
): { error: string; lines?: undefined } | { lines: CheckoutLineRequest[]; error?: undefined } => {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > 50) {
    return { error: 'items out of range' }
  }

  const lines: CheckoutLineRequest[] = []
  for (const value of raw) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      return { error: 'invalid item' }
    }
    const line = value as Record<string, unknown>
    if (!isUuid(line.product)) return { error: 'product id missing or malformed' }

    const quantity = Number(line.quantity ?? 1)
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > MAX_ORDER_QUANTITY) {
      return { error: 'quantity out of range' }
    }
    if (line.variation !== undefined && typeof line.variation !== 'string') {
      return { error: 'invalid variation' }
    }
    if (line.modifiers !== undefined && !Array.isArray(line.modifiers)) {
      return { error: 'invalid modifiers' }
    }

    lines.push({
      modifiers: line.modifiers,
      productId: line.product,
      quantity,
      variation: typeof line.variation === 'string' ? line.variation.trim() : '',
    })
  }

  return { lines }
}

const rateLimit = () => ({
  limit: Number(process.env.SHIPPING_QUOTE_RATE_LIMIT ?? 120),
  windowMs: Number(process.env.SHIPPING_QUOTE_RATE_LIMIT_WINDOW_MS ?? 10 * 60_000),
})

export const shippingQuote: Endpoint['handler'] = async (req) => {
  await addDataAndFileToRequest(req)

  const site = await siteFromRequestOrSiteKey(req)
  if (!site) return json({ code: 'unknown_host', message: 'unknown host', ok: false }, 400)

  const limit = consume({
    key: `shipping-quote:${site.id}:${clientKey(req.headers)}`,
    ...rateLimit(),
  })
  if (!limit.allowed) {
    return Response.json(
      { code: 'rate_limited', message: 'چند لحظه صبر کنید و دوباره تلاش کنید.', ok: false },
      {
        headers: { ...noStore, 'retry-after': String(limit.retryAfterSeconds) },
        status: 429,
      },
    )
  }

  const data = (req.data ?? {}) as Record<string, unknown>
  const parsed = parseRequestedLines(data.items)
  if (!parsed.lines) return json({ code: parsed.error, message: parsed.error, ok: false }, 400)

  const requestedLocale =
    typeof data.locale === 'string' &&
    isLocale(data.locale) &&
    ((site.availableLocales as readonly string[] | undefined) ?? []).includes(data.locale)
      ? (data.locale as 'en' | 'fa')
      : ((site.defaultLocale as 'en' | 'fa' | undefined) ?? 'fa')

  const cart = await resolveCheckoutCart({
    locale: requestedLocale,
    requestedLines: parsed.lines,
    req,
    site,
  })
  if (!cart.ok) {
    return json(
      {
        available: cart.refusal.available,
        code: cart.refusal.code,
        message: cart.refusal.message,
        ok: false,
      },
      cart.refusal.status,
    )
  }

  const { currency, shippingEnabled } = await storeSettingsForSite(String(site.id), {
    locale: requestedLocale,
  })

  const couponCode = typeof data.couponCode === 'string' ? data.couponCode.trim() : ''
  if (couponCode && cart.cart.lines.length > 1) {
    return json(
      {
        code: 'coupon_multi_item_unsupported',
        message: 'کد تخفیف فعلاً فقط برای خرید یک‌کالایی پشتیبانی می‌شود.',
        ok: false,
      },
      400,
    )
  }

  const appliedCoupon = couponCode
    ? await resolveCheckoutCoupon({
        code: couponCode,
        productId: String(cart.cart.product.id),
        quantity: cart.cart.quantity,
        req,
        siteId: String(site.id),
        subtotal: cart.cart.subtotal,
      })
    : null

  if (couponCode && !appliedCoupon) {
    return json(
      {
        code: 'coupon_invalid',
        message: 'کد تخفیف معتبر نیست یا برای این خرید قابل استفاده نمی‌باشد.',
        ok: false,
      },
      400,
    )
  }

  const discountTotal = appliedCoupon?.discount ?? 0
  const merchandiseSubtotal = cart.cart.subtotal - discountTotal

  if (!shippingEnabled) {
    return json({
      code: 'shipping_disabled',
      currency,
      discountTotal,
      merchandiseSubtotal,
      message: 'این فروشگاه ارسال کالا را فعال نکرده است.',
      methods: [],
      ok: true,
      shippingEnabled: false,
      subtotal: cart.cart.subtotal,
    })
  }

  const postrate = await postrateSettingsForSite(req, String(site.id))
  const weightGrams =
    cart.cart.weightGrams + cart.cart.weightMissingUnits * postrate.defaultWeightGrams

  const quoted = await buildShippingChoices({
    couponCode,
    currency,
    destinationInput: {
      cityId: data.cityId,
      provinceId: data.provinceId,
    },
    discountTotal,
    lines: cart.cart.lines,
    locale: requestedLocale,
    merchandiseSubtotal,
    postrate: {
      settings: postrate,
      siteDomain: site.domain,
      weightGrams,
    },
    req,
    siteId: String(site.id),
    subtotal: cart.cart.subtotal,
  })

  if (!quoted.ok) {
    const messages = {
      invalid_city_province_pair: 'شهر انتخاب‌شده با استان هم‌خوانی ندارد.',
      missing_city: 'شهر مقصد را انتخاب کنید.',
      missing_province: 'استان مقصد را انتخاب کنید.',
    } as const

    return json(
      { code: quoted.error, message: messages[quoted.error], ok: false },
      400,
    )
  }

  const { offer } = quoted
  if (offer.methodsConfigured === 0) {
    return json(
      {
        code: 'shipping_not_configured',
        currency,
        destination: offer.destination,
        discountTotal,
        merchandiseSubtotal,
        message:
          'ارسال این فروشگاه هنوز روش فعالی ندارد. لطفاً با فروشگاه تماس بگیرید.',
        methods: [],
        ok: false,
        shippingEnabled: true,
        subtotal: cart.cart.subtotal,
      },
      503,
    )
  }

  if (offer.methodsInCurrency === 0) {
    return json(
      {
        code: 'shipping_currency_review_required',
        currency,
        destination: offer.destination,
        discountTotal,
        merchandiseSubtotal,
        message:
          'واحد پول این فروشگاه تغییر کرده است و روش‌های ارسال باید بازبینی شوند. لطفاً با فروشگاه تماس بگیرید.',
        methods: [],
        ok: false,
        shippingEnabled: true,
        subtotal: cart.cart.subtotal,
      },
      503,
    )
  }

  const methods = quoted.choices

  const carrierFailure = offer.rejected.find((row) =>
    ['carrier_unavailable', 'carrier_destination_unsupported', 'carrier_unsupported_currency'].includes(
      row.reason,
    ),
  )?.reason
  const code = methods.length
    ? 'ok'
    : carrierFailure === 'carrier_destination_unsupported'
      ? 'carrier_destination_unsupported'
      : carrierFailure === 'carrier_unsupported_currency'
        ? 'carrier_unsupported_currency'
        : carrierFailure === 'carrier_unavailable'
          ? 'shipping_carrier_unavailable'
          : 'no_eligible_method'
  const message = methods.length
    ? undefined
    : carrierFailure === 'carrier_destination_unsupported'
      ? 'پست‌ریت برای این مقصد نرخ ندارد؛ روش ارسال دیگری انتخاب کنید.'
      : carrierFailure === 'carrier_unsupported_currency'
        ? 'نرخ زندهٔ پست برای واحد پول این فروشگاه پشتیبانی نمی‌شود.'
        : carrierFailure === 'carrier_unavailable'
          ? 'نرخ زندهٔ پست در حال حاضر در دسترس نیست؛ روش ارسال دیگری انتخاب کنید.'
          : offer.destination.cityId
            ? 'برای این مقصد روش ارسال فعالی تعریف نشده است.'
            : 'برای مشاهدهٔ روش‌های ارسال، شهر مقصد را انتخاب کنید.'

  return json({
    code,
    currency,
    destination: offer.destination,
    discountTotal,
    merchandiseSubtotal,
    message,
    methods,
    ok: true,
    shippingEnabled: true,
    subtotal: cart.cart.subtotal,
  })
}

/**
 * `GET /api/checkout/receipt?order=<id>&r=<signature>`
 *
 * The same signed receipt the CMS renders at `/checkout/<id>?r=…`, exposed as JSON
 * for a deployed theme that owns the customer's domain. It is not a public order
 * read: without the HMAC signature the answer is the same 404 as an unknown id, and
 * the site is the one the call arrived on (or the site key names).
 *
 * Deliberately a projection: `gatewayData` and the rest of the internal document never
 * cross this wire. The buyer's own receipt still includes the payment instructions the
 * CMS receipt page shows — that is what an unpaid card-to-card order needs — but only
 * behind the same signature.
 */
export const checkoutReceipt: Endpoint['handler'] = async (req) => {
  const url = new URL(req.url ?? '', 'http://localhost')
  const orderId = url.searchParams.get('order')
  const receipt = url.searchParams.get('r')

  if (!isUuid(orderId)) return json({ message: 'order id missing or malformed', ok: false }, 400)

  const site = await siteFromRequestOrSiteKey(req)
  if (!site) return json({ message: 'unknown host', ok: false }, 400)

  if (!verifyOrderReceipt({ orderId: String(orderId), receipt, siteId: String(site.id) })) {
    return json({ message: 'not found', ok: false }, 404)
  }

  const found = await readOrderDocs(req.payload, String(orderId), String(site.id))
  if (!found) return json({ message: 'not found', ok: false }, 404)

  const order = found.order

  return json({
    instructions: found.instructions ?? null,
    ok: true,
    order: {
      buyer: order.buyer,
      cafe: order.cafe
        ? {
            fulfillment: order.cafe.fulfillment,
            fulfillmentAt: order.cafe.fulfillmentAt,
            fulfillmentReason: order.cafe.fulfillmentReason,
            paymentChoice: order.cafe.paymentChoice,
            serviceMode: order.cafe.serviceMode,
            tableLabel: order.cafe.tableLabel,
          }
        : null,
      createdAt: order.createdAt,
      currency: order.currency,
      discountTotal: order.discountTotal,
      fees: order.fees,
      id: String(order.id),
      items: order.items,
      payment: {
        mode: order.payment?.mode,
        paidAt: order.payment?.paidAt,
        provider: order.payment?.provider,
      },
      productTitle: order.productTitle,
      quantity: order.quantity,
      reference: order.reference,
      shippingAddress: order.shippingAddress,
      shippingLines: order.shippingLines,
      shippingTotal: order.shippingTotal,
      status: order.status,
      subtotal: order.subtotal,
      taxTotal: order.taxTotal,
      total: order.total,
      unitPrice: order.unitPrice,
    },
  })
}

/**
 * `GET /api/checkout/shipping-regions`
 *
 * The canonical picker data for a destination field. Public because the names of
 * Iranian provinces are not a secret, and cached because they change less often than
 * the theme's static assets. Kept under `/api/checkout/*` deliberately: that prefix
 * is already carved out on customer domains in the Caddyfile.
 */
export const shippingRegions: Endpoint['handler'] = async () => {
  const body = JSON.stringify(publicIranRegions())

  return new Response(body, {
    headers: {
      'cache-control': 'public, s-maxage=86400, stale-while-revalidate=604800',
      'content-type': 'application/json; charset=utf-8',
    },
  })
}

export const shippingEndpoints: Endpoint[] = [
  { handler: shippingQuote, method: 'post', path: '/checkout/shipping-quote' },
  { handler: checkoutReceipt, method: 'get', path: '/checkout/receipt' },
  { handler: shippingRegions, method: 'get', path: '/checkout/shipping-regions' },
]
