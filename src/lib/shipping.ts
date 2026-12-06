import { cityBelongsToProvince, cityLabel, provinceForId } from './iran-regions'

/**
 * The one shipping price list.
 *
 * Both the owner's preview in the Payload admin and the buyer's quote at checkout
 * call `quoteShippingMethods`; a preview that multiplied its own numbers would be a
 * second implementation of the feature, and the first place a "preview says ۳۰٬۰۰۰,
 * checkout charged ۵۰٬۰۰۰" bug could live.
 *
 * Everything here is an integer in the site's minor unit. There is no currency
 * conversion: a method stores the currency it was priced in, and a method whose
 * currency no longer matches the shop's is *not eligible* until the owner reviews it.
 */

export const FREE_SHIPPING_POLICIES = ['fixed', 'always', 'threshold'] as const
export type FreeShippingPolicy = (typeof FREE_SHIPPING_POLICIES)[number]

export const SHIPPING_AVAILABILITY_MODES = ['all', 'selected'] as const
export type ShippingAvailabilityMode = (typeof SHIPPING_AVAILABILITY_MODES)[number]

export type ShippingDestinationInput = {
  provinceId: unknown
  cityId?: unknown
}

export type ShippingDestination = {
  provinceId: string
  provinceName: string
  cityId: null | string
  cityName: null | string
}

export type ShippingDestinationRule = {
  provinceId: string
  cityId?: null | string
}

export type ShippingMethodLike = {
  id: string
  name: string
  description?: null | string
  deliveryEstimate?: null | string
  active?: boolean | null
  archived?: boolean | null
  availabilityMode?: null | ShippingAvailabilityMode
  currency?: null | string
  destinations?: null | ShippingDestinationRule[]
  displayOrder?: null | number
  rateSource?: 'fixed' | 'postrate' | null
  postrateCartonSize?: null | number | string
  postrateService?: null | string
  freeShippingPolicy?: null | FreeShippingPolicy
  freeShippingThreshold?: null | number
  packagingFee?: null | number
  shippingFee?: null | number
  updatedAt?: null | string
  waivePackagingWhenFree?: boolean | null
}

export type ShippingMethodQuote = {
  methodId: string
  name: string
  description: null | string
  deliveryEstimate: null | string
  shippingFee: number
  packagingFee: number
  total: number
  freeShippingApplied: boolean
  freeShippingPolicy: FreeShippingPolicy
  rateSource: 'fixed' | 'postrate'
  carrier: null | {
    baseTariff: number
    cartonSize: null | number
    cartonSizeEstimated: boolean
    declaredValueToman: number
    insuranceFee: number
    service: string
    totalPayableToman: number
    vatTax: number
    weightGrams: number
    zone: null | string
    zonePersian: null | string
  }
  /** Only for `threshold`; otherwise null. */
  freeShippingThreshold: null | number
  /** Minor units still needed to reach a threshold; 0 once reached, null otherwise. */
  remainingToFree: null | number
  packagingWaived: boolean
  /** The method offers a waiver (`waivePackagingWhenFree`), even if it did not apply. */
  packagingWaivable: boolean
  displayOrder: number
}

export type RejectedShippingMethod = {
  methodId: string
  reason:
    | 'inactive'
    | 'archived'
    | 'currency_mismatch'
    | 'carrier_required'
    | 'carrier_unavailable'
    | 'carrier_destination_unsupported'
    | 'carrier_unsupported_currency'
    | 'destination_mismatch'
    | 'invalid_method'
}

export type ShippingQuoteResult = {
  destination: ShippingDestination
  eligible: ShippingMethodQuote[]
  rejected: RejectedShippingMethod[]
}

const integerAtLeastZero = (value: unknown): number | null =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null

const normalizedText = (value: unknown): null | string =>
  typeof value === 'string' && value.trim() ? value.trim() : null

