import type { PayloadRequest } from 'payload'

import type { Order, Product, Site } from '@/payload-types'

import { resolveModifiers } from '@/lib/cafe-menu'
import { availableStockOf, effectivePriceOf } from '@/lib/product-commerce'
import { findForSite } from '@/lib/site-query'
import { parseWeightGrams } from '@/lib/shipping-weight'

export type CheckoutLineRequest = {
  modifiers: unknown
  productId: string
  quantity: number
  variation: string
}

export type ResolvedCheckoutCart = {
  first: NonNullable<Order['items']>[number]
  lines: NonNullable<Order['items']>
  product: Product
  productCache: Map<string, Product>
  quantity: number
  stockPools: Map<string, { available: number; quantity: number }>
  subtotal: number
  unitPrice: number
  /** Known weight from product/variation rows; missing units use the shop default. */
  weightGrams: number
  weightMissingUnits: number
}

export type CheckoutCartRefusal = {
  available?: number
  code:
    | 'invalid_modifiers'
    | 'invalid_price'
    | 'insufficient_stock'
    | 'not_purchasable'
    | 'variation_required'
  message: string
  status: number
}

const refusal = (
  code: CheckoutCartRefusal['code'],
  message: string,
  status = 409,
  extra?: { available?: number },
): CheckoutCartRefusal => ({ code, message, status, ...extra })

/**
 * The item half of checkout, in one place.
 *
 * The quote endpoint and `POST /api/checkout` have to agree on what a line costs,
 * which variation key is purchasable and whether stock covers the basket. Two copies
 * of that logic would drift the first time a product rule changes, and the drift would
 * show up as "the cart said ۲٬۰۰۰٬۰۰۰ and the order charged something else". So both
 * call this function, and it is deliberately free of HTTP: it returns a refusal the
 * endpoint renders in its own vocabulary.
 *
 * Prices, availability and titles come from current rows scoped to the Host-derived
 * site. Nothing here reads a price the caller sent.
 */
