import type { PayloadRequest } from 'payload'

import type { Order, Site } from '@/payload-types'

import { formatNumber, formatPrice } from './format'

const escapeHtml = (value: string) => value.replace(/[&<>"']/g, (character) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[character]!)

/**
 * The buyer's receipt, sent when a payment is confirmed.
 *
 * Deliberately tiny: plain text plus a minimal HTML part, no template engine, no
 * layout. It restates what the receipt page says — code, amount, what was bought — because
 * that is the message a buyer forwards when something goes wrong, and it must be
 * readable in an email client ten years from now.
 *
 * **Never fails the order.** The money has already moved by the time this runs; an SMTP
 * outage is a support ticket, not a licence to lose a paid order. Payload's default
 * adapter logs to the console, which is why no `if (adapter configured)` guard exists —
 * configuring a real transport is a deployment step (`.env.example`), not a code path.
 */
export const sendOrderReceipt = async ({
  locale,
  order,
  req,
  site,
}: {
  locale: string
  order: Order
  req: PayloadRequest
  site: Site
}): Promise<'sent' | 'skipped'> => {
  const to = order.buyer?.email

  if (!to) return 'skipped'

  const amount = formatPrice(order.total, order.currency, locale)
  const lines = [
    `سفارش ${order.reference ?? order.id}`,
    ...(order.items?.length
      ? order.items.flatMap((item) => [
          `${item.productTitle}${item.variationLabel ? ` — ${item.variationLabel}` : ''} — ${formatNumber(item.quantity, locale)} عدد`,
          ...(item.modifiers ?? []).map((modifier) => `${modifier.groupLabel}: ${modifier.optionLabel}`),
        ])
      : [`${order.productTitle ?? 'محصول'} — ${formatNumber(order.quantity ?? 1, locale)} عدد`]),
    ...(order.shippingLines?.length
      ? order.shippingLines.flatMap((line) => [
          `روش ارسال: ${line.methodTitle}`,
          line.freeShippingApplied || (line.total ?? 0) === 0
            ? 'هزینهٔ ارسال: رایگان'
            : `هزینهٔ ارسال: ${formatPrice(line.total ?? 0, order.currency, locale)}`,
          ...((line.packagingTotal ?? 0) > 0
            ? [`بسته‌بندی: ${formatPrice(line.packagingTotal ?? 0, order.currency, locale)}`]
            : line.packagingWaived
              ? ['بسته‌بندی: رایگان']
              : []),
        ])
      : []),
    ...(order.shippingAddress?.address1
      ? [
          `نشانی تحویل: ${[
            order.shippingAddress.state,
            order.shippingAddress.city,
            order.shippingAddress.address1,
            order.shippingAddress.address2,
          ]
            .filter(Boolean)
            .join('، ')}`,
        ]
      : []),
    ...((order.discountTotal ?? 0) > 0
      ? [`تخفیف: ${formatPrice(order.discountTotal ?? 0, order.currency, locale)}`]
      : []),
    `مبلغ: ${amount}`,
    order.status === 'paid' ? 'پرداخت تأیید شد.' : 'سفارش در انتظار پرداخت است.',
  ]

  await req.payload.sendEmail({
    html: lines.map((line) => `<p>${escapeHtml(line)}</p>`).join(''),
    from: process.env.EMAIL_FROM ?? `noreply@${site.domain}`,
    subject: `سفارش ${order.reference ?? order.id} — ${site.name}`,
    text: lines.join('\n'),
    to,
  })

  return 'sent'
}
