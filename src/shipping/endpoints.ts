import type { Endpoint, PayloadRequest } from 'payload'

import { addDataAndFileToRequest } from 'payload'

import { isPlatformAdmin } from '@/access/platformAdmin'
import { idOf } from '@/lib/ids'
import { resolveShippingDestination, methodServesDestination, priceShippingMethod } from '@/lib/shipping'

import { canManageShippingForSite } from '@/collections/hooks/shippingMethods'
import { postrateCityForIranCityId } from '@/postrate/cities'
import { declaredValueToman, postrateQuote } from '@/postrate/client'
import { postrateSettingsForSite } from '@/postrate/settings'

/**
 * The small actions that are not a plain Create/Save, kept as Payload collection
 * endpoints so they run under the same session, the same tenant scope and the same
 * `beforeValidate`/`beforeChange` hooks as a native admin save.
 *
 * The first path segment is the collection slug (`shipping-methods`), so these are
 * collection endpoints rather than top-level ones — a top-level `/shipping-methods/...`
 * would never route (see CLAUDE.md).
 */

const noStore = { 'cache-control': 'no-store' }

const json = (payload: Record<string, unknown>, status = 200): Response =>
  Response.json(payload, { headers: noStore, status })

const body = async (req: PayloadRequest): Promise<Record<string, unknown>> => {
  await addDataAndFileToRequest(req)

  return (req.data ?? {}) as Record<string, unknown>
}

const storeSettings = async (req: PayloadRequest, siteId: string) => {
  const { docs } = await req.payload.find({
    collection: 'store',
    depth: 0,
    limit: 1,
    overrideAccess: true,
    pagination: false,
    req,
    where: { site: { equals: siteId } },
  })

  return docs[0] as undefined | { currency?: null | string; shipping?: { enabled?: boolean | null } | null }
}

const siteFor = async (req: PayloadRequest, siteId: string) => {
  const site = await req.payload.findByID({
    collection: 'sites',
    depth: 0,
    disableErrors: true,
    id: siteId,
    overrideAccess: true,
    req,
  })

  return (site as null | Record<string, unknown>) ?? null
}

const userCanManage = (req: PayloadRequest, siteId: string): boolean =>
  canManageShippingForSite(req.user as Parameters<typeof canManageShippingForSite>[0], siteId)

/**
 * `POST /api/shipping-methods/preview`
 *
 * The owner's preview is evaluated by the same calculator checkout uses. It accepts
 * the *current form values* as well as a stored id, so a method can be priced before
 * it is saved; nothing here writes, activates, publishes or creates an order.
 * Public quotes never use this path — they load catalog prices and saved method rows
 * only.
 */
