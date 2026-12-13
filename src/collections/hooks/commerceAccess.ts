import type { FieldAccess } from 'payload'

import type { User } from '@/payload-types'

import { requestApiKey } from '@/access/siteApiKey'
import { userOwnsSite } from '@/lib/commerce-permissions'
import { idOf } from '@/lib/ids'

/**
 * Who may change money and stock in a product.
 *
 * The CMS has two staff roles on a tenant, `owner` and `editor`, and they are the
 * only role signal this deployment has. An editor is trusted with the product's
 * *description*; pricing, sale scheduling and inventory are the owner's. A field
 * whose access is denied is dropped from the submitted data and falls back to the
 * stored value (Payload's `beforeValidate` field handling), so an editor saving a
 * title cannot blank a price by omission.
 *
 * A site API key is the site's own server integration (the café menu sync, the
 * Bizamiz projection writer). It is authenticated for exactly one site, so it
 * keeps the write it already had; it is checked here rather than assumed because
 * a key that names another site must still fail.
 */
const bizamizOf = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' ? (value as Record<string, unknown>) : {}

export const canManageCommerce = async ({
  data,
  doc,
  req,
}: {
  data?: Record<string, unknown> | null
  doc?: Record<string, unknown> | null
  req: Parameters<FieldAccess>[0]['req']
}): Promise<boolean> => {
  // A connected product's price and stock belong to Bizamiz. Its CMS-side edit
  // path is the sale-price *request* (below); a direct write here is the
  // competing writer the brief forbids. The platform's own sync writes with
  // `overrideAccess`, which bypasses field access deliberately.
  const connected = Boolean(
    bizamizOf(data?.bizamiz).connected ?? bizamizOf(doc?.bizamiz).connected,
  )
  if (connected) return false

  const user = req.user as null | User
  if (user) return userOwnsSite(user, data?.site ?? doc?.site)

  const key = await requestApiKey(req)
  if (!key || key.role !== 'site' || !key.siteId) return false
  // A create may omit `site`: `forceApiKeySiteBeforeValidate` supplies the key's
  // own site before the field hooks, and a key can only ever create there.
  const siteId = idOf(data?.site ?? doc?.site) || key.siteId
  return key.siteId === siteId
}

/** The `update` half of a commerce field. `create` stays open so a first save has a price. */
export const commerceFieldUpdate: FieldAccess = (args) => canManageCommerce(args)

/**
 * A connected product's sale price is a request routed to Growth, not a write.
 * The owner may author the request; the projection is written back by the
 * platform with `overrideAccess`.
 */
export const commerceRequestFieldUpdate: FieldAccess = ({ data, doc, req }) => {
  const connected = Boolean(
    bizamizOf(data?.bizamiz).connected ?? bizamizOf(doc?.bizamiz).connected,
  )
  const growthEnabled = Boolean(
    bizamizOf(data?.bizamiz).growthEnabled ?? bizamizOf(doc?.bizamiz).growthEnabled,
  )
  if (!connected || !growthEnabled) return false

  const user = req.user as null | User
  return user ? userOwnsSite(user, data?.site ?? doc?.site) : false
}

/**
 * A projection/mapping field: written by the site's own API key (the platform's
 * Payload adapter), never by a signed-in admin. That is the same credential the
 * rest of the site's server integration uses, so the platform needs no new
 * endpoint and no second connector to push a product projection.
 */
export const projectionFieldUpdate: FieldAccess = async ({ data, doc, req }) => {
  const key = await requestApiKey(req)
  if (!key || key.role !== 'site' || !key.siteId) return false
  // On an update the document's site is authoritative; on a create the key's own
  // site is what `forceApiKeySiteBeforeValidate` will stamp.
  const siteId = idOf(data?.site ?? doc?.site) || key.siteId
  return key.siteId === siteId
}

/** Read-only projection/derived column: no caller writes it; hooks and services do. */
export const serviceWrittenField = (): FieldAccess => () => false
