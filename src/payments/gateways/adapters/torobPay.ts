import type { GatewayAdapter, GatewayProbeContext, GatewayResultData } from '../types'

import { amountIn, amountMatches } from '../amount'
import { authenticatedCall } from '../oauth'
import { gatewayFetch, joinUrl, pick } from '../net'

import type { GatewayResponse } from '../net'
import {
  normalizeIranMobile,
  onlineMessage,
  onlineOrderId,
  onlinePayload,
  onlinePaymentToken,
  onlinePaymentUrl,
  onlineRefused,
  onlineSuccess,
  onlineTracking,
  onlineVerifiedAmount,
} from './online'

/**
 * Torob Pay (ترب‌پی) — Torob's instalment gateway.
 *
 * Torob publishes no public API document, but its merchant panel issues the same
 * "online" API family Snapp!Pay uses. The contract below was verified against the
 * production merchant account on 2026-12-05:
 *
 * ```
 * POST {api}/api/online/v1/oauth/token     Authorization: Basic base64(client_id:client_secret)
 *   form: grant_type=password, username, password
 *   → { access_token, expires_in }
 *
 * POST {api}/api/online/payment/v1/token   Authorization: Bearer …
 *   { amount(rial), paymentMethodTypeDto: 'INSTALLMENT', returnURL, transactionId,
 *     externalSourceAmount: 0, discountAmount: 0, mobile: '+98…', cartList: [ { cartId,
 *     totalAmount, shippingAmount, isShipmentIncluded, taxAmount, isTaxIncluded,
 *     cartItems: [ { id, name, count, amount, category, commissionType } ] } ] }
 *   → { successful: true, response: { paymentToken, paymentPageUrl, amount } }
 *
 * ← the buyer pays on https://torobpay.com/payment/brief-details?payment_token=…
 *
 * POST {api}/api/online/payment/v1/verify   { paymentToken }   → the confirmation
 * POST {api}/api/online/payment/v1/cancel   { paymentToken }   ← void an unpaid token
 * ```
 *
 * ## The three field types the API refuses
 *
 * `cartId` and `cartItems[].id` are JSON numbers, not strings — a UUID produces
 * `couldn't deserialize the request body because of wrong JSON structure`. `mobile` must
 * match `\+98\d{10}`, while the checkout stores `09…`. Both are handled in `online.ts` so
 * Torob and Snapp!Pay cannot drift apart on the same contract.
 *
 * ## Verify only, no settle
 *
 * Snapp!Pay is verify + settle. Torob's own WooCommerce/Payzito integration verifies and
 * leaves settlement to the provider; the paid transactions in its panel carry
 * `verify_end: 1` and no settle marker. Calling a settle this provider does not require
 * would be inventing a second capture, so `confirm` asks `verify` and nothing else.
 *
 * ## Security properties that are not configurable
 *
 * The callback is read for lookups and cross-checks only. The reference sent to verify is
 * the one stored at initiate, never a value from the query string; the amount the gateway
 * reports is compared against the order; and the base URL is checked against the host
 * allowlist and the private-address floor in `net.ts`.
 */

const PATHS = {
  cancel: 'api/online/payment/v1/cancel',
  oauth: 'api/online/v1/oauth/token',
  token: 'api/online/payment/v1/token',
  verify: 'api/online/payment/v1/verify',
} as const

const baseUrlOf = (context: GatewayProbeContext): string =>
  (context.settings.baseUrl?.trim() || context.descriptor.endpoints[context.mode].api).replace(
    /\/+$/,
    '',
  )

/**
 * Torob issues a `client_id`/`client_secret` pair plus a merchant username/password. A
 * bare token from an older panel is also accepted: it is used as a Bearer token directly,
 * with no OAuth exchange.
 */
const oauthArgs = (context: GatewayProbeContext) => {
  const { clientId, clientSecret, password, username } = context.credentials

  if (!clientId?.trim() || !clientSecret?.trim() || !password || !username?.trim()) {
    throw new Error('torobPay: client_id, client_secret, username and password are required')
  }

  return {
    allowedHosts: context.descriptor.allowedHosts,
    clientId: clientId.trim(),
    clientSecret: clientSecret.trim(),
    // Unique per row/mode; the OAuth cache in `oauth.ts` is keyed on it.
    key: `${context.rowId}:${context.mode}:torobPay`,
    password,
    req: context.req,
    url: joinUrl(baseUrlOf(context), PATHS.oauth),
    username: username.trim(),
  }
}

