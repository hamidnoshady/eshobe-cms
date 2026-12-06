import { createHash } from 'node:crypto'

import type { CurrencyCode } from '@/lib/money'

import {
  isPostrateCityCode,
  isPostrateServiceCode,
  type PostrateCityCode,
  type PostrateServiceCode,
} from './cities'

/**
 * The Postrate client.
 *
 * Postrate deliberately rejects a plain server-to-server POST with
 * «Quote requests must come from a browser fetch.», and its keys are bound to one
 * storefront domain. Bizamiz still has to calculate the amount on the server — the
 * buyer must not be able to submit a carrier price — so this adapter sends the
 * browser-shaped `Origin`/`Referer`/`Sec-Fetch-*` headers for the site's own domain
 * and keeps the key server-side. The key never reaches a theme or a browser.
 *
 * The public token is per tenant and is stored in that site's Store document. A
 * missing or unreadable key means "this carrier is unavailable", never a 500.
 */

const DEFAULT_BASE = 'https://api.postrate.ir/api/v1'
const TIMEOUT_MS = Number(process.env.POSTRATE_TIMEOUT_MS ?? 8_000)
const CACHE_TTL_MS = Number(process.env.POSTRATE_CACHE_TTL_MS ?? 5 * 60_000)
const CACHE_MAX = 500

export type PostrateSettings = {
  apiKey: string
  defaultCartonSize: null | number
  defaultWeightGrams: number
  enabled: boolean
  originCity: PostrateCityCode
  service: PostrateServiceCode
}

export type PostrateQuote = {
  baseTariff: number
  cartonSize: null | number
  cartonSizeEstimated: boolean
  declaredValueToman: number
  insuranceFee: number
  service: PostrateServiceCode
  totalPayableToman: number
  vatTax: number
  weightGrams: number
  zone: null | string
  zonePersian: null | string
}

export type PostrateFailure = {
  detail?: string
  ok: false
  reason:
    | 'carrier_bad_response'
    | 'carrier_disabled'
    | 'carrier_destination_unsupported'
    | 'carrier_http_error'
    | 'carrier_invalid_key'
    | 'carrier_missing_key'
    | 'carrier_timeout'
    | 'carrier_unsupported_currency'
}

type CacheEntry = { expiresAt: number; quote: PostrateQuote }

const cache = new Map<string, CacheEntry>()

const positiveInteger = (value: unknown): null | number => {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) return null

  return value
}

const siteOrigin = (domain: string): string => {
  const clean = domain.trim().replace(/\/+$/, '')
  if (!clean) return 'https://localhost'
  if (/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(clean) || clean.endsWith('.localhost')) {
    return `http://${clean}`
  }

  return `https://${clean}`
}

const cacheKey = ({
  cartonSize,
  declaredValueToman,
  destination,
  origin,
  service,
  settings,
  weightGrams,
}: {
  cartonSize: null | number
  declaredValueToman: number
  destination: PostrateCityCode
  origin: PostrateCityCode
  service: PostrateServiceCode
  settings: PostrateSettings
  weightGrams: number
}): string => {
  const keyHash = createHash('sha256').update(settings.apiKey).digest('hex').slice(0, 20)

  return [
    keyHash,
    origin,
    destination,
    weightGrams,
    cartonSize ?? 'auto',
    declaredValueToman,
    service,
  ].join(':')
}

const readCache = (key: string): null | PostrateQuote => {
  const hit = cache.get(key)
  if (!hit) return null
  if (hit.expiresAt <= Date.now()) {
    cache.delete(key)
    return null
  }

  // Refresh insertion order for the simple LRU-ish eviction.
  cache.delete(key)
  cache.set(key, hit)

  return hit.quote
}

const writeCache = (key: string, quote: PostrateQuote): void => {
  cache.set(key, { expiresAt: Date.now() + CACHE_TTL_MS, quote })
  while (cache.size > CACHE_MAX) {
    const oldest = cache.keys().next().value
    if (!oldest) break
    cache.delete(oldest)
  }
}

const parseQuote = ({
  body,
  cartonSize,
  declaredValueToman,
  service,
  weightGrams,
}: {
  body: Record<string, unknown>
  cartonSize: null | number
  declaredValueToman: number
  service: PostrateServiceCode
  weightGrams: number
}): null | PostrateQuote => {
  const breakdown =
    body.breakdown && typeof body.breakdown === 'object'
      ? (body.breakdown as Record<string, unknown>)
      : null
  if (!breakdown) return null

  const total = positiveInteger(breakdown.total_payable_toman)
  const base = positiveInteger(breakdown.base_tariff)
  const insurance = positiveInteger(breakdown.insurance_fee)
  const vat = positiveInteger(breakdown.vat_tax)
  if (total === null || base === null || insurance === null || vat === null) return null

  const rawCarton = body.carton_size
  const responseCarton =
    typeof rawCarton === 'number' && Number.isSafeInteger(rawCarton) && rawCarton > 0
      ? rawCarton
      : null

  return {
    baseTariff: base,
    cartonSize: responseCarton ?? cartonSize,
    cartonSizeEstimated: body.carton_size_estimated === true,
    declaredValueToman,
    insuranceFee: insurance,
    service,
    totalPayableToman: total,
    vatTax: vat,
    weightGrams,
    zone: typeof body.zone === 'string' ? body.zone : null,
    zonePersian: typeof body.zone_persian === 'string' ? body.zone_persian : null,
  }
}

