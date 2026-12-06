import type { Metadata } from 'next'

import { notFound } from 'next/navigation'
import React from 'react'

import { COUNTER_PROVIDER, FULFILLMENT_LABELS_FA, isFulfillmentState } from '@/lib/cafe-order'
import { formatNumber, formatPrice, toLocaleDigits } from '@/lib/format'
import { readOrderForReceipt } from '@/lib/order-receipt'
import { getSiteContext } from '@/lib/site-context'
import { uiString } from '@/lib/ui-strings'

/**
 * The buyer's own receipt — the only page in the app that reads an order without a
 * logged-in user, and it does so only through a signed link
 * (`src/lib/order-receipt.ts`).
 *
 * Rendered *through* the `[domain]/[[...path]]` catch-all (`src/lib/site-route.ts`)
 * rather than as its own folder, because the locale segment sits between the domain and
 * the route: a static `[domain]/checkout/[order]` folder would answer `/checkout/…` and
 * 404 on `/en/checkout/…`. `checkout` is in `RESERVED_PAGE_SLUGS`, so no CMS page can
 * claim the word and be silently shadowed by it.
 */
type Props = {
  /** `?m=failed` from the gateway's return, when verification refused. */
  outcome?: string
  order: null | string
  /** The HMAC over `order + site`; without a valid one this page does not exist. */
  receipt?: string
}

