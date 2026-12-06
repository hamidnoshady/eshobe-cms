import type { PayloadRequest } from 'payload'

import type { Site } from '@/payload-types'

import { requestApiKey } from '@/access/siteApiKey'
import { siteFromRequest } from './site-query'

/**
 * The tenant for a storefront-facing route: the customer `Host`, or — for a
 * separately deployed theme calling from its own server — a `role: "site"` API key.
 *
 * A platform key is deliberately refused: it names every tenant, and these routes
 * answer one site's cart and one site's order. The same rule `siteDescriptor` applies.
 */
export const siteFromRequestOrSiteKey = async (req: PayloadRequest): Promise<Site | null> => {
  const key = await requestApiKey(req)
  if (key?.role === 'site' && key.siteId) {
    return (await req.payload.findByID({
      collection: 'sites',
      depth: 0,
      disableErrors: true,
      id: key.siteId,
      overrideAccess: true,
      req,
    })) as null | Site
  }

  return siteFromRequest(req)
}