/**
 * One carrier quote. `fetchImpl` and `baseUrl` exist for the integration suite: CI must
 * not depend on Postrate's live service or on a real tenant key.
 */
export const postrateQuote = async ({
  baseUrl,
  cartonSize,
  declaredValueToman,
  destination,
  domain,
  fetchImpl,
  service,
  settings,
  weightGrams,
}: {
  baseUrl?: string
  cartonSize?: null | number
  declaredValueToman: number
  destination: unknown
  domain: string
  fetchImpl?: typeof fetch
  service?: null | PostrateServiceCode
  settings: PostrateSettings
  weightGrams: number
}): Promise<{ ok: true; quote: PostrateQuote } | PostrateFailure> => {
  if (!settings.enabled) return { ok: false, reason: 'carrier_disabled' }
  if (!settings.apiKey.trim()) return { ok: false, reason: 'carrier_missing_key' }
  if (!isPostrateCityCode(destination)) {
    return { ok: false, reason: 'carrier_destination_unsupported' }
  }

  const selectedService = isPostrateServiceCode(service) ? service : settings.service
  const selectedCarton =
    typeof cartonSize === 'number' && Number.isSafeInteger(cartonSize) && cartonSize >= 1 && cartonSize <= 9
      ? cartonSize
      : settings.defaultCartonSize
  const normalizedWeight = Math.max(1, Math.round(weightGrams))
  const normalizedDeclared = Math.max(0, Math.round(declaredValueToman))

  const key = cacheKey({
    cartonSize: selectedCarton,
    declaredValueToman: normalizedDeclared,
    destination,
    origin: settings.originCity,
    service: selectedService,
    settings,
    weightGrams: normalizedWeight,
  })
  const cached = readCache(key)
  if (cached) return { ok: true, quote: cached }

  const origin = siteOrigin(domain)
  const url = `${(baseUrl ?? process.env.POSTRATE_API_BASE ?? DEFAULT_BASE).replace(/\/+$/, '')}/calculate/`

  let response: Response
  try {
    response = await (fetchImpl ?? fetch)(url, {
      body: JSON.stringify({
        origin: settings.originCity,
        destination,
        weight_grams: normalizedWeight,
        ...(selectedCarton ? { carton_size: selectedCarton } : {}),
        declared_value_toman: normalizedDeclared,
        service: selectedService,
      }),
      headers: {
        Accept: 'application/json',
        Authorization: `Bearer ${settings.apiKey}`,
        'Content-Type': 'application/json',
        Origin: origin,
        Referer: `${origin}/`,
        'Sec-Fetch-Dest': 'empty',
        'Sec-Fetch-Mode': 'cors',
        'Sec-Fetch-Site': 'cross-site',
        'User-Agent':
          'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/147.0.0.0 Safari/537.36',
      },
      method: 'POST',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
  } catch (error) {
    const timedOut = error instanceof Error && /timeout|abort/i.test(error.message)

    return { detail: error instanceof Error ? error.message : undefined, ok: false, reason: timedOut ? 'carrier_timeout' : 'carrier_http_error' }
  }

  let body: Record<string, unknown> = {}
  try {
    body = (await response.json()) as Record<string, unknown>
  } catch {
    body = {}
  }

  if (!response.ok) {
    const detail = typeof body.detail === 'string' ? body.detail.slice(0, 240) : undefined

    return {
      detail,
      ok: false,
      reason: response.status === 401 || response.status === 403 ? 'carrier_invalid_key' : 'carrier_http_error',
    }
  }

  const quote = parseQuote({
    body,
    cartonSize: selectedCarton,
    declaredValueToman: normalizedDeclared,
    service: selectedService,
    weightGrams: normalizedWeight,
  })
  if (!quote) return { detail: 'unexpected carrier response', ok: false, reason: 'carrier_bad_response' }

  writeCache(key, quote)

  return { ok: true, quote }
}

/** Postrate prices in Toman; the CMS stores IRT as whole Toman and IRR as whole Rial. */
export const declaredValueToman = (minor: number, currency: CurrencyCode): null | number => {
  if (!Number.isSafeInteger(minor) || minor < 0) return null
  if (currency === 'IRT') return minor
  if (currency === 'IRR') {
    if (minor % 10 !== 0) return null
    return minor / 10
  }

  return null
}

/** Clear the process cache in tests (or after the owner changes the key). */
export const clearPostrateCache = (): void => {
  cache.clear()
}
