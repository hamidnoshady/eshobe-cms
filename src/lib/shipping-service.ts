import type { PayloadRequest } from 'payload'

import type { Order } from '@/payload-types'

import { cartFingerprint } from '@/lib/cafe-order'
import { tomanToRial } from '@/lib/money'
import { signShippingQuote } from '@/lib/shipping-quote'
import { postrateCityForIranCityId } from '@/postrate/cities'
import { declaredValueToman, postrateQuote, type PostrateSettings } from '@/postrate/client'
import { postrateSettingsForSite } from '@/postrate/settings'
import {
  methodServesDestination,
  priceShippingMethod,
  resolveShippingDestination,
  type RejectedShippingMethod,
  type ShippingDestinationInput,
  type ShippingDestination,
  type ShippingMethodQuote,
  type ShippingMethodLike,
} from '@/lib/shipping'

/**
 * Loading and pricing, in one place.
 *
 * The quote endpoint and checkout both call `quoteForSite`; the second call is the
 * one that decides the order, and it must not be able to disagree with the first.
 * The only difference between them is the subtotal source: a quote is asked before
 * payment, an order is checked after the basket has been re-priced from the catalog.
 */

export type LoadedShippingMethods = {
  all: ShippingMethodLike[]
  active: number
}

export const loadShippingMethods = async ({
  locale,
  req,
  siteId,
}: {
  locale?: 'en' | 'fa'
  req: PayloadRequest
  siteId: string
}): Promise<LoadedShippingMethods> => {
  const all: ShippingMethodLike[] = []
  let page = 1

  // Payload's list pagination is the admin's page size, not a method-count cap. Loop
  // every page so a shop with more methods than one admin page still gets all of them
  // quoted; `pagination: false` is deliberately not used here because the adapter may
  // still apply a default limit.
  for (;;) {
    const result = await req.payload.find({
      collection: 'shipping-methods',
      depth: 0,
      limit: 200,
      overrideAccess: true,
      page,
      pagination: true,
      req,
      sort: 'displayOrder',
      ...(locale ? { locale } : {}),
      where: {
        and: [
          { site: { equals: siteId } },
          {
            or: [{ archived: { equals: false } }, { archived: { exists: false } }],
          },
        ],
      },
    })

    all.push(...(result.docs as unknown as ShippingMethodLike[]))
    if (!result.hasNextPage || page > 1_000) break
    page += 1
  }

  const active = all.filter((method) => method.active === true).length

  return { active, all }
}

export type ShippingOffer = {
  currency: string
  destination: ShippingDestination
  eligible: ShippingMethodQuote[]
  methodsConfigured: number
  methodsInCurrency: number
  rejected: RejectedShippingMethod[]
}

export type PostrateQuoteContext = {
  /** Omit to load the site's Store settings through `postrateSettingsForSite`. */
  settings?: PostrateSettings
  siteDomain: string
  weightGrams: number
  fetchImpl?: typeof fetch
  baseUrl?: string
}

export const quoteForSite = async ({
  currency,
  destinationInput,
  locale,
  merchandiseSubtotal,
  postrate,
  req,
  siteId,
}: {
  currency: string
  destinationInput: ShippingDestinationInput
  locale?: 'en' | 'fa'
  merchandiseSubtotal: number
  postrate?: PostrateQuoteContext
  req: PayloadRequest
  siteId: string
}): Promise<
  | { error: 'invalid_city_province_pair' | 'missing_city' | 'missing_province'; ok: false }
  | { offer: ShippingOffer; ok: true }
