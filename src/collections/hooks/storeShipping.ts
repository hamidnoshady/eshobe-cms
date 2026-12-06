import type { CollectionBeforeChangeHook } from 'payload'

import { ValidationError } from 'payload'

import { siteIdOfWrite } from './contentSameSite'

/**
 * Enabling shipping is a site-level promise: "there is at least one way to deliver
 * what I sell". The admin guard below is the friendly version of that promise; the
 * quote endpoint checks it again on every request, because a concurrent or bulk edit
 * can still leave an enabled shop with no active method and the buyer must see a
 * clear refusal rather than an order with no delivery.
 *
 * A currency change is refused while shipping is on. The alternative — silently
 * refusing every method because its amounts are in the old unit — is a shop that
 * looks open and cannot take an order; making the owner disable shipping, review the
 * methods and re-enable is the explicit path the feature asks for.
 */
export const guardStoreShipping: CollectionBeforeChangeHook = async ({
  data,
  originalDoc,
  req,
}) => {
  const next = (data ?? {}) as Record<string, unknown>
  const stored = (originalDoc ?? {}) as Record<string, unknown>
  const siteId = siteIdOfWrite(next, stored)

  if (!siteId) return data

  const nextShipping = (next.shipping ?? {}) as Record<string, unknown>
  const storedShipping = (stored.shipping ?? {}) as Record<string, unknown>
  const nextEnabled =
    typeof nextShipping.enabled === 'boolean'
      ? nextShipping.enabled
      : storedShipping.enabled === true
  const storedEnabled = storedShipping.enabled === true
  const nextCurrency = String(next.currency ?? stored.currency ?? 'IRT')
  const storedCurrency = String(stored.currency ?? nextCurrency)

  if (storedEnabled && nextCurrency !== storedCurrency) {
    throw new ValidationError({
      collection: 'store',
      errors: [
        {
          message:
            'تا وقتی ارسال فعال است نمی‌توان واحد پول را عوض کرد. ابتدا ارسال را خاموش کنید، واحد پول را تغییر دهید، روش‌های ارسال را بازبینی و ذخیره کنید و سپس دوباره ارسال را فعال کنید.',
          path: 'currency',
        },
      ],
      req,
    })
  }

  if (!nextEnabled) return data

  const { totalDocs } = await req.payload.count({
    collection: 'shipping-methods',
    overrideAccess: true,
    req,
    where: {
      and: [
        { site: { equals: siteId } },
        { active: { equals: true } },
        {
          or: [{ archived: { equals: false } }, { archived: { exists: false } }],
        },
        { currency: { equals: nextCurrency } },
      ],
    },
  })

  if (totalDocs === 0) {
    throw new ValidationError({
      collection: 'store',
      errors: [
        {
          message:
            'برای فعال‌کردن ارسال، حداقل یک روش ارسال فعال با واحد پول فعلی فروشگاه لازم است. ابتدا یک روش بسازید، پیش‌نمایش بگیرید و فعال کنید.',
          path: 'shipping.enabled',
        },
      ],
      req,
    })
  }

  return data
}
