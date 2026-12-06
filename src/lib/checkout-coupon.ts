import type { PayloadRequest } from 'payload'

import type { Coupon } from '@/payload-types'

/**
 * One buyer-supplied coupon code, resolved against this site's own coupon book.
 *
 * The code is the only thing the body contributes. Amount, window, usage ceiling and
 * product restriction all come from the row — the same rule as the product price. A
 * refund restores usage in `settleStock`, and a coupon is only *spent* when its order
 * crosses into `paid`, so an abandoned checkout cannot burn a limited code.
 *
 * Multi-item coupons are deliberately not supported yet: the baseline checkout
 * rejected them on a cart, and this helper keeps that answer in one place while the
 * quote endpoint and checkout both use it. A coupon's `freeShipping` flag is a
 * WooCommerce import field with no native shipping policy yet; it is ignored rather
 * than guessed at (follow-up on issue #252).
 */
export const resolveCheckoutCoupon = async ({
  code,
  productId,
  quantity,
  req,
  siteId,
  subtotal,
}: {
  code: string
  productId: string
  quantity: number
  req: PayloadRequest
  siteId: string
  subtotal: number
}): Promise<null | { coupon: Coupon; discount: number }> => {
  const { docs } = await req.payload.find({
    collection: 'coupons',
    depth: 0,
    limit: 1,
    overrideAccess: true,
    req,
    where: {
      and: [{ site: { equals: siteId } }, { code: { equals: code.trim().toUpperCase() } }],
    },
  })
  const coupon = docs[0] as Coupon | undefined

  if (!coupon || coupon.active === false) return null

  const now = Date.now()
  const starts = coupon.startsAt ? Date.parse(coupon.startsAt) : Number.NaN
  const expires = coupon.expiresAt ? Date.parse(coupon.expiresAt) : Number.NaN
  if (Number.isFinite(starts) && now < starts) return null
  if (Number.isFinite(expires) && now > expires) return null

  const usageLimit = Number(coupon.usageLimit ?? 0)
  if (usageLimit > 0 && Number(coupon.usageCount ?? 0) >= usageLimit) return null

  const minimum = Number(coupon.minimumAmount ?? 0)
  const maximum = Number(coupon.maximumAmount ?? 0)
  if (minimum > 0 && subtotal < minimum) return null
  if (maximum > 0 && subtotal > maximum) return null

  const included = (coupon.products ?? []).map((value) =>
    value && typeof value === 'object' ? String(value.id) : String(value),
  )
  const excluded = (coupon.excludedProducts ?? []).map((value) =>
    value && typeof value === 'object' ? String(value.id) : String(value),
  )
  if (included.length > 0 && !included.includes(productId)) return null
  if (excluded.includes(productId)) return null

  const amount = Number(coupon.amount ?? 0)
  const discount =
    coupon.discountType === 'percent'
      ? Math.floor((subtotal * amount) / 100)
      : coupon.discountType === 'fixed-product'
        ? Math.min(subtotal, Math.trunc(amount) * quantity)
        : Math.min(subtotal, Math.trunc(amount))

  return discount > 0 ? { coupon, discount } : null
}