> => {
  const destination = resolveShippingDestination(destinationInput)
  if (!destination.ok) return destination

  const methods = await loadShippingMethods({ locale, req, siteId })
  const eligible: ShippingMethodQuote[] = []
  const rejected: RejectedShippingMethod[] = []
  const hasPostrate = methods.all.some(
    (method) => (method.rateSource ?? 'fixed') === 'postrate' && method.active === true,
  )
  const settings =
    postrate?.settings ?? (hasPostrate ? await postrateSettingsForSite(req, siteId) : null)
  const declaredToman = declaredValueToman(
    merchandiseSubtotal,
    currency as Parameters<typeof declaredValueToman>[1],
  )

  for (const method of methods.all) {
    if (method.archived === true) {
      rejected.push({ methodId: String(method.id), reason: 'archived' })
      continue
    }
    if (method.active !== true) {
      rejected.push({ methodId: String(method.id), reason: 'inactive' })
      continue
    }
    if (method.currency !== currency) {
      rejected.push({ methodId: String(method.id), reason: 'currency_mismatch' })
      continue
    }
    if (!methodServesDestination(method, destination.destination) || !destination.destination.cityId) {
      rejected.push({ methodId: String(method.id), reason: 'destination_mismatch' })
      continue
    }

    if ((method.rateSource ?? 'fixed') !== 'postrate') {
      const quote = priceShippingMethod({ merchandiseSubtotal, method })
      if (quote) eligible.push(quote)
      else rejected.push({ methodId: String(method.id), reason: 'invalid_method' })
      continue
    }

    // Live carrier rate. Every failure is an explicit rejection rather than a silent
    // omission: the owner's preview shows why, and the public quote can explain that
    // this destination is not served by Post.
    if (currency !== 'IRT' && currency !== 'IRR') {
      rejected.push({ methodId: String(method.id), reason: 'carrier_unsupported_currency' })
      continue
    }
    if (!settings?.enabled || !settings.apiKey) {
      rejected.push({ methodId: String(method.id), reason: 'carrier_unavailable' })
      continue
    }
    const destinationCity = postrateCityForIranCityId(destination.destination.cityId)
    if (!destinationCity) {
      rejected.push({ methodId: String(method.id), reason: 'carrier_destination_unsupported' })
      continue
    }
    if (declaredToman === null || !Number.isSafeInteger(postrate?.weightGrams) || (postrate?.weightGrams ?? 0) < 1) {
      rejected.push({ methodId: String(method.id), reason: 'carrier_unavailable' })
      continue
    }

    const carrier = await postrateQuote({
      baseUrl: postrate?.baseUrl,
      cartonSize:
        typeof method.postrateCartonSize === 'number'
          ? method.postrateCartonSize
          : typeof method.postrateCartonSize === 'string'
            ? Number(method.postrateCartonSize)
            : settings.defaultCartonSize,
      declaredValueToman: declaredToman,
      destination: destinationCity.code,
      domain: postrate?.siteDomain ?? '',
      fetchImpl: postrate?.fetchImpl,
      service:
        method.postrateService === 'pishtaz' || method.postrateService === 'sefareshi'
          ? method.postrateService
          : settings.service,
      settings,
      weightGrams: postrate?.weightGrams ?? 0,
    })
    if (!carrier.ok) {
      rejected.push({ methodId: String(method.id), reason: 'carrier_unavailable' })
      req.payload.logger.warn({
        detail: carrier.reason,
        methodId: String(method.id),
        msg: `postrate: carrier unavailable for shipping method ${method.id}`,
      })
      continue
    }

    const packagingFee = Number.isSafeInteger(method.packagingFee) && (method.packagingFee ?? 0) >= 0
      ? (method.packagingFee ?? 0)
      : 0
    const shippingFee =
      currency === 'IRR' ? tomanToRial(carrier.quote.totalPayableToman) : carrier.quote.totalPayableToman

    eligible.push({
      carrier: carrier.quote,
      deliveryEstimate: typeof method.deliveryEstimate === 'string' ? method.deliveryEstimate : null,
      description: typeof method.description === 'string' ? method.description : null,
      displayOrder: Number.isSafeInteger(method.displayOrder) ? Number(method.displayOrder) : 0,
      freeShippingApplied: shippingFee === 0,
      freeShippingPolicy: 'fixed',
      freeShippingThreshold: null,
      methodId: String(method.id),
      name: typeof method.name === 'string' ? method.name : '',
      packagingFee,
      packagingWaivable: false,
      packagingWaived: false,
      rateSource: 'postrate',
      remainingToFree: null,
      shippingFee,
      total: shippingFee + packagingFee,
    })
  }

  eligible.sort(
    (a, b) =>
      a.displayOrder - b.displayOrder ||
      a.name.localeCompare(b.name, 'fa') ||
      a.methodId.localeCompare(b.methodId),
  )

  return {
    offer: {
      currency,
      destination: destination.destination,
      eligible,
      methodsConfigured: methods.active,
      methodsInCurrency: methods.all.filter(
        (method) => method.active === true && method.currency === currency,
      ).length,
      rejected,
    },
    ok: true,
  }
}

