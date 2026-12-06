import type { CollectionBeforeValidateHook } from 'payload'

import { ValidationError } from 'payload'

import { requestApiKey } from '@/access/siteApiKey'
import type { Order } from '@/payload-types'

/** Legacy store keys can write payment status. Café state uses the POS endpoint. */
export const restrictApiKeyOrderWrite: CollectionBeforeValidateHook<Order> = async ({
  data,
  operation,
  originalDoc,
  req,
}) => {
  if (operation !== 'update' || !data || !originalDoc) return data

  // A server-side Local API write (checkout's own PSP-reference update, a seed or a
  // job) is not a site key editing an order, even if the inbound request still carries
  // an Authorization header. Treating it as one would discard the adapter's payment
  // data and leave only `status`.
  if (req.payloadAPI === 'local') return data

  const key = await requestApiKey(req)
  if (key?.role !== 'site') return data

  if (originalDoc.cafe?.serviceMode) {
    throw new ValidationError({
      errors: [{ path: 'status', message: 'برای تغییر وضعیت سفارش کافه از مسیر صندوق استفاده کنید.' }],
    })
  }

  return { status: data.status ?? originalDoc.status }
}
