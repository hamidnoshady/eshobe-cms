import type { CollectionBeforeChangeHook, CollectionBeforeValidateHook, PayloadRequest } from 'payload'

import { ValidationError } from 'payload'

import { isPlatformAdmin } from '@/access/platformAdmin'
import { idOf } from '@/lib/ids'
import { cityBelongsToProvince, provinceForId } from '@/lib/iran-regions'
import {
  FREE_SHIPPING_POLICIES,
  SHIPPING_AVAILABILITY_MODES,
} from '@/lib/shipping'
import { isPostrateCityCode, isPostrateServiceCode } from '@/postrate/cities'
import { postrateSettingsForSite } from '@/postrate/settings'

import { failField, siteIdOfWrite } from './contentSameSite'

const integerAtLeastZero = (value: unknown): boolean =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0

const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '')

const storeForSite = async (req: PayloadRequest, siteId: string) => {
  const { docs } = await req.payload.find({
    collection: 'store',
    depth: 0,
    limit: 1,
    overrideAccess: true,
    pagination: false,
    req,
    where: { site: { equals: siteId } },
  })

  return docs[0] as
    | undefined
    | {
        currency?: null | string
        shipping?: { enabled?: boolean | null } | null
      }
}

const siteCurrencyFor = async (req: PayloadRequest, siteId: string): Promise<string> => {
  const store = await storeForSite(req, siteId)

  return String(store?.currency ?? 'IRT')
}

const shippingEnabledFor = async (req: PayloadRequest, siteId: string): Promise<boolean> => {
  const store = await storeForSite(req, siteId)

  return store?.shipping?.enabled === true
}

const otherActiveMethods = (req: PayloadRequest, siteId: string, excludeId: null | string) =>
  req.payload.count({
    collection: 'shipping-methods',
    overrideAccess: true,
    req,
    where: {
      and: [
        { site: { equals: siteId } },
        ...(excludeId ? [{ id: { not_equals: excludeId } }] : []),
        { active: { equals: true } },
        {
          or: [
            { archived: { equals: false } },
            { archived: { exists: false } },
          ],
        },
      ],
    },
  })

const nextDisplayOrder = async (req: PayloadRequest, siteId: string): Promise<number> => {
  const { docs } = await req.payload.find({
    collection: 'shipping-methods',
    depth: 0,
    limit: 1,
    overrideAccess: true,
    pagination: false,
    req,
    sort: '-displayOrder',
    where: { site: { equals: siteId } },
  })
  const top = Number((docs[0] as { displayOrder?: number } | undefined)?.displayOrder ?? 0)

  return Number.isSafeInteger(top) && top >= 0 ? top + 10 : 10
}

const validateDestinations = (
  destinations: unknown,
): { cityId: null | string; provinceId: string }[] | { error: string } => {
  if (!Array.isArray(destinations) || destinations.length === 0) {
    return { error: 'برای «مقصدهای انتخابی» حداقل یک استان یا شهر اضافه کنید.' }
  }
  if (destinations.length > 200) {
    return { error: 'حداکثر ۲۰۰ مقصد برای یک روش ارسال مجاز است.' }
  }

  const seen = new Set<string>()
  const rows: { cityId: null | string; provinceId: string }[] = []

  for (const raw of destinations) {
    if (!raw || typeof raw !== 'object') return { error: 'یکی از مقصدها معتبر نیست.' }

    const row = raw as Record<string, unknown>
    const provinceId = text(row.provinceId).toLowerCase()
    const cityId = text(row.cityId).toLowerCase() || null
    const province = provinceForId(provinceId)

    if (!province) return { error: 'استان یکی از مقصدها معتبر نیست.' }
    if (cityId && !cityBelongsToProvince(cityId, province.id)) {
      return { error: `شهر انتخاب‌شده با استان «${province.name}» هم‌خوانی ندارد.` }
    }

    const key = `${province.id}:${cityId ?? '*'}`
    if (seen.has(key)) continue
    seen.add(key)
    rows.push({ cityId, provinceId: province.id })
  }

  return rows
}

/**
 * Server-side validation for the owner form *and* every REST/Local write.
 *
 * Payload's `required` on a localized field is enforced per locale and cannot express
 * "one of these two fields only when a third is `threshold`". The checks here are the
 * rules the calculator relies on, so a method that could not quote correctly cannot be
 * saved as active through any door.
 */