/**
 * One fingerprint for the basket, the destination and the chosen method. A retry
 * with the same request id but a different address or method is a different order,
 * and has to be refused rather than answered with the old receipt.
 */
export const retailFingerprint = ({
  cityId,
  couponCode,
  lines,
  methodId,
  provinceId,
}: {
  cityId: null | string
  couponCode: string
  lines: NonNullable<Order['items']>
  methodId: string
  provinceId: string
}): string => {
  const cart = cartFingerprint(
    lines.map((line) => ({
      modifiers: (line.modifiers ?? []).map((modifier) => ({
        groupId: modifier.groupSourceId,
        optionIds: [modifier.optionSourceId],
      })),
      productId: String(line.product),
      quantity: line.quantity,
      variation: line.variationKey ?? '',
    })),
  )

  return `${cart}:${provinceId}:${cityId ?? ''}:${methodId}:${couponCode.trim().toUpperCase()}`
}

export type ShippingChoice = ShippingMethodQuote & {
  expiresAt: string
  freeShippingLabel: null | string
  quoteReference: string
}

/**
 * The public projection of a quote: one signed reference per method.
 *
 * A reference binds the basket, destination, subtotal and *that method's* amounts. A
 * client therefore cannot take the cheapest method's token and submit it with an
 * expensive one, and a rate edited between the quote and the order produces
 * `quote_changed` rather than an order at the old price.
 */
export const buildShippingChoices = async ({
  couponCode,
  currency,
  destinationInput,
  discountTotal,
  lines,
  locale,
  merchandiseSubtotal,
  postrate,
  req,
  siteId,
  subtotal,
}: {
  couponCode: string
  currency: string
  destinationInput: ShippingDestinationInput
  discountTotal: number
  lines: NonNullable<Order['items']>
  locale?: 'en' | 'fa'
  merchandiseSubtotal: number
  postrate?: PostrateQuoteContext
  req: PayloadRequest
  siteId: string
  subtotal: number
}): Promise<
  | { error: 'invalid_city_province_pair' | 'missing_city' | 'missing_province'; ok: false }
  | { choices: ShippingChoice[]; offer: ShippingOffer; ok: true }
> => {
  const quoted = await quoteForSite({
    currency,
    destinationInput,
    locale,
    merchandiseSubtotal,
    postrate,
    req,
    siteId,
  })
  if (!quoted.ok) return quoted

  const { offer } = quoted
  const choices = offer.eligible.map((quote) => {
    const signed = signShippingQuote({
      cartFingerprint: retailFingerprint({
        cityId: offer.destination.cityId,
        couponCode,
        lines,
        methodId: quote.methodId,
        provinceId: offer.destination.provinceId,
      }),
      cityId: offer.destination.cityId,
      currency,
      discountTotal,
      merchandiseSubtotal,
      methodId: quote.methodId,
      packagingFee: quote.packagingFee,
      provinceId: offer.destination.provinceId,
      shippingFee: quote.shippingFee,
      siteId,
      subtotal,
      total: quote.total,
    })

    return {
      ...quote,
      expiresAt: signed.expiresAt,
      freeShippingLabel: quote.shippingFee === 0 ? 'ارسال رایگان' : null,
      quoteReference: signed.reference,
    }
  })

  return { choices, offer, ok: true }
}

/** The `shippingAddress` snapshot, keeping only fields the order schema knows. */
export const normalizeShippingAddress = (value: unknown): Record<string, string> => {
  const input =
    value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {}
  const text = (key: string): string =>
    typeof input[key] === 'string' ? (input[key] as string).trim().slice(0, 200) : ''

  return {
    address1: text('address1'),
    address2: text('address2'),
    city: text('city'),
    cityId: text('cityId'),
    company: text('company'),
    country: text('country'),
    email: text('email'),
    firstName: text('firstName'),
    lastName: text('lastName'),
    phone: text('phone'),
    postcode: text('postcode'),
    provinceId: text('provinceId'),
    state: text('state'),
  }
}