/**
 * Normalise a buyer's choice into a destination, or explain exactly which field is
 * missing. A wrong city/province pair is not "not served" — it is a malformed
 * address, and treating it as "no method matches" would send the buyer to a generic
 * error instead of back to the field that is wrong.
 */
export const resolveShippingDestination = (
  input: ShippingDestinationInput | null | undefined,
):
  | { error: 'invalid_city_province_pair' | 'missing_city' | 'missing_province'; ok: false }
  | { destination: ShippingDestination; ok: true } => {
  const provinceId = typeof input?.provinceId === 'string' ? input.provinceId.trim() : ''
  const province = provinceForId(provinceId)

  if (!province) return { error: 'missing_province', ok: false }

  const rawCity = typeof input?.cityId === 'string' ? input.cityId.trim() : ''
  if (!rawCity) {
    return {
      destination: {
        cityId: null,
        cityName: null,
        provinceId: province.id,
        provinceName: province.name,
      },
      ok: true,
    }
  }

  if (!cityBelongsToProvince(rawCity, province.id)) {
    return { error: 'invalid_city_province_pair', ok: false }
  }

  return {
    destination: {
      cityId: rawCity,
      cityName: cityLabel(rawCity),
      provinceId: province.id,
      provinceName: province.name,
    },
    ok: true,
  }
}

const destinationMatches = (
  rule: ShippingDestinationRule,
  destination: ShippingDestination,
): boolean => {
  if (rule.provinceId !== destination.provinceId) return false
  // A province-wide row serves every city, including a cart that has not chosen one.
  if (!rule.cityId) return true
  // A city row cannot match a cart that only knows its province yet: the shopper may
  // be in a different city of the same province, and guessing would quote a fee for
  // an address nobody entered.
  if (!destination.cityId) return false

  return rule.cityId === destination.cityId
}

export const methodServesDestination = (
  method: Pick<ShippingMethodLike, 'availabilityMode' | 'destinations'>,
  destination: ShippingDestination,
): boolean => {
  if ((method.availabilityMode ?? 'all') === 'all') return true
  const rules = Array.isArray(method.destinations) ? method.destinations : []

  // "Selected" with no rows is an owner mistake, not "serve nobody". Quotes exclude it
  // and the admin validation refuses to save it as active.
  if (!rules.length) return false

  return rules.some((rule) => destinationMatches(rule, destination))
}

const normalizeMethod = (method: ShippingMethodLike): null | {
  freeShippingPolicy: FreeShippingPolicy
  freeShippingThreshold: null | number
  packagingFee: number
  shippingFee: number
  waivePackagingWhenFree: boolean
} => {
  const shippingFee = integerAtLeastZero(method.shippingFee)
  const packagingFee = integerAtLeastZero(method.packagingFee ?? 0)
  const policy = method.freeShippingPolicy ?? 'fixed'
  const threshold = integerAtLeastZero(method.freeShippingThreshold ?? 0)

  if (shippingFee === null || packagingFee === null) return null
  if (!FREE_SHIPPING_POLICIES.includes(policy)) return null
  if (policy === 'threshold' && (threshold === null || threshold < 0)) return null

  return {
    freeShippingPolicy: policy,
    freeShippingThreshold: policy === 'threshold' ? threshold : null,
    packagingFee,
    shippingFee,
    waivePackagingWhenFree: method.waivePackagingWhenFree === true,
  }
}

/**
 * Price one method against a merchandise subtotal.
 *
 * `merchandiseSubtotal` is *after discounts* and *before* shipping, packaging and tax:
 * a threshold is "free once the shopper has bought this much", not "free once the
 * shopper has paid us this much including postage". Each method charges its two
 * amounts once per order, never per line.
 */