export const previewShippingMethod: Endpoint['handler'] = async (req) => {
  if (!req.user) return json({ message: 'برای پیش‌نمایش باید وارد شده باشید.' }, 401)

  const input = await body(req)
  const id = typeof input.id === 'string' ? input.id : ''
  const draft =
    input.draft && typeof input.draft === 'object' && !Array.isArray(input.draft)
      ? (input.draft as Record<string, unknown>)
      : null

  if (!id && !draft) return json({ message: 'روش ارسال برای پیش‌نمایش مشخص نیست.' }, 400)

  let stored: Record<string, unknown> | null = null
  if (id) {
    stored = (await req.payload.findByID({
      collection: 'shipping-methods',
      depth: 0,
      disableErrors: true,
      id,
      overrideAccess: false,
      req,
    })) as unknown as null | Record<string, unknown>
    if (!stored) return json({ message: 'روش ارسال پیدا نشد.' }, 404)
  }

  const siteId = idOf(draft?.site) ?? idOf(stored?.site)
  if (!siteId || !userCanManage(req, siteId)) {
    return json({ message: 'به این فروشگاه دسترسی ندارید.' }, 403)
  }

  const sample =
    input.sample && typeof input.sample === 'object' && !Array.isArray(input.sample)
      ? (input.sample as Record<string, unknown>)
      : {}
  const destination = resolveShippingDestination({
    cityId: sample.cityId,
    provinceId: sample.provinceId,
  })
  if (!destination.ok) {
    return json(
      {
        message:
          destination.error === 'invalid_city_province_pair'
            ? 'شهر انتخاب‌شده با استان هم‌خوانی ندارد.'
            : 'استان مقصد نمونه را انتخاب کنید.',
        ok: false,
      },
      400,
    )
  }

  const subtotal = Number(sample.merchandiseSubtotal ?? 0)
  if (!Number.isSafeInteger(subtotal) || subtotal < 0) {
    return json({ message: 'مبلغ نمونه باید عدد صحیح غیرمنفی در واحد خرد باشد.' }, 400)
  }

  const store = await storeSettings(req, siteId)
  const siteCurrency = String(store?.currency ?? 'IRT')
  const method = {
    active: true,
    archived: false,
    availabilityMode: 'all',
    currency: siteCurrency,
    deliveryEstimate: null,
    description: null,
    displayOrder: 0,
    freeShippingPolicy: 'fixed',
    freeShippingThreshold: null,
    id: id || 'preview',
    name: 'پیش‌نمایش',
    packagingFee: 0,
    shippingFee: 0,
    waivePackagingWhenFree: false,
    ...(stored ?? {}),
    ...(draft ?? {}),
  } as Parameters<typeof priceShippingMethod>[0]['method']

  const currencyMismatch = String(method.currency ?? '') !== siteCurrency
  const serves = methodServesDestination(method, destination.destination)
  const isPostrate = (method as { rateSource?: string }).rateSource === 'postrate'
  const postrate = await postrateSettingsForSite(req, siteId)
  const postrateCity = postrateCityForIranCityId(destination.destination.cityId)
  const weightGrams = Math.max(
    1,
    Number.isSafeInteger(Number(sample.weightGrams))
      ? Number(sample.weightGrams)
      : postrate.defaultWeightGrams,
  )
  const declaredToman = declaredValueToman(subtotal, siteCurrency as never)

  let carrier: null | Record<string, unknown> = null
  let carrierReason: null | string = null
  let quote: ReturnType<typeof priceShippingMethod> = null

  if (isPostrate) {
    if (currencyMismatch) {
      carrierReason = 'واحد پول روش با واحد پول فروشگاه یکی نیست.'
    } else if (!serves) {
      carrierReason = 'این روش برای مقصد نمونه تعریف نشده است.'
    } else if (!postrate.enabled || !postrate.apiKey) {
      carrierReason = 'پست‌ریت در تنظیمات فروشگاه فعال یا کامل نشده است.'
    } else if (!postrateCity) {
      carrierReason = 'پست‌ریت برای این شهر نرخ ندارد؛ یکی از شهرهای پشتیبانی‌شده را انتخاب کنید.'
    } else if (declaredToman === null) {
      carrierReason = 'واحد پول فروشگاه برای پست‌ریت پشتیبانی نمی‌شود.'
    } else {
      const priced = await postrateQuote({
        cartonSize:
          typeof (method as { postrateCartonSize?: unknown }).postrateCartonSize === 'number'
            ? Number((method as { postrateCartonSize?: number }).postrateCartonSize)
            : typeof (method as { postrateCartonSize?: unknown }).postrateCartonSize === 'string'
              ? Number((method as { postrateCartonSize?: string }).postrateCartonSize)
              : postrate.defaultCartonSize,
        declaredValueToman: declaredToman,
        destination: postrateCity.code,
        domain: String((await siteFor(req, siteId))?.domain ?? ''),
        service:
          (method as { postrateService?: string }).postrateService === 'sefareshi'
            ? 'sefareshi'
            : postrate.service,
        settings: postrate,
        weightGrams,
      })
      if (!priced.ok) carrierReason = 'نرخ پست‌ریت در دسترس نیست.'
      else {
        carrier = priced.quote as unknown as Record<string, unknown>
        const shippingFee =
          siteCurrency === 'IRR' ? priced.quote.totalPayableToman * 10 : priced.quote.totalPayableToman
        const packagingFee = Number((method as { packagingFee?: number }).packagingFee ?? 0)
        quote = {
          carrier: priced.quote,
          deliveryEstimate: null,
          description: null,
          displayOrder: 0,
          freeShippingApplied: shippingFee === 0,
          freeShippingPolicy: 'fixed',
          freeShippingThreshold: null,
          methodId: id || 'preview',
          name: String(method.name ?? 'پیش‌نمایش'),
          packagingFee,
          packagingWaivable: false,
          packagingWaived: false,
          rateSource: 'postrate',
          remainingToFree: null,
          shippingFee,
          total: shippingFee + packagingFee,
        }
      }
    }
  } else {
    quote = priceShippingMethod({ merchandiseSubtotal: subtotal, method })
  }

  const reasons: string[] = []
  if (method.archived === true) reasons.push('روش بایگانی شده است و در استعلام خرید نمی‌آید.')
  if (method.active !== true) reasons.push('روش غیرفعال است و تا فعال نشود در خرید نمایش داده نمی‌شود.')
  if (currencyMismatch) {
    reasons.push(
      `واحد پول روش (${String(method.currency)}) با واحد پول فروشگاه (${siteCurrency}) یکی نیست؛ ابتدا مبالغ را بازبینی و ذخیره کنید.`,
    )
  }
  if (!serves) reasons.push('این روش برای استان/شهر انتخاب‌شده در نمونه تعریف نشده است.')
  if (carrierReason) reasons.push(carrierReason)

  return json({
    carrier,
    currency: siteCurrency,
    currencyMismatch,
    destination: destination.destination,
    eligible: Boolean(quote && serves && method.active === true && method.archived !== true && !currencyMismatch),
    methodCurrency: String(method.currency ?? ''),
    methodId: id || null,
    mode: draft ? 'draft' : 'saved',
    ok: true,
    quote,
    reasons,
    siteCurrency,
    source: draft ? 'unsaved-form-values' : 'saved-configuration',
    subtotal,
    weightGrams,
  })
}