export const validateShippingMethod: CollectionBeforeValidateHook = async ({
  collection,
  data,
  operation,
  originalDoc,
  req,
}) => {
  const row = (data ?? {}) as Record<string, unknown>
  const stored = (originalDoc ?? {}) as Record<string, unknown>
  const errors: { message: string; path: string }[] = []
  const siteId = siteIdOfWrite(row, stored)

  if (!siteId) {
    failField(collection, req, [{ message: 'روش ارسال باید به یک سایت تعلق داشته باشد.', path: 'site' }])
  }

  const name = text(row.name ?? stored.name)
  if (!name) errors.push({ message: 'نام روش ارسال الزامی است.', path: 'name' })
  if (name.length > 120) errors.push({ message: 'نام روش ارسال حداکثر ۱۲۰ نویسه است.', path: 'name' })
  if (text(row.deliveryEstimate).length > 120) {
    errors.push({ message: 'زمان تحویل حداکثر ۱۲۰ نویسه است.', path: 'deliveryEstimate' })
  }
  if (text(row.description).length > 1000) {
    errors.push({ message: 'توضیح روش ارسال حداکثر ۱۰۰۰ نویسه است.', path: 'description' })
  }

  const mode = row.availabilityMode ?? stored.availabilityMode ?? 'all'
  if (!SHIPPING_AVAILABILITY_MODES.includes(mode as never)) {
    errors.push({ message: 'نوع دسترسی مقصد معتبر نیست.', path: 'availabilityMode' })
  }

  const rateSource = row.rateSource ?? stored.rateSource ?? 'fixed'
  if (rateSource !== 'fixed' && rateSource !== 'postrate') {
    errors.push({ message: 'منبع نرخ ارسال معتبر نیست.', path: 'rateSource' })
  }
  if (rateSource === 'postrate') {
    const service = row.postrateService ?? stored.postrateService
    const carton = row.postrateCartonSize ?? stored.postrateCartonSize
    if (service !== undefined && service !== null && !isPostrateServiceCode(service)) {
      errors.push({ message: 'سرویس پست‌ریت معتبر نیست.', path: 'postrateService' })
    }
    if (carton !== undefined && carton !== null && carton !== '') {
      const parsed = Number(carton)
      if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > 9) {
        errors.push({ message: 'سایز کارتن باید بین ۱ تا ۹ باشد.', path: 'postrateCartonSize' })
      }
    }
  }

  const shippingFee = row.shippingFee ?? stored.shippingFee ?? 0
  const packagingFee = row.packagingFee ?? stored.packagingFee ?? 0
  if (!integerAtLeastZero(shippingFee)) {
    errors.push({ message: 'هزینه ارسال باید عدد صحیح غیرمنفی در واحد خرد باشد.', path: 'shippingFee' })
  }
  if (!integerAtLeastZero(packagingFee)) {
    errors.push({ message: 'هزینه بسته‌بندی باید عدد صحیح غیرمنفی در واحد خرد باشد.', path: 'packagingFee' })
  }

  const policy = row.freeShippingPolicy ?? stored.freeShippingPolicy ?? 'fixed'
  if (!FREE_SHIPPING_POLICIES.includes(policy as never)) {
    errors.push({ message: 'سیاست ارسال رایگان معتبر نیست.', path: 'freeShippingPolicy' })
  }
  if (policy === 'threshold') {
    const threshold = row.freeShippingThreshold ?? stored.freeShippingThreshold
    if (!integerAtLeastZero(threshold)) {
      errors.push({
        message: 'برای ارسال رایگان مشروط، آستانهٔ مبلغ کالا را به عدد صحیح غیرمنفی وارد کنید.',
        path: 'freeShippingThreshold',
      })
    }
  }

  const destinations = row.destinations ?? stored.destinations
  if (mode === 'selected') {
    const result = validateDestinations(destinations)
    if ('error' in result) {
      errors.push({ message: result.error, path: 'destinations' })
    } else {
      // Normalise ids and drop duplicates so the calculator and the admin badge agree.
      row.destinations = result
    }
  }

  if (row.archived === true && row.active === true) {
    errors.push({ message: 'روش ارسال بایگانی‌شده نمی‌تواند فعال باشد.', path: 'active' })
  }

  const displayOrder = row.displayOrder
  if (displayOrder !== undefined && displayOrder !== null && !integerAtLeastZero(displayOrder)) {
    errors.push({ message: 'ترتیب نمایش باید عدد صحیح غیرمنفی باشد.', path: 'displayOrder' })
  }

  const siteCurrency = siteId ? await siteCurrencyFor(req, siteId) : 'IRT'
  const storedCurrency = text(row.currency ?? stored.currency)
  const reviewConfirmed = row.currencyReviewConfirmed === true
  const effectiveActive =
    typeof row.active === 'boolean' ? row.active : stored.active === true
  const effectiveArchived =
    typeof row.archived === 'boolean' ? row.archived : stored.archived === true
  const willBeActive = effectiveActive && !effectiveArchived

  if (operation === 'create' && willBeActive) {
    errors.push({ message: 'روش ارسال تازه باید ابتدا غیرفعال ذخیره شود.', path: 'active' })
  }
  if (
    operation === 'update' &&
    storedCurrency &&
    storedCurrency !== siteCurrency &&
    willBeActive &&
    !reviewConfirmed
  ) {
    errors.push({
      message:
        'واحد پول سایت تغییر کرده است. ابتدا مبالغ را بازبینی کنید و کادر «بازبینی واحد پول» را بزنید، سپس روش را فعال کنید.',
      path: 'currencyReviewConfirmed',
    })
  }

  if (errors.length) failField(collection, req, errors)

  return data
}