const withBearer = async (
  context: GatewayProbeContext,
  make: (bearer: string) => Promise<GatewayResponse>,
): Promise<GatewayResponse> => {
  const staticToken = context.credentials.token?.trim()

  if (staticToken) return make(staticToken)

  return authenticatedCall(oauthArgs(context), make)
}

const path = (context: GatewayProbeContext, key: 'cancel' | 'create' | 'verify'): string => {
  const configured = context.settings[`${key}Path`]?.trim()

  return configured || (key === 'create' ? PATHS.token : PATHS[key])
}

export const torobPayAdapter: GatewayAdapter = {
  id: 'torobPay',

  initiate: async (context) => {
    const { descriptor, order, req, settings } = context

    const { amount } = amountIn(order, 'IRR')
    const phone = order.buyer.phone

    if (!phone) throw new Error('torobPay requires the buyer mobile number')

    const commissionType = Number(settings.commissionType?.trim() || 0)

    if (!Number.isFinite(commissionType)) {
      throw new Error('torobPay: commissionType is not a number')
    }

    const response = await withBearer(context, (bearer) =>
      gatewayFetch(
        joinUrl(baseUrlOf(context), path(context, 'create')),
        descriptor.allowedHosts,
        {
          body: onlinePayload({
            amount,
            commissionType,
            mobile: normalizeIranMobile(phone),
            order,
            returnURL: context.callbackUrl,
          }),
          headers: { authorization: `Bearer ${bearer}` },
          method: 'POST',
        },
        req,
      ),
    )

    const paymentToken = onlinePaymentToken(response.json)

    if (!response.ok || onlineRefused(response.json) || !paymentToken) {
      req.payload.logger.error({
        msg: `torobPay: token refused for order ${order.id}`,
        torobPay: { message: onlineMessage(response.json), status: response.status },
      })

      throw new Error(`torobPay token refused: ${onlineMessage(response.json) ?? response.status}`)
    }

    const redirectUrl = onlinePaymentUrl(response.json)

    if (!redirectUrl) throw new Error('torobPay: no payment page URL was returned')

    return {
      data: {
        amountRial: amount,
        orderId: onlineOrderId(response.json) ?? undefined,
        paymentToken,
      } satisfies GatewayResultData,
      paymentReference: paymentToken,
      redirectUrl,
    }
  },

  confirm: async (context) => {
    const { callback, descriptor, order, paymentReference, req } = context

    const token = paymentReference ?? onlinePaymentToken(callback?.body ?? {})

    if (!token) {
      return { ok: false, reason: 'توکن پرداخت ترب‌پی در دسترس نیست.' }
    }

    /**
     * The callback is not believed. It is read only to notice a token that belongs to a
     * different attempt before asking the provider about ours.
     */
    const source: Record<string, unknown> = { ...(callback?.query ?? {}), ...(callback?.body ?? {}) }
    const echoedToken = pick(source, 'paymentToken', 'token')

    if (echoedToken && String(echoedToken) !== String(token)) {
      req.payload.logger.warn({
        msg: `torobPay: callback token does not match order ${order.id}`,
        torobPay: { got: String(echoedToken), want: String(token) },
      })

      return { ok: false, reason: 'اطلاعات بازگشتی درگاه با این سفارش مطابقت ندارد.' }
    }

    const echoedProvider = pick(source, 'orderId', 'providerId', 'order_id')

    if (
      echoedProvider &&
      String(echoedProvider) !== String(order.id) &&
      String(echoedProvider) !== String(order.reference)
    ) {
      req.payload.logger.warn({
        msg: `torobPay: callback orderId does not match order ${order.id}`,
        torobPay: { got: String(echoedProvider), want: String(order.id) },
      })

      return { ok: false, reason: 'اطلاعات بازگشتی درگاه با این سفارش مطابقت ندارد.' }
    }

    let response

    try {
      response = await withBearer(context, (bearer) =>
        gatewayFetch(
          joinUrl(baseUrlOf(context), path(context, 'verify')),
          descriptor.allowedHosts,
          {
            body: { paymentToken: String(token) },
            headers: { authorization: `Bearer ${bearer}` },
            method: 'POST',
          },
          req,
        ),
      )
    } catch (error) {
      req.payload.logger.error({
        err: error as Error,
        msg: `torobPay: verify failed for order ${order.id}`,
      })

      return { ok: false, reason: 'ارتباط با درگاه ترب‌پی برقرار نشد؛ دوباره تلاش کنید.' }
    }

    if (!response.ok || onlineRefused(response.json) || !onlineSuccess(response.json)) {
      req.payload.logger.warn({
        msg: `torobPay: verify did not confirm order ${order.id}`,
        torobPay: { message: onlineMessage(response.json), status: response.status },
      })

      return {
        data: {
          message: onlineMessage(response.json) ?? undefined,
          paymentToken: String(token),
        } satisfies GatewayResultData,
        ok: false,
        reason:
          response.status === 401 || response.status === 403
            ? 'اعتبارنامهٔ درگاه ترب‌پی پذیرفته نشد.'
            : 'پرداخت توسط درگاه ترب‌پی تأیید نشد.',
      }
    }

    /**
     * The verify response echoes the amount it confirmed. When it does, compare it in Rial
     * — the API's only unit — so a token from a cheaper order cannot pass for this one.
     */
    const verifiedAmount = onlineVerifiedAmount(response.json)

    if (verifiedAmount !== null && !amountMatches(order, verifiedAmount, 'IRR')) {
      req.payload.logger.error({
        msg: `torobPay: verified amount does not match order ${order.id}`,
        torobPay: { got: String(verifiedAmount) },
      })

      return { ok: false, reason: 'مبلغ تأییدشده با مبلغ سفارش مطابقت ندارد.' }
    }

    return {
      data: {
        paymentToken: String(token),
        ...onlineTracking(response.json),
      } satisfies GatewayResultData,
      ok: true,
      paymentReference: String(token),
    }
  },

  cancel: async (context) => {
    const { descriptor, paymentReference, req } = context

    if (!paymentReference) {
      return { ok: false, reason: 'برای لغو، کد پیگیری درگاه لازم است.' }
    }

    const response = await withBearer(context, (bearer) =>
      gatewayFetch(
        joinUrl(baseUrlOf(context), path(context, 'cancel')),
        descriptor.allowedHosts,
        {
          body: { paymentToken: String(paymentReference) },
          headers: { authorization: `Bearer ${bearer}` },
          method: 'POST',
        },
        req,
      ),
    ).catch((error: unknown) => {
      req.payload.logger.error({ err: error as Error, msg: 'torobPay: cancel request failed' })

      return null
    })

    if (!response || !response.ok || onlineRefused(response.json)) {
      return { ok: false, reason: 'درگاه ترب‌پی لغو این تراکنش را نپذیرفت.' }
    }

    return { ok: true, paymentReference: String(paymentReference) }
  },

  /**
   * A read-only credential probe. `verify` with an unknown `paymentToken` answers
   * `errorCode: "1007"` (no order) when the credentials are valid — that is the expected
   * answer and it creates nothing. A 401/403 is a bad credential; any other 404 means the
   * path itself is wrong.
   */
  healthCheck: async (context) => {
    const { descriptor, req } = context
    const base = context.settings.baseUrl?.trim()

    if (!base) return { detail: 'نشانی پایهٔ درگاه تنظیم نشده است.', ok: false }

    try {
      const response = await withBearer(context, (bearer) =>
        gatewayFetch(
          joinUrl(baseUrlOf(context), PATHS.verify),
          descriptor.allowedHosts,
          {
            body: { paymentToken: 'health-check' },
            headers: { authorization: `Bearer ${bearer}` },
            method: 'POST',
          },
          req,
        ),
      )

      if (response.status === 401 || response.status === 403) {
        return { detail: `اعتبارنامه پذیرفته نشد (HTTP ${response.status}).`, ok: false }
      }

      const errorCode = pick(response.json, 'errorData.errorCode', 'errorData.code')

      if (response.status === 404 && String(errorCode ?? '') === '1007') {
        return {
          detail: 'اعتبارنامه‌ها معتبرند؛ درگاه توکن آزمایشی را نشناخت (پاسخ مورد انتظار).',
          ok: true,
        }
      }

      if (response.status === 404) {
        return {
          detail: 'درگاه پاسخ داد اما مسیر تأیید تراکنش وجود ندارد؛ مسیر را بررسی کنید.',
          ok: false,
        }
      }

      return { detail: `درگاه در دسترس است (HTTP ${response.status}).`, ok: true }
    } catch (error) {
      return { detail: (error as Error).message, ok: false }
    }
  },
}