export const priceShippingMethod = ({
  merchandiseSubtotal,
  method,
}: {
  merchandiseSubtotal: number
  method: ShippingMethodLike
}): null | ShippingMethodQuote => {
  if ((method.rateSource ?? 'fixed') === 'postrate') return null

  const normalized = normalizeMethod(method)
  if (normalized === null) return null
  if (!Number.isSafeInteger(merchandiseSubtotal) || merchandiseSubtotal < 0) return null

  const { freeShippingPolicy, freeShippingThreshold, packagingFee, shippingFee } = normalized
  const thresholdReached =
    freeShippingPolicy === 'always' ||
    (freeShippingPolicy === 'threshold' &&
      freeShippingThreshold !== null &&
      merchandiseSubtotal >= freeShippingThreshold)
  const shippingCharge = freeShippingPolicy === 'fixed' ? shippingFee : thresholdReached ? 0 : shippingFee
  const freeShippingApplied = shippingCharge === 0
  const packagingWaived =
    freeShippingApplied && normalized.waivePackagingWhenFree && packagingFee > 0
  const packagingCharge = packagingWaived ? 0 : packagingFee

  return {
    deliveryEstimate: normalizedText(method.deliveryEstimate),
    description: normalizedText(method.description),
    displayOrder: Number.isSafeInteger(method.displayOrder) ? Number(method.displayOrder) : 0,
    carrier: null,
    freeShippingApplied,
    freeShippingPolicy,
    freeShippingThreshold,
    methodId: String(method.id),
    name: normalizedText(method.name) ?? '',
    packagingFee: packagingCharge,
    packagingWaivable: normalized.waivePackagingWhenFree && packagingFee > 0,
    packagingWaived,
    rateSource: 'fixed',
    remainingToFree:
      freeShippingPolicy === 'threshold' && freeShippingThreshold !== null && !thresholdReached
        ? freeShippingThreshold - merchandiseSubtotal
        : freeShippingPolicy === 'threshold'
          ? 0
          : null,
    shippingFee: shippingCharge,
    total: shippingCharge + packagingCharge,
  }
}

/**
 * Every currently quotable method, in display order, plus why the others were left
 * out (for the owner's preview; the public response deliberately carries only the
 * eligible list).
 */
export const quoteShippingMethods = ({
  currency,
  destination,
  merchandiseSubtotal,
  methods,
}: {
  currency: string
  destination: ShippingDestination
  merchandiseSubtotal: number
  methods: readonly ShippingMethodLike[]
}): ShippingQuoteResult => {
  const eligible: ShippingMethodQuote[] = []
  const rejected: RejectedShippingMethod[] = []

  for (const method of methods) {
    if (method.archived === true) {
      rejected.push({ methodId: String(method.id), reason: 'archived' })
      continue
    }
    if (method.active !== true) {
      rejected.push({ methodId: String(method.id), reason: 'inactive' })
      continue
    }
    if (normalizedText(method.currency) !== currency) {
      rejected.push({ methodId: String(method.id), reason: 'currency_mismatch' })
      continue
    }
    if (!methodServesDestination(method, destination)) {
      rejected.push({ methodId: String(method.id), reason: 'destination_mismatch' })
      continue
    }

    if ((method.rateSource ?? 'fixed') === 'postrate') {
      rejected.push({ methodId: String(method.id), reason: 'carrier_required' })
      continue
    }

    const quote = priceShippingMethod({ merchandiseSubtotal, method })
    if (!quote) {
      rejected.push({ methodId: String(method.id), reason: 'invalid_method' })
      continue
    }

    eligible.push(quote)
  }

  eligible.sort(
    (a, b) =>
      a.displayOrder - b.displayOrder ||
      a.name.localeCompare(b.name, 'fa') ||
      a.methodId.localeCompare(b.methodId),
  )

  return { destination, eligible, rejected }
}

/**
 * The owner-facing summary, used by the admin list and preview. Kept here rather
 * than in a component so it reads exactly the same rules the buyer's total does.
 */
export const describeFreeShipping = (quote: ShippingMethodQuote): string => {
  if (quote.freeShippingApplied) return 'ارسال رایگان'
  if (quote.freeShippingPolicy === 'threshold' && quote.remainingToFree !== null) {
    return `${quote.remainingToFree} واحد خرد تا ارسال رایگان`
  }

  return ''
}