const uniqueCopy = (name: unknown, suffix: string): string => {
  const value = typeof name === 'string' && name.trim() ? name.trim() : 'روش ارسال'
  return value.endsWith(suffix) ? value : `${value}${suffix}`
}

/**
 * `POST /api/shipping-methods/:id/duplicate`
 *
 * A copy is a *new draft*: inactive, unarchived, placed at the end of the list. The
 * localized text is copied for every locale the site serves, because a copy that only
 * speaks Persian on a bilingual store is a half-created method.
 */
export const duplicateShippingMethod: Endpoint['handler'] = async (req) => {
  if (!req.user) return json({ message: 'برای تکثیر باید وارد شده باشید.' }, 401)

  const rawId = req.routeParams?.id
  const id = Array.isArray(rawId) ? rawId[0] : String(rawId ?? '')
  if (!id) return json({ message: 'روش ارسال مشخص نیست.' }, 400)

  const stored = (await req.payload.findByID({
    collection: 'shipping-methods',
    depth: 0,
    disableErrors: true,
    id,
    overrideAccess: false,
    req,
  })) as unknown as null | Record<string, unknown>
  if (!stored) return json({ message: 'روش ارسال پیدا نشد.' }, 404)

  const siteId = idOf(stored.site)
  if (!siteId || !userCanManage(req, siteId)) {
    return json({ message: 'به این فروشگاه دسترسی ندارید.' }, 403)
  }

  const site = await siteFor(req, siteId)
  const availableLocales = Array.isArray(site?.availableLocales)
    ? site.availableLocales.filter((value): value is string => typeof value === 'string' && Boolean(value))
    : []
  const defaultLocale =
    typeof site?.defaultLocale === 'string' && site.defaultLocale
      ? site.defaultLocale
      : availableLocales[0] ?? 'fa'
  const locales = availableLocales.length ? availableLocales : [defaultLocale]

  const localized = new Map<string, Record<string, unknown>>()
  for (const locale of locales) {
    const doc = (await req.payload.findByID({
      collection: 'shipping-methods',
      depth: 0,
      disableErrors: true,
      id,
      locale: locale as 'fa',
      overrideAccess: false,
      req,
    })) as unknown as null | Record<string, unknown>
    if (doc) localized.set(locale, doc)
  }

  const source = localized.get(defaultLocale) ?? stored
  const copySuffix = ' (کپی)'
  const base = {
    active: false,
    archived: false,
    availabilityMode: source.availabilityMode ?? 'all',
    currencyReviewConfirmed: false,
    deliveryEstimate: source.deliveryEstimate ?? undefined,
    description: source.description ?? undefined,
    destinations: Array.isArray(source.destinations)
      ? source.destinations.map((row) => {
          const destination = row as Record<string, unknown>
          return {
            cityId: destination.cityId ?? undefined,
            provinceId: destination.provinceId ?? undefined,
          }
        })
      : undefined,
    freeShippingPolicy: source.freeShippingPolicy ?? 'fixed',
    freeShippingThreshold: source.freeShippingThreshold ?? undefined,
    name: uniqueCopy(source.name, copySuffix),
    postrateCartonSize: source.postrateCartonSize ?? undefined,
    postrateService: source.postrateService ?? undefined,
    rateSource: source.rateSource ?? 'fixed',
    packagingFee: source.packagingFee ?? 0,
    shippingFee: source.shippingFee ?? 0,
    site: siteId,
    waivePackagingWhenFree: source.waivePackagingWhenFree === true,
  }

  const created = (await req.payload.create({
    collection: 'shipping-methods',
    data: base as never,
    depth: 0,
    locale: defaultLocale as 'fa',
    overrideAccess: false,
    req,
  })) as unknown as Record<string, unknown>

  for (const locale of locales) {
    if (locale === defaultLocale) continue
    const doc = localized.get(locale)
    if (!doc) continue
    await req.payload.update({
      collection: 'shipping-methods',
      data: {
        deliveryEstimate: doc.deliveryEstimate ?? undefined,
        description: doc.description ?? undefined,
        name: uniqueCopy(doc.name, copySuffix),
      } as never,
      id: String(created.id),
      locale: locale as 'fa',
      overrideAccess: false,
      req,
    })
  }

  return json({ id: String(created.id), ok: true })
}