export const resolveCheckoutCart = async ({
  locale,
  requestedLines,
  req,
  site,
}: {
  locale: 'en' | 'fa'
  requestedLines: CheckoutLineRequest[]
  req: PayloadRequest
  site: Site
}): Promise<{ cart: ResolvedCheckoutCart; ok: true } | { ok: false; refusal: CheckoutCartRefusal }> => {
  const productCache = new Map<string, Product>()
  const stockPools = new Map<string, { available: number; quantity: number }>()
  const lines: NonNullable<Order['items']> = []
  let weightGrams = 0
  let weightMissingUnits = 0

  for (const requested of requestedLines) {
    let product = productCache.get(requested.productId)
    if (!product) {
      const { docs } = await findForSite('products', String(site.id), {
        depth: 0,
        limit: 1,
        locale,
        pagination: false,
        where: { id: { equals: requested.productId } },
      })
      product = docs[0] as Product | undefined
      if (!product) {
        return {
          ok: false,
          refusal: refusal(
            'not_purchasable',
            `product ${requested.productId} not purchasable on ${site.domain}`,
          ),
        }
      }
      productCache.set(requested.productId, product)
    }

    if (product.menuAvailability && product.menuAvailability !== 'available') {
      return {
        ok: false,
        refusal: refusal('not_purchasable', `product ${requested.productId} is not available`),
      }
    }

    const productType = product.productType ?? 'simple'
    if (productType === 'grouped' || productType === 'external') {
      return {
        ok: false,
        refusal: refusal(
          'not_purchasable',
          `product ${requested.productId} is ${productType} and not directly purchasable`,
        ),
      }
    }

    const variation =
      productType === 'variable'
        ? (product.variations ?? []).find(
            (candidate) => candidate.key === requested.variation && candidate.active !== false,
          )
        : undefined

    if (productType === 'variable' && !variation) {
      return {
        ok: false,
        refusal: refusal('variation_required', 'a purchasable variation key is required', 400),
      }
    }
    if (productType !== 'variable' && requested.variation) {
      return {
        ok: false,
        refusal: refusal('variation_required', 'variation supplied for a non-variable product', 400),
      }
    }

    const stockRow = variation?.trackInventory ? variation : product
    if (stockRow.trackInventory) {
      // A connected row's authoritative availability is the platform projection;
      // a standalone row's is on hand minus reserved units.
      const projected = (stockRow as { inventoryProjection?: { available?: unknown } })
        .inventoryProjection?.available
      const available =
        typeof projected === 'number'
          ? projected
          : availableStockOf(
              (stockRow as { inventory?: unknown }).inventory,
              (stockRow as { reserved?: unknown }).reserved,
            )
      if (available === null) {
        return {
          ok: false,
          refusal: refusal('not_purchasable', `tracked stock for product ${requested.productId} is unknown`),
        }
      }

      const key = `${requested.productId}:${variation?.trackInventory ? variation.key : ''}`
      const pool = stockPools.get(key) ?? { available, quantity: 0 }
      pool.quantity += requested.quantity
      stockPools.set(key, pool)
    }

    const selection = resolveModifiers(product.modifierGroups, requested.modifiers)
    if (!selection.ok) {
      return {
        ok: false,
        refusal: refusal('invalid_modifiers', 'invalid modifier selection', 400),
      }
    }

    // The server-side answer to "what does this cost now": sale window, or the
    // connected projection. A client price never enters this.
    const basePrice = effectivePriceOf(product as never, (variation ?? null) as never).effectivePrice
    const unitPrice = basePrice + selection.priceDelta
    const lineSubtotal = unitPrice * requested.quantity

    if (
      !Number.isSafeInteger(basePrice) ||
      basePrice < 0 ||
      !Number.isSafeInteger(unitPrice) ||
      unitPrice < 1 ||
      !Number.isSafeInteger(lineSubtotal)
    ) {
      return {
        ok: false,
        refusal: refusal('invalid_price', `product ${requested.productId} has no usable price`),
      }
    }

    const unitWeightGrams = parseWeightGrams(
      variation?.weightGrams ??
        variation?.weight ??
        product.weightGrams ??
        product.weight,
    )
    if (unitWeightGrams === null) weightMissingUnits += requested.quantity
    else weightGrams += unitWeightGrams * requested.quantity

    lines.push({
      product: product.id,
      productTitle: product.title,
      quantity: requested.quantity,
      ...(unitWeightGrams !== null
        ? { weightGrams: unitWeightGrams, weightTotalGrams: unitWeightGrams * requested.quantity }
        : {}),
      ...(variation?.sku ? { sku: variation.sku } : product.sku ? { sku: product.sku } : {}),
      ...(product.externalInventory || product.menuSourceSystem === 'biza_miz'
        ? { externalInventory: true }
        : {}),
      ...(selection.snapshots.length ? { modifiers: selection.snapshots } : {}),
      subtotal: lineSubtotal,
      taxTotal: 0,
      total: lineSubtotal,
      unitPrice,
      ...(variation?.key ? { variationKey: variation.key } : {}),
      ...(variation?.label ? { variationLabel: variation.label } : {}),
    })
  }

  for (const { available, quantity } of stockPools.values()) {
    if (available < quantity) {
      return {
        ok: false,
        refusal: refusal(
          'insufficient_stock',
          available === 0
            ? 'این محصول تمام شده است.'
            : `تنها ${available} عدد از این محصول موجود است.`,
          409,
          { available },
        ),
      }
    }
  }

  const first = lines[0]!
  const product = productCache.get(String(first.product))!
  const subtotal = lines.reduce((sum, line) => sum + line.subtotal, 0)

  if (!Number.isSafeInteger(subtotal)) {
    return {
      ok: false,
      refusal: refusal('invalid_price', 'order total out of range', 400),
    }
  }

  return {
    cart: {
      first,
      lines,
      product,
      productCache,
      quantity: first.quantity,
      stockPools,
      subtotal,
      unitPrice: first.unitPrice,
      weightGrams,
      weightMissingUnits,
    },
    ok: true,
  }
}
