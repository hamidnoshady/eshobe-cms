import type { CheckoutOrder } from '../../types'

import { pick, pickUrl } from '../net'

/**
 * The shared contract of the "online" merchant API used by both Snapp!Pay and Torob Pay.
 *
 * The two providers expose the same shape — an OAuth password grant, a
 * `payment/v1/token` create call, a `payment/v1/verify` confirmation, and a
 * `{ successful, response, errorData }` envelope — and differ only in host, credentials and
 * whether a settlement call is required. Keeping the envelope and the payload here means a
 * fix to one cannot silently miss the other, and it is why the Torob adapter is a thin
 * wrapper rather than a second copy of Snapp!Pay's field names.
 */

/** Every marker these APIs use for an affirmative answer. */
const SUCCESS = new Set(['PAID', 'SETTLED', 'SUCCESS', 'SUCCESSFUL', 'TRUE', 'VERIFIED'])

/**
 * Snapp!Pay and Torob Pay both require `\+98\d{10}`. The checkout endpoint stores the
 * buyer's number in local `09…` form, so the adapter is the one that converts it. A number
 * that cannot be converted is a buyer-facing error the gateway cannot fix; throwing here
 * keeps it out of the provider's "invalid input" response, which names only `mobile`.
 */
export const normalizeIranMobile = (value: string): string => {
  const digits = value.replace(/\D/g, '')

  const local = digits.startsWith('0098')
    ? digits.slice(4)
    : digits.startsWith('98') && digits.length === 12
      ? digits.slice(2)
      : digits.startsWith('0')
        ? digits.slice(1)
        : digits

  if (!/^9\d{9}$/.test(local)) {
    throw new Error('a valid Iranian mobile number is required')
  }

  return `+98${local}`
}

/**
 * Both APIs type `cartId` and `cartItems[].id` as numbers. Our order ids are UUIDs and our
 * references are `ESH-…`, neither of which is a JSON number — sending them is the
 * `couldn't deserialize the request body` refusal the audit hit. Use the digits already in
 * the reference (unique per site) and fall back to a deterministic hash for a reference
 * with no digits. A collision is theoretically possible; these ids are merchant-side
 * labels, not the provider's primary key, and the order UUID remains in `transactionId`.
 */
export const numericGatewayId = (value: string): number => {
  const digits = value.replace(/\D/g, '')

  if (digits) {
    const parsed = Number(digits.slice(-15))

    if (Number.isSafeInteger(parsed) && parsed > 0) return parsed
  }

  let hash = 0

  for (const character of value) {
    hash = (hash * 31 + (character.codePointAt(0) ?? 0)) % 9_007_199_254_740_991
  }

  return hash || 1
}

/** A refusal, in either provider's envelope (`successful: false` or a bare error object). */
export const onlineRefused = (json: null | Record<string, unknown>): boolean => {
  if (json === null) return true
  if (json.successful === false || json.ok === false || json.success === false) return true
  if (json.errorData && typeof json.errorData === 'object') return true
  if (String(pick(json, 'status') ?? '').toLowerCase() === 'error') return true

  const errors = json.errors

  if (Array.isArray(errors) && errors.length > 0) return true
  if (errors && typeof errors === 'object') return true

  return false
}

/** The provider's human message, wherever its envelope put it. */
export const onlineMessage = (json: null | Record<string, unknown>): null | string => {
  const message = pick(json, 'errorData.message', 'message', 'result.message', 'error')

  return typeof message === 'string' && message ? message : null
}

/**
 * Did the provider confirm the *payment*?
 *
 * `successful: true` is not enough: both APIs use it to mean "this request was
 * processed", and a verify can be processed successfully while reporting a failed or
 * still-pending payment. Only an explicit payment marker (`paid`/`verified`, or a
 * known status) counts. This is the same rule the old Torob adapter's `paid()` had, and
 * it is the difference between recording money that moved and marking an abandoned
 * checkout paid.
 */
export const onlinePaid = (json: null | Record<string, unknown>): boolean => {
  if (json === null || onlineRefused(json)) return false
  if (json.paid === true || json.verified === true) return true

  const status = pick(
    json,
    'response.status',
    'response.paymentStatus',
    'result.status',
    'status',
    'result',
    'response.result',
    'paymentStatus',
  )

  return status !== null && SUCCESS.has(String(status).toUpperCase())
}

/** The create response's payment token, flat or under `response`. */
export const onlinePaymentToken = (json: null | Record<string, unknown>): null | string => {
  const token = pick(json, 'response.paymentToken', 'paymentToken', 'token', 'data.paymentToken')

  return typeof token === 'string' ? token : null
}

/** The hosted payment page, flat or under `response`. */
export const onlinePaymentUrl = (json: null | Record<string, unknown>): null | string =>
  pickUrl(
    json,
    'response.paymentPageUrl',
    'response.redirectUrl',
    'response.payUrl',
    'response.url',
    'paymentPageUrl',
    'redirectUrl',
    'payUrl',
    'url',
    'h5Url',
    'data.redirectUrl',
  )

/** The provider's order id, if it returned one. */
export const onlineOrderId = (json: null | Record<string, unknown>): null | number | string =>
  pick(json, 'response.orderId', 'orderId', 'data.orderId')

/** The amount the provider says it verified, in Rial. */
export const onlineVerifiedAmount = (json: null | Record<string, unknown>): null | number | string =>
  pick(json, 'response.amount', 'response.totalAmount', 'amount', 'totalAmount', 'data.amount')

/** The provider's tracking facts, wherever the envelope put them. */
export const onlineTracking = (
  json: null | Record<string, unknown>,
): { rrn?: string; trackingCode?: string } => {
  const trackingCode = pick(
    json,
    'response.trackingCode',
    'trackingCode',
    'response.tracking_code',
    'data.trackingCode',
  )
  const rrn = pick(json, 'response.rrn', 'rrn', 'data.rrn')

  return {
    ...(trackingCode ? { trackingCode: String(trackingCode) } : {}),
    ...(rrn ? { rrn: String(rrn) } : {}),
  }
}

/**
 * The create payload both providers accept. Amounts are Rial, the cart ids are numeric,
 * and `paymentMethodTypeDto: 'INSTALLMENT'` is the BNPL page the merchant contracted for.
 */
export const onlinePayload = ({
  amount,
  commissionType,
  mobile,
  order,
  returnURL,
}: {
  amount: number
  commissionType: number
  mobile: string
  order: CheckoutOrder
  returnURL: string
}) => ({
  amount,
  cartList: [
    {
      cartId: numericGatewayId(order.reference || order.id),
      cartItems: [
        {
          amount,
          category: order.productTitle || 'general',
          commissionType,
          count: order.quantity,
          id: numericGatewayId(`${order.reference}:${order.productTitle || ''}`),
          name: order.productTitle || `سفارش ${order.reference}`,
        },
      ],
      isShipmentIncluded: false,
      isTaxIncluded: false,
      shippingAmount: 0,
      taxAmount: 0,
      totalAmount: amount,
    },
  ],
  discountAmount: 0,
  externalSourceAmount: 0,
  mobile,
  paymentMethodTypeDto: 'INSTALLMENT',
  returnURL,
  transactionId: String(order.id),
})