/**
 * `POST /api/shipping-methods/:id/move` body `{ direction: 'up' | 'down' }`
 *
 * Reordering rewrites `displayOrder` for the affected rows. It is the one operation
 * that is easier in a small endpoint than in the native edit form — a numeric field
 * cannot tell you "swap with the row above".
 */
export const moveShippingMethod: Endpoint['handler'] = async (req) => {
  if (!req.user) return json({ message: 'برای جابه‌جایی باید وارد شده باشید.' }, 401)

  const rawId = req.routeParams?.id
  const id = Array.isArray(rawId) ? rawId[0] : String(rawId ?? '')
  const input = await body(req)
  const direction = input.direction === 'up' ? 'up' : input.direction === 'down' ? 'down' : null
  if (!id || !direction) return json({ message: 'جهت جابه‌جایی معتبر نیست.' }, 400)

  const stored = (await req.payload.findByID({
    collection: 'shipping-methods',
    depth: 0,
    disableErrors: true,
    id,
    overrideAccess: false,
    req,
  })) as unknown as null | Record<string, unknown>
  if (!stored) return json({ message: 'روش ارسال پیدا نشد.' }, 404)

  const siteId = idOf(stored.site)
  if (!siteId || !userCanManage(req, siteId)) {
    return json({ message: 'به این فروشگاه دسترسی ندارید.' }, 403)
  }

  const { docs } = await req.payload.find({
    collection: 'shipping-methods',
    depth: 0,
    limit: 200,
    overrideAccess: false,
    pagination: false,
    req,
    sort: 'displayOrder',
    where: {
      and: [
        { site: { equals: siteId } },
        {
          or: [{ archived: { equals: false } }, { archived: { exists: false } }],
        },
      ],
    },
  })

  const rows = docs as unknown as Record<string, unknown>[]
  const index = rows.findIndex((row) => String(row.id) === id)
  if (index === -1) return json({ message: 'روش ارسال پیدا نشد.' }, 404)

  const target = direction === 'up' ? index - 1 : index + 1
  if (target < 0 || target >= rows.length) {
    return json({ message: 'بیش از این نمی‌توان جابه‌جا کرد.', ok: true, moved: false })
  }

  const reordered = [...rows]
  const [current] = reordered.splice(index, 1)
  reordered.splice(target, 0, current!)

  const updated: { displayOrder: number; id: string }[] = []
  for (let position = 0; position < reordered.length; position += 1) {
    const row = reordered[position]!
    const nextOrder = (position + 1) * 10
    if (Number(row.displayOrder) === nextOrder) continue

    await req.payload.update({
      collection: 'shipping-methods',
      data: { displayOrder: nextOrder },
      id: String(row.id),
      overrideAccess: false,
      req,
    })
    updated.push({ displayOrder: nextOrder, id: String(row.id) })
  }

  return json({ moved: true, ok: true, order: updated })
}

export const shippingMethodEndpoints: Endpoint[] = [
  { handler: previewShippingMethod, method: 'post', path: '/preview' },
  { handler: duplicateShippingMethod, method: 'post', path: '/:id/duplicate' },
  { handler: moveShippingMethod, method: 'post', path: '/:id/move' },
]

/** The platform-admin escape hatch is in the hook helper; exported here for the UI. */
export const shippingAdminAllowed = (req: PayloadRequest, siteId: string): boolean =>
  isPlatformAdmin(req.user) || userCanManage(req, siteId)