/**
 * The write-time side of the same rules: derive the currency, start every new method
 * inactive, keep archive and activation consistent, and refuse the transition that
 * would leave an enabled shop with no way to ship.
 */
export const normalizeShippingMethod: CollectionBeforeChangeHook = async ({
  collection,
  data,
  operation,
  originalDoc,
  req,
}) => {
  const row = (data ?? {}) as Record<string, unknown>
  const stored = (originalDoc ?? {}) as Record<string, unknown>
  const result = { ...row }
  const siteId = siteIdOfWrite(result, stored)

  if (!siteId) return result

  if (operation === 'create') {
    result.active = false
    result.archived = false
    if (result.displayOrder === undefined || result.displayOrder === null) {
      result.displayOrder = await nextDisplayOrder(req, siteId)
    }
  }

  if (result.archived === true) result.active = false

  if ((result.rateSource ?? stored.rateSource ?? 'fixed') === 'postrate') {
    // A live carrier rate is not a fixed price and cannot also be "free above X":
    // one source of truth for the shipping charge.
    result.freeShippingPolicy = 'fixed'
    result.freeShippingThreshold = null
    result.waivePackagingWhenFree = false
    result.shippingFee = 0
  }

  const siteCurrency = await siteCurrencyFor(req, siteId)
  if (operation === 'create' || result.currencyReviewConfirmed === true) {
    result.currency = siteCurrency
  }

  const hadActive = stored.active === true && stored.archived !== true
  const effectiveActive =
    typeof result.active === 'boolean' ? result.active : stored.active === true
  const effectiveArchived =
    typeof result.archived === 'boolean' ? result.archived : stored.archived === true
  const willBeActive = effectiveActive === true && effectiveArchived !== true

  if (willBeActive && (result.rateSource ?? stored.rateSource ?? 'fixed') === 'postrate') {
    const postrate = await postrateSettingsForSite(req, siteId)
    if (!postrate.enabled || !postrate.apiKey || !isPostrateCityCode(postrate.originCity)) {
      throw new ValidationError({
        collection: collection.slug,
        errors: [
          {
            message:
              'برای فعال‌کردن روش نرخ زندهٔ پست، ابتدا در تنظیمات فروشگاه کلید API پست‌ریت و شهر مبدأ را وارد و پست‌ریت را فعال کنید.',
            path: 'active',
          },
        ],
        req,
      })
    }
  }

  if (hadActive && !willBeActive && (await shippingEnabledFor(req, siteId))) {
    const { totalDocs } = await otherActiveMethods(req, siteId, idOf(stored.id) ?? idOf(result.id))
    if (totalDocs === 0) {
      throw new ValidationError({
        collection: collection.slug,
        errors: [
          {
            message:
              'این آخرین روش ارسال فعال است. برای غیرفعال یا بایگانی کردن آن، ابتدا از تنظیمات فروشگاه ارسال را خاموش کنید.',
            path: 'active',
          },
        ],
        req,
      })
    }
  }

  if (result.currencyReviewConfirmed === true && result.active === true) {
    result.currency = siteCurrency
  }
  result.currencyReviewConfirmed = false

  return result
}

/**
 * A helpful count for the Store settings screen and the email/support answer:
 * methods that would not quote until the owner reviews them after a currency change.
 */
export const shippingMethodsNeedingReview = async (
  req: PayloadRequest,
  siteId: string,
): Promise<number> => {
  const currency = await siteCurrencyFor(req, siteId)
  const { totalDocs } = await req.payload.count({
    collection: 'shipping-methods',
    overrideAccess: true,
    req,
    where: {
      and: [
        { site: { equals: siteId } },
        { archived: { not_equals: true } },
        { currency: { not_equals: currency } },
      ],
    },
  })

  return totalDocs
}

/** Re-exported for the owner panel; it is the same rule the admin list shows. */
export const canManageShippingForSite = (
  user: null | { role?: string; tenants?: { role?: string; tenant?: unknown }[] },
  siteId: string,
): boolean =>
  isPlatformAdmin(user) ||
  Boolean(
    user?.tenants?.some(
      (row) =>
        idOf(row.tenant) === siteId && (row.role === 'owner' || row.role === 'editor'),
    ),
  )
