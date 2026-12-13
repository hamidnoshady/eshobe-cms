import type { CollectionBeforeChangeHook } from 'payload'

import type { User } from '@/payload-types'

/**
 * The who/when of a connected product's sale-price request.
 *
 * The owner types a proposed sale price; this stamps `requestedAt`/`requestedBy`
 * so the platform's Growth session can attribute the request and the product
 * shows something honest ("requested 12 minutes ago") instead of a value with no
 * provenance. The requested price is a request, never the effective price — the
 * projection fields are written only by the platform.
 */
export const stampBizamizSaleRequest: CollectionBeforeChangeHook = ({ data, originalDoc, req }) => {
  if (!data) return data

  const row = data as Record<string, unknown>
  const previous = (originalDoc ?? {}) as Record<string, unknown>
  const request = (row.bizamiz as Record<string, unknown> | undefined)?.request as
    | Record<string, unknown>
    | undefined
  if (!request || !Object.hasOwn(request, 'salePrice')) return row

  const next = request.salePrice
  const before = (
    (previous.bizamiz as Record<string, unknown> | undefined)?.request as Record<string, unknown> | undefined
  )?.salePrice

  if ((next ?? null) === (before ?? null)) return row

  const user = req.user as null | User
  request.requestedAt = next === null || next === undefined ? null : new Date().toISOString()
  request.requestedBy = next === null || next === undefined ? null : user?.email ?? null

  return row
}
