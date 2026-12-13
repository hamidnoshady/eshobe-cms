import type { CollectionAfterReadHook } from 'payload'

import { availableStockOf, effectivePriceOf, stockStatusOf } from '@/lib/product-commerce'

/**
 * The commerce figures a merchant reads, computed at read time.
 *
 * They are `virtual` fields, not columns, for one reason: a scheduled sale starts
 * and ends without anybody saving the product. A stored `effectivePrice` would sit
 * at yesterday's answer until the next edit, and "the sale ended but the shop still
 * charges the sale price" is not a bug a cache can be excused for. Computing on
 * read also means the connected projection and the standalone fields answer through
 * exactly one function (`effectivePriceOf`).
 *
 * `afterRead` is not a write: the values are added to the returned document only.
 */
export const deriveProductCommerce: CollectionAfterReadHook = ({ doc }) => {
  const product = doc as unknown as Record<string, unknown>
  const connected = Boolean((product.bizamiz as Record<string, unknown> | undefined)?.connected)
  const inventoryProjection = (product.bizamiz as Record<string, unknown> | undefined)
    ?.inventoryProjection as Record<string, unknown> | undefined

  const price = effectivePriceOf(product as never)
  product.effectivePrice = price.effectivePrice
  product.saleActive = price.saleActive
  product.discountAmount = price.discountAmount
  product.discountPercent = price.discountPercent

  const trackInventory = product.trackInventory === true
  if (connected) {
    product.available =
      typeof inventoryProjection?.available === 'number' ? inventoryProjection.available : null
    product.stockStatus = inventoryProjection?.stockStatus ?? 'unknown'
  } else {
    product.available = trackInventory ? availableStockOf(product.inventory, product.reserved) : null
    product.stockStatus = stockStatusOf({
      backorders: product.backorders as never,
      inventory: product.inventory,
      lowStockThreshold: product.lowStockThreshold as number | undefined,
      reserved: product.reserved,
      trackInventory,
    })
  }

  const variations = Array.isArray(product.variations) ? (product.variations as Record<string, unknown>[]) : null
  if (variations) {
    for (const variation of variations) {
      const variationPrice = effectivePriceOf(product as never, variation as never)
      variation.effectivePrice = variationPrice.effectivePrice
      variation.saleActive = variationPrice.saleActive
      variation.discountAmount = variationPrice.discountAmount
      variation.discountPercent = variationPrice.discountPercent

      const variationTracked = variation.trackInventory === true
      const variationInventory = variation.inventoryProjection as Record<string, unknown> | undefined
      if (connected && typeof variationInventory?.available === 'number') {
        variation.available = variationInventory.available
        variation.stockStatus = variationInventory.stockStatus ?? 'unknown'
      } else {
        variation.available = variationTracked
          ? availableStockOf(variation.inventory, variation.reserved)
          : null
        variation.stockStatus = stockStatusOf({
          backorders: variation.backorders as never,
          inventory: variation.inventory,
          lowStockThreshold: variation.lowStockThreshold as number | undefined,
          reserved: variation.reserved,
          trackInventory: variationTracked,
        })
      }
    }
  }

  return product as typeof doc
}