export const CheckoutReceipt = async ({ order: orderId, outcome, receipt }: Props) => {
  const { locale, site } = await getSiteContext()

  if (!site || !orderId) notFound()

  const found = await readOrderForReceipt({
    locale,
    orderId,
    receipt,
    siteId: String(site.id),
  })

  if (!found) notFound()

  const { instructions, order } = found

  const paid = order.status === 'paid'
  const cafe = order.cafe
  const isCafe = Boolean(cafe?.serviceMode)
  const fulfillment = isFulfillmentState(cafe?.fulfillment) ? cafe.fulfillment : 'awaiting_approval'
  const payAtCounter = order.payment?.provider === COUNTER_PROVIDER
  const stopped = fulfillment === 'rejected' || fulfillment === 'cancelled'
  const approved = fulfillment === 'accepted' || fulfillment === 'preparing' ||
    fulfillment === 'ready' || fulfillment === 'served'
  const cafePaymentLabel = order.status === 'refunded'
    ? 'بازپرداخت شد'
    : order.status === 'cancelled'
      ? 'پرداخت لغو شد'
      : paid
        ? payAtCounter ? 'پرداخت‌شده در صندوق' : 'پرداخت‌شده'
        : payAtCounter && !stopped ? 'در انتظار پرداخت در صندوق' : 'پرداخت‌نشده'

  return (
    <article className="container pt-16 pb-24">
      <div className="max-w-xl">
        <h1 className="text-3xl font-bold">
          {!isCafe && paid ? 'پرداخت ثبت شد' : 'سفارش شما ثبت شد'}
        </h1>

        {!isCafe && (
          <p className="mt-3 text-muted-foreground">
            {paid
              ? 'مبلغ دریافت شد. فروشگاه برای هماهنگی ارسال با شما تماس می‌گیرد.'
              : 'این سفارش هنوز پرداخت‌نشده است. شمارهٔ پیگیری را نگه دارید.'}
          </p>
        )}
        {isCafe && stopped && paid && (
          <p className="mt-3 text-muted-foreground">
            پرداخت ثبت شده است. کافه وضعیت بازپرداخت را پیگیری می‌کند.
          </p>
        )}
        {isCafe && payAtCounter && order.status === 'pending' && !stopped && (
          <p className="mt-3 text-muted-foreground">مبلغ سفارش را در صندوق کافه پرداخت کنید.</p>
        )}

        {outcome === 'failed' && (!isCafe || order.status === 'pending') && (
          <p className="mt-4 rounded-md border border-destructive/40 bg-destructive/5 p-4 text-sm text-destructive">
            درگاه، پرداخت را تأیید نکرد. اگر مبلغ کسر شده است، با فروشگاه تماس بگیرید.
          </p>
        )}

        <dl className="mt-8 divide-y divide-border border-y border-border">
          <Row label="کد پیگیری" value={<bdi>{toLocaleDigits(String(order.reference ?? order.id), locale)}</bdi>} />
          {cafe?.serviceMode && (
            <Row
              label="نوع سرویس"
              value={
                cafe.serviceMode === 'dine_in'
                  ? cafe.tableLabel ? <>حضوری سر میز <bdi>{toLocaleDigits(cafe.tableLabel, locale)}</bdi></> : 'حضوری سر میز'
                  : 'بیرون‌بر'
              }
            />
          )}
          {isCafe && (
            <>
              <Row
                label="تأیید سفارش"
                value={FULFILLMENT_LABELS_FA[approved ? 'accepted' : fulfillment]}
              />
              {approved && (
                <Row
                  label="وضعیت آماده‌سازی"
                  value={fulfillment === 'accepted' ? 'در صف آماده‌سازی' : FULFILLMENT_LABELS_FA[fulfillment]}
                />
              )}
              {stopped && cafe?.fulfillmentReason && (
                <Row label="دلیل" value={cafe.fulfillmentReason} />
              )}
            </>
          )}
          <Row
            label="وضعیت پرداخت"
            value={isCafe ? cafePaymentLabel : paid ? 'پرداخت‌شده' : 'در انتظار پرداخت'}
          />
          <Row label={uiString('name', locale)} value={order.buyer?.name ?? '—'} />
          <Row
            label={uiString('phone', locale)}
            value={
              order.buyer?.phone ? (
                <a className="hover:underline" href={`tel:${order.buyer.phone}`}>
                  <bdi>{toLocaleDigits(order.buyer.phone, locale)}</bdi>
                </a>
              ) : (
                '—'
              )
            }
          />
          {(order.items?.length ?? 0) > 1 || order.items?.some((item) => (item.modifiers?.length ?? 0) > 0) ? (
            <div className="space-y-3 py-3">
              <dt className="text-muted-foreground">{uiString('productHeading', locale)}</dt>
              {order.items?.map((item, index) => <dd className="flex justify-between gap-4" key={item.id ?? index}>
                <span>{item.productTitle}{item.variationLabel ? ` — ${item.variationLabel}` : ''} × {formatNumber(item.quantity, locale)}
                  {item.modifiers?.map((modifier) => <span className="block text-sm text-muted-foreground" key={modifier.id ?? `${modifier.groupSourceId}:${modifier.optionSourceId}`}>
                    {modifier.groupLabel}: {modifier.optionLabel}
                  </span>)}
                </span>
                <span>{formatPrice(item.total, order.currency, locale)}</span>
              </dd>)}
            </div>
          ) : <>
            <Row label={uiString('quantity', locale)} value={toLocaleDigits(String(order.quantity ?? 1), locale)} />
            <Row label="محصول" value={order.productTitle ?? '—'} />
          </>}
          {(order.shippingLines?.length ?? 0) > 0 && (
            <>
              <Row
                label="جمع کالاها"
                value={formatPrice(order.subtotal ?? 0, order.currency, locale)}
              />
              {(order.discountTotal ?? 0) > 0 && (
                <Row
                  label="تخفیف"
                  value={<span className="text-emerald-700">− {formatPrice(order.discountTotal ?? 0, order.currency, locale)}</span>}
                />
              )}
              {order.shippingLines?.map((line, index) => (
                <Row
                  key={line.id ?? index}
                  label={line.methodTitle || 'ارسال'}
                  value={
                    line.freeShippingApplied || (line.total ?? 0) === 0
                      ? 'ارسال رایگان'
                      : formatPrice(line.total ?? 0, order.currency, locale)
                  }
                />
              ))}
              {(order.shippingLines ?? []).some((line) => (line.packagingTotal ?? 0) > 0 || line.packagingWaived) && (
                <Row
                  label="بسته‌بندی"
                  value={
                    (order.shippingLines ?? []).every((line) => (line.packagingTotal ?? 0) === 0)
                      ? 'بسته‌بندی رایگان'
                      : formatPrice(
                          (order.shippingLines ?? []).reduce((sum, line) => sum + (line.packagingTotal ?? 0), 0),
                          order.currency,
                          locale,
                        )
                  }
                />
              )}
            </>
          )}
          <Row
            label="مبلغ کل"
            value={<span className="font-bold">{formatPrice(order.total, order.currency, locale)}</span>}
          />
        </dl>

        {order.shippingAddress?.address1 && (
          <section className="mt-8">
            <h2 className="text-lg font-semibold">نشانی تحویل</h2>
            <p className="mt-3 text-muted-foreground whitespace-pre-line">
              {[
                order.shippingAddress.firstName,
                order.shippingAddress.lastName,
                order.shippingAddress.state,
                order.shippingAddress.city,
                order.shippingAddress.address1,
                order.shippingAddress.address2,
                order.shippingAddress.postcode,
              ]
                .filter(Boolean)
                .join('، ')}
            </p>
          </section>
        )}

        {!paid && instructions && (!isCafe || (order.status === 'pending' && !stopped && !payAtCounter)) && (
          <section className="mt-8 rounded-lg border border-border bg-card p-6">
            <h2 className="text-lg font-semibold">نحوهٔ پرداخت</h2>
            <p className="mt-3 text-muted-foreground whitespace-pre-line">{instructions}</p>
          </section>
        )}

        {order.buyer?.note && (
          <section className="mt-8">
            <h2 className="text-lg font-semibold">یادداشت شما</h2>
            <p className="mt-3 text-muted-foreground whitespace-pre-line">{order.buyer.note}</p>
          </section>
        )}
      </div>
    </article>
  )
}

const Row: React.FC<{ label: string; value: React.ReactNode }> = ({ label, value }) => (
  <div className="flex items-baseline justify-between gap-4 py-3">
    <dt className="text-muted-foreground">{label}</dt>
    <dd className="text-end">{value}</dd>
  </div>
)

export const checkoutMetadata: Metadata = {
    // A receipt is not content: no index, no OG card, and never a canonical back to
    // the site's own pages.
  robots: 'noindex, nofollow',
  title: 'سفارش',
}
