import type { CollectionConfig } from 'payload'

import { authenticated } from '../access/authenticated'
import { platformAdmin } from '../access/platformAdmin'
import { hiddenFromOperators } from '@/admin/visibility'
import { apiKeyAware } from '../access/siteApiKey'
import { FULFILLMENT_LABELS_FA, FULFILLMENT_STATES } from '@/lib/cafe-order'
import { currencyCodes, validatePriceMinor } from '../lib/money'
import { isMigrationWrite } from '../lib/migration-context'
import { idOf } from '../lib/ids'
import { isGatewayProvider, paymentProviderOptions } from '../payments'
import { restrictApiKeyOrderWrite } from './hooks/restrictApiKeyOrderWrite'
import { snapshotOrder } from './hooks/snapshotOrder'
import { emitOrderPaid } from './hooks/emitOrderPaid'
import { emitOrderSubmitted } from './hooks/emitOrderSubmitted'
import { emitOrderReversal } from './hooks/emitOrderReversal'
import { settleStock } from './hooks/settleStock'
import { migrationDetailsField, migrationSourceField } from './fields/migrationSource'
import { validateOrderCommerce } from './hooks/validateOrderCommerce'

/**
 * An order. The storefront's buy button still creates the original
 * one-product order, but the row is now genuinely multi-line (`items`) so a
 * WooCommerce order is never flattened into its first product (issue #166).
 * The historic `product`/`quantity`/`unitPrice` fields remain as a mirror of
 * the first line: checkout, receipts, the theme API and pre-existing rows
 * keep the shape they have always read, while totals, coupons, shipping,
 * tax, refunds and payment history live in the expanded fields below.
 *
 * Prices are **snapshots**, in the site's minor currency unit: a product's price
 * changes next season, the order must still say what was paid. Same for `currency`
 * — a site that later switches Rial→Toman must not rewrite history by a factor of ten.
 *
 * `read` is `authenticated`, never public: an order id is a uuid, not a capability.
 * The buyer-facing confirmation page reaches this row through a signed receipt in
 * `src/lib/order-receipt.ts`, which is the only front-end path to it.
 */
export const Orders: CollectionConfig<'orders'> = {
  slug: 'orders',
  access: {
    // Not `() => true`: this row is created by our checkout endpoint, with the site
    // resolved from the `Host` header. Left open, it would be the same hole the form
    // builder's submissions had — an anonymous POST choosing which site the document
    // belongs to — with money on the other end of it.
    create: authenticated,
    delete: platformAdmin,
    // A site API key reads its own orders and can update ordinary store payment
    // status. Café writes go through the dedicated state endpoint.
    read: apiKeyAware(authenticated),
    update: apiKeyAware(authenticated),
  },
  admin: {
    defaultColumns: ['reference', 'productTitle', 'total', 'status', 'createdAt'],
    description: 'فقط کارکنان سایت می‌توانند سفارش را ببینند. نشانی تأیید خرید با امضای یک‌بارمصرف باز می‌شود.',
    group: 'فروشگاه',
    hidden: hiddenFromOperators,
    useAsTitle: 'reference',
  },
  labels: {
    singular: 'سفارش',
    plural: 'سفارش‌ها',
  },
  /**
   * The café idempotency boundary (ESH-150).
   *
   * A checkout retry must return the order it already created, so "is there one for this
   * key?" has to be a single indexed lookup and has to be race-safe: two requests that
   * arrived within the same millisecond both read "no", both create, and the kitchen gets
   * two tickets. The **unique** index is what makes the loser of that race fail loudly
   * instead of silently duplicating; the endpoint catches the conflict and re-reads.
   *
   * PostgreSQL permits any number of `NULL`s in a unique index, so every legacy and
   * admin-created order — which carries no key — is unaffected.
   */
  indexes: [
    { fields: ['site', 'cafe.checkoutRequestId'], unique: true },
    // Retail has its own retry key. Deliberately a second index and a second group:
    // `cafe.checkoutRequestId` is also a café *mode marker*, so sharing it would make
    // an ordinary shop retry look like a table order to every consumer.
    { fields: ['site', 'retail.checkoutRequestId'], unique: true },
  ],
  fields: [
    {
      // What the buyer reads out on the phone. Random rather than sequential on
      // purpose: a per-site counter needs a table of its own and would leak "we sold
      // ۴۰ things this week" to anyone who guesses the next one.
      name: 'reference',
      type: 'text',
      label: 'کد پیگیری',
      admin: {
        readOnly: true,
      },
      index: true,
      required: true,
    },
    {
      name: 'status',
      type: 'select',
      access: { update: ({ doc }) => !doc?.cafe?.serviceMode },
      label: 'وضعیت پرداخت',
      defaultValue: 'pending',
      index: true,
      admin: {
        description:
          'چرخهٔ پرداخت، جدا از تأیید کافه. «پرداخت‌شده» یعنی پول رسیده، نه اینکه سفارش پذیرفته یا آماده شده باشد.',
      },
      options: [
        { label: 'در انتظار پرداخت', value: 'pending' },
        { label: 'پرداخت‌شده', value: 'paid' },
        { label: 'لغو شده', value: 'cancelled' },
        { label: 'بازگشت خورده', value: 'refunded' },
      ],
      required: true,
    },
    {
      name: 'product',
      type: 'relationship',
      label: 'محصول',
      maxDepth: 1,
      relationTo: 'products',
      required: true,
    },
    {
      // Snapshot, not a join: the product row stays editable and an order's history
      // does not. Renaming or unpublishing a product must not rewrite a receipt.
      name: 'productTitle',
      type: 'text',
      label: 'عنوان محصول',
      admin: {
        description: 'کپیِ عنوان لحظهٔ ثبت سفارش.',
        readOnly: true,
      },
    },
    {
      type: 'row',
      fields: [
        {
          name: 'quantity',
          type: 'number',
          label: 'تعداد',
          defaultValue: 1,
          // The storefront still caps a fresh purchase at `MAX_ORDER_QUANTITY`
          // in the checkout endpoint. The stored row must also be able to say
          // what a historical Woo order actually contained, so the schema
          // ceiling is a sanity bound, not the purchasable limit.
          max: 1000000,
          min: 1,
          required: true,
          admin: { width: '50' },
        },
        {
          name: 'unitPrice',
          type: 'number',
          label: 'قیمت هر عدد',
          min: 0,
          required: true,
          admin: {
            description: 'کپیِ قیمت لحظهٔ خرید، نه خودِ قیمت.',
            readOnly: true,
            width: '50',
          },
          validate: validatePriceMinor,
        },
      ],
    },
    {
      type: 'row',
      fields: [
        {
          name: 'total',
          type: 'number',
          label: 'مبلغ کل',
          min: 0,
          required: true,
          admin: {
            readOnly: true,
            width: '50',
          },
          validate: validatePriceMinor,
        },
        {
          name: 'currency',
          type: 'select',
          label: 'واحد پول',
          options: currencyCodes,
          required: true,
          admin: {
            readOnly: true,
            width: '50',
          },
        },
      ],
    },
    /**
     * ESH-150 — how this order is served and how it is paid.
     *
     * A **group**, not a flat scattering of fields, because these five belong to one
     * question ("where is this order and who is it for") and the answer is written once,
     * by the checkout endpoint, from the submitted service mode — never by a client
     * naming a site or a table id.
     *
     * `tableToken` is opaque: the CMS stores it to pass to Biza on `order.submitted` and
     * deliberately never resolves it. There is no `table` relationship here because this
     * deployment does not own tables; inventing one would make a CMS row the authority
     * for a floor plan it cannot see.
     */
    {
      name: 'cafe',
      type: 'group',
      label: 'سرویس کافه',
      admin: {
        description:
          'فقط برای سفارش‌های کافه پر می‌شود. سفارش‌های فروشگاهی این گروه را خالی دارند و رفتارشان تغییری نکرده است.',
      },
      fields: [
        {
          name: 'serviceMode',
          type: 'select',
          access: { create: () => false, update: () => false },
          label: 'نوع سرویس',
          index: true,
          admin: {
            description: '«حضوری» با نشان میز، «بیرون‌بر» بدون میز. ارسال و رزرو در این جریان پذیرفته نمی‌شود.',
            readOnly: true,
          },
          options: [
            { label: 'حضوری (سر میز)', value: 'dine_in' },
            { label: 'بیرون‌بر', value: 'takeaway' },
          ],
        },
        {
          name: 'tableToken',
          type: 'text',
          access: { create: () => false, update: () => false },
          label: 'نشان میز (توکن بیزا)',
          maxLength: 512,
          admin: {
            description:
              'توکن ماتِ صادرشده توسط بیزا؛ خودِ آیدی میز نیست و در این سامانه ترجمه نمی‌شود. کافه فقط همین را می‌شناسد.',
            readOnly: true,
          },
        },
        {
          name: 'paymentChoice',
          type: 'select',
          label: 'انتخاب پرداخت',
          admin: { readOnly: true },
          options: [
            { label: 'پرداخت آنلاین', value: 'online' },
            { label: 'پرداخت در صندوق', value: 'counter' },
          ],
        },
        {
          name: 'checkoutRequestId',
          type: 'text',
          label: 'شناسهٔ درخواست ثبت',
          index: true,
          maxLength: 128,
          admin: {
            description:
              'کلید یکتای دوباره‌فرستادن؛ تلاش مجدد با همین کلید همان سفارش را برمی‌گرداند و سفارش دوم نمی‌سازد.',
            readOnly: true,
          },
        },
        {
          name: 'cartFingerprint',
          type: 'text',
          label: 'اثر انگشت سبد',
          maxLength: 64,
          admin: {
            description:
              'خلاصهٔ خطوط همان لحظه؛ با شناسهٔ درخواست جفت می‌شود تا سبدِ عوض‌شده با کلید قبلی به سفارش قدیمی نچسبد.',
            readOnly: true,
          },
        },
        /**
         * The POS's own answer, written by Biza through its site key.
         *
         * `orders.status` cannot carry it: the kitchen accepting an unpaid counter order
         * and the guest paying online are independent facts, and an enum that tried to
         * hold both would make one of them unrepresentable.
         */
        {
          name: 'fulfillment',
          type: 'select',
          access: { create: () => false, update: () => false },
          label: 'وضعیت آماده‌سازی',
          defaultValue: 'awaiting_approval',
          index: true,
          admin: {
            description:
              'کارِ صندوق است، نه خریدار. تا وقتی کافه سفارش را نپذیرد، آشپزخانه چیزی دریافت نمی‌کند.',
          },
          options: FULFILLMENT_STATES.map((value) => ({ label: FULFILLMENT_LABELS_FA[value], value })),
        },
        {
          name: 'fulfillmentAt',
          type: 'date',
          access: { create: () => false, update: () => false },
          label: 'زمان آخرین تغییر آماده‌سازی',
          admin: { readOnly: true },
        },
        /**
         * Why the café said no.
         *
         * The staff member types it at the till, it is the only thing that turns
         * «رد شد» into an answer the guest can act on, and it exists on this side
         * for exactly one reader: the signed receipt. Written by the POS through
         * `cafeOrderState`, never by a buyer or a site editor.
         */
        {
          name: 'fulfillmentReason',
          type: 'text',
          access: { create: () => false, update: () => false },
          label: 'دلیل رد سفارش',
          maxLength: 200,
          admin: {
            description:
              'دلیل رد که صندوق بیزا ثبت می‌کند؛ روی رسید خریدار نمایش داده می‌شود.',
            readOnly: true,
          },
        },
        {
          name: 'tableLabel',
          type: 'text',
          access: { create: () => false, update: () => false },
          label: 'نام نمایشی میز',
          maxLength: 80,
          admin: { readOnly: true },
        },
      ],
    },
    {
      name: 'retail',
      type: 'group',
      label: 'ثبت فروشگاهی',
      admin: {
        description:
          'کلید یکتای دوباره‌فرستادن سفارش فروشگاهی. تلاش مجدد با همین کلید همان سفارش را برمی‌گرداند و سفارش دوم نمی‌سازد.',
      },
      fields: [
        {
          name: 'checkoutRequestId',
          type: 'text',
          label: 'شناسهٔ درخواست ثبت فروشگاهی',
          index: true,
          maxLength: 128,
          admin: { readOnly: true },
        },
        {
          name: 'cartFingerprint',
          type: 'text',
          label: 'اثر انگشت سبد فروشگاهی',
          maxLength: 128,
          admin: { readOnly: true },
        },
      ],
    },
    {
      name: 'buyer',
      type: 'group',
      label: 'خریدار',
      // Not localized: a name and a phone number are the same in every language the
      // site serves, and two copies would be two chances to disagree.
      fields: [
        {
          name: 'name',
          type: 'text',
          label: 'نام و نام خانوادگی',
          required: true,
        },
        {
          name: 'phone',
          type: 'text',
          label: 'تلفن همراه',
          required: true,
          admin: {
            description: 'برای هماهنگی ارسال. فقط رقم.',
          },
          validate: (value: string | null | undefined, options?: unknown) => {
            if (!value) return true

            // A historical import preserves the phone the source order
            // actually carried (landline, foreign, legacy formatting). That
            // is archived business data under an audited migration context,
            // not a new buyer typing at checkout — checkout keeps the
            // Iranian-mobile rule below.
            const root = options as
              | undefined
              | { data?: { site?: unknown }; req?: Parameters<typeof isMigrationWrite>[0] }
            if (root?.req && isMigrationWrite(root.req, idOf(root.data?.site) ?? undefined)) {
              return true
            }

            const digits = String(value).replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0))

            return /^0?9\d{9}$/.test(digits)
              ? true
              : 'شمارهٔ موبایل ایرانی معتبر وارد کنید (۱۱ رقم، با ۰ یا بدون آن).'
          },
        },
        {
          name: 'email',
          type: 'email',
          label: 'ایمیل',
        },
        {
          name: 'note',
          type: 'textarea',
          label: 'یادداشت',
        },
      ],
    },
    {
      name: 'payment',
      type: 'group',
      label: 'پرداخت',
      admin: {
        description: 'پر کردنش کارِ درگاه است، نه کاربر.',
      },
      fields: [
        {
          name: 'provider',
          type: 'select',
          label: 'درگاه',
          options: paymentProviderOptions,
          required: true,
        },
        {
          name: 'reference',
          type: 'text',
          label: 'کد رهگیری درگاه',
        },
        {
          name: 'paidAt',
          type: 'date',
          label: 'زمان پرداخت',
        },
        {
          name: 'mode',
          type: 'select',
          label: 'محیط پرداخت',
          admin: {
            /**
             * Only shown when the provider is one of the four PSPs; `bank` and `http` have no
             * sandbox. It is a snapshot of the gateway row's `mode` at checkout time, because
             * that row can be flipped to `live` afterwards and an order that was *taken* in
             * sandbox must still say so — a support conversation about an unpaid order starts
             * from this field.
             */
            condition: (_data, siblingData) => isGatewayProvider(siblingData?.provider as string),
            description: '«آزمایشی» یعنی پولی جابه‌جا نشده است.',
          },
          options: [
            { label: 'عملیاتی', value: 'live' },
            { label: 'آزمایشی', value: 'sandbox' },
          ],
        },
        {
          name: 'gatewayData',
          type: 'json',
          label: 'دادهٔ درگاه',
          access: {
            // Not writable by any caller. `applyPayment` (`src/endpoints/checkout.ts`) writes
            // it under `overrideAccess`, which is the only path that should: it is the
            // adapter's account of what the PSP said, and a tenant able to set it could
            // manufacture a `settled: true` for an order nobody paid.
            create: () => false,
            update: () => false,
          },
          admin: {
            description:
              'آنچه درگاه برگرداند: شناسهٔ توکن، مبلغ تأییدشده، وضعیت تسویه، کد خطا. برای تطبیق با پنل پذیرنده. این مقدار هیچ‌وقت دلیلِ «پرداخت‌شده» شدن سفارش نیست — آن را خودِ سرور از درگاه می‌پرسد.',
            readOnly: true,
          },
        },
      ],
    },
    {
      name: 'items',
      type: 'array',
      label: 'سطرهای سفارش',
      admin: {
        description: 'سطر اول در فیلدهای قدیمی «محصول/تعداد/قیمت» هم بازتاب می‌یابد تا API و رسیدهای قبلی همان بمانند.',
      },
      labels: { plural: 'سطرها', singular: 'سطر' },
      fields: [
        { name: 'product', type: 'relationship', label: 'محصول', relationTo: 'products', required: true },
        { name: 'productTitle', type: 'text', label: 'عنوان هنگام خرید', required: true },
        { name: 'variationKey', type: 'text', label: 'کلید تنوع', index: true },
        { name: 'variationLabel', type: 'text', label: 'برچسب تنوع هنگام خرید' },
        { name: 'sku', type: 'text', label: 'کد کالا هنگام خرید' },
        {
          name: 'externalInventory',
          type: 'checkbox',
          label: 'موجودی متعلق به سامانهٔ مبدأ هنگام سفارش',
          defaultValue: false,
          admin: { readOnly: true },
        },
        {
          name: 'modifiers',
          type: 'array',
          label: 'افزودنی‌های انتخاب‌شده هنگام سفارش',
          admin: { readOnly: true },
          fields: [
            { name: 'groupSourceId', type: 'text', label: 'شناسهٔ گروه', required: true },
            { name: 'groupLabel', type: 'text', label: 'عنوان گروه', required: true },
            { name: 'optionSourceId', type: 'text', label: 'شناسهٔ گزینه', required: true },
            { name: 'optionLabel', type: 'text', label: 'عنوان گزینه', required: true },
            { name: 'quantity', type: 'number', label: 'تعداد', defaultValue: 1, min: 1, required: true },
            {
              name: 'priceDelta',
              type: 'number',
              label: 'تغییر قیمت در واحد خرد',
              required: true,
              validate: (value: unknown) => Number.isSafeInteger(value) ? true : 'مبلغ باید عدد صحیح باشد.',
            },
          ],
        },
        { name: 'quantity', type: 'number', label: 'تعداد', max: 1000000, min: 1, required: true },
        { name: 'weightGrams', type: 'number', label: 'وزن واحد هنگام خرید (گرم)', min: 1, admin: { readOnly: true } },
        { name: 'weightTotalGrams', type: 'number', label: 'وزن سطر هنگام خرید (گرم)', min: 1, admin: { readOnly: true } },
        { name: 'unitPrice', type: 'number', label: 'قیمت واحد', min: 0, required: true, validate: validatePriceMinor },
        { name: 'subtotal', type: 'number', label: 'جمع پیش از تخفیف', min: 0, required: true, validate: validatePriceMinor },
        { name: 'taxTotal', type: 'number', label: 'مالیات سطر', defaultValue: 0, min: 0, validate: validatePriceMinor },
        { name: 'total', type: 'number', label: 'جمع سطر پس از تخفیف', min: 0, required: true, validate: validatePriceMinor },
        { name: 'sourceLineId', type: 'text', label: 'شناسه سطر در مبدأ', index: true },
      ],
    },
    {
      name: 'customer',
      type: 'relationship',
      label: 'مشتری فروشگاه',
      relationTo: 'customers',
    },
    { name: 'customerNote', type: 'textarea', label: 'یادداشت مشتری' },
    {
      name: 'billingAddress',
      type: 'group',
      label: 'نشانی صورت‌حساب',
      fields: [
        { name: 'firstName', type: 'text', label: 'نام' },
        { name: 'lastName', type: 'text', label: 'نام خانوادگی' },
        { name: 'company', type: 'text', label: 'شرکت' },
        { name: 'address1', type: 'text', label: 'نشانی ۱' },
        { name: 'address2', type: 'text', label: 'نشانی ۲' },
        { name: 'city', type: 'text', label: 'شهر' },
        { name: 'state', type: 'text', label: 'استان' },
        { name: 'postcode', type: 'text', label: 'کد پستی' },
        { name: 'country', type: 'text', label: 'کشور' },
        { name: 'phone', type: 'text', label: 'تلفن' },
        { name: 'email', type: 'email', label: 'ایمیل' },
      ],
    },
    {
      name: 'shippingAddress',
      type: 'group',
      label: 'نشانی ارسال',
      fields: [
        { name: 'firstName', type: 'text', label: 'نام' },
        { name: 'lastName', type: 'text', label: 'نام خانوادگی' },
        { name: 'company', type: 'text', label: 'شرکت' },
        { name: 'address1', type: 'text', label: 'نشانی ۱' },
        { name: 'address2', type: 'text', label: 'نشانی ۲' },
        { name: 'city', type: 'text', label: 'شهر' },
        { name: 'state', type: 'text', label: 'استان' },
        { name: 'provinceId', type: 'text', label: 'شناسهٔ استان', index: true },
        { name: 'cityId', type: 'text', label: 'شناسهٔ شهر', index: true },
        { name: 'postcode', type: 'text', label: 'کد پستی' },
        { name: 'country', type: 'text', label: 'کشور' },
        { name: 'phone', type: 'text', label: 'تلفن' },
        { name: 'email', type: 'email', label: 'ایمیل' },
      ],
    },
    {
      type: 'row',
      fields: [
        { name: 'subtotal', type: 'number', label: 'جمع سطرها', admin: { width: '25' }, min: 0, validate: validatePriceMinor },
        { name: 'discountTotal', type: 'number', label: 'تخفیف', admin: { width: '25' }, defaultValue: 0, min: 0, validate: validatePriceMinor },
        { name: 'shippingTotal', type: 'number', label: 'هزینه ارسال', admin: { width: '25' }, defaultValue: 0, min: 0, validate: validatePriceMinor },
        { name: 'taxTotal', type: 'number', label: 'مالیات', admin: { width: '25' }, defaultValue: 0, min: 0, validate: validatePriceMinor },
      ],
    },
    {
      name: 'coupons',
      type: 'array',
      label: 'کوپن‌های اعمال‌شده',
      labels: { plural: 'کوپن‌ها', singular: 'کوپن' },
      fields: [
        { name: 'coupon', type: 'relationship', label: 'کوپن', relationTo: 'coupons' },
        { name: 'code', type: 'text', label: 'کد هنگام خرید', required: true },
        { name: 'discount', type: 'number', label: 'مبلغ تخفیف', defaultValue: 0, min: 0, validate: validatePriceMinor },
      ],
    },
    {
      name: 'shippingLines',
      type: 'array',
      label: 'سطرهای ارسال',
      labels: { plural: 'سطرهای ارسال', singular: 'سطر ارسال' },
      fields: [
        { name: 'methodId', type: 'text', label: 'شناسه روش' },
        { name: 'methodTitle', type: 'text', label: 'عنوان روش هنگام خرید', required: true },
        {
          name: 'rateSource',
          type: 'select',
          label: 'منبع نرخ هنگام خرید',
          defaultValue: 'fixed',
          options: [
            { label: 'مبلغ ثابت', value: 'fixed' },
            { label: 'نرخ زندهٔ پست', value: 'postrate' },
          ],
        },
        {
          name: 'carrier',
          type: 'json',
          label: 'جزئیات نرخ پست هنگام خرید',
          admin: { readOnly: true },
        },
        { name: 'total', type: 'number', label: 'هزینهٔ ارسال', defaultValue: 0, min: 0, validate: validatePriceMinor },
        { name: 'taxTotal', type: 'number', label: 'مالیات ارسال', defaultValue: 0, min: 0, validate: validatePriceMinor },
        { name: 'packagingTotal', type: 'number', label: 'هزینهٔ بسته‌بندی هنگام خرید', defaultValue: 0, min: 0, validate: validatePriceMinor },
        { name: 'packagingWaived', type: 'checkbox', label: 'بسته‌بندی به‌خاطر ارسال رایگان بخشیده شد', defaultValue: false },
        { name: 'freeShippingApplied', type: 'checkbox', label: 'ارسال رایگان اعمال شد', defaultValue: false },
        {
          name: 'freeShippingPolicy',
          type: 'select',
          label: 'سیاست ارسال رایگان هنگام خرید',
          options: [
            { label: 'هزینهٔ ثابت', value: 'fixed' },
            { label: 'همیشه رایگان', value: 'always' },
            { label: 'رایگان از آستانه', value: 'threshold' },
          ],
        },
        { name: 'freeShippingThreshold', type: 'number', label: 'آستانهٔ ارسال رایگان هنگام خرید', min: 0, validate: validatePriceMinor },
      ],
    },
    {
      name: 'taxLines',
      type: 'array',
      label: 'سطرهای مالیات',
      labels: { plural: 'سطرهای مالیات', singular: 'سطر مالیات' },
      fields: [
        { name: 'label', type: 'text', label: 'عنوان', required: true },
        { name: 'rateCode', type: 'text', label: 'کد نرخ' },
        { name: 'ratePercent', type: 'number', label: 'درصد', min: 0 },
        { name: 'taxTotal', type: 'number', label: 'مالیات کالا', defaultValue: 0, min: 0, validate: validatePriceMinor },
        { name: 'shippingTaxTotal', type: 'number', label: 'مالیات ارسال', defaultValue: 0, min: 0, validate: validatePriceMinor },
      ],
    },
    {
      name: 'fees',
      type: 'array',
      label: 'هزینه‌های دیگر',
      labels: { plural: 'هزینه‌ها', singular: 'هزینه' },
      fields: [
        {
          name: 'feeType',
          type: 'select',
          label: 'نوع هزینه',
          defaultValue: 'other',
          options: [
            { label: 'بسته‌بندی', value: 'packaging' },
            { label: 'سایر', value: 'other' },
          ],
        },
        { name: 'name', type: 'text', label: 'عنوان', required: true },
        {
          name: 'total',
          type: 'number',
          label: 'مبلغ (منفی یعنی کسر از سفارش)',
          required: true,
          validate: (value: number | null | undefined) =>
            value === null || value === undefined || Number.isInteger(value)
              ? true
              : 'مبلغ هزینه باید عدد صحیح در واحد خرد باشد.',
        },
        { name: 'taxTotal', type: 'number', label: 'مالیات', defaultValue: 0, min: 0, validate: validatePriceMinor },
      ],
    },
    {
      name: 'refunds',
      type: 'array',
      label: 'بازپرداخت‌ها',
      labels: { plural: 'بازپرداخت‌ها', singular: 'بازپرداخت' },
      fields: [
        { name: 'sourceId', type: 'text', label: 'شناسه در مبدأ', index: true },
        { name: 'amount', type: 'number', label: 'مبلغ', min: 0, required: true, validate: validatePriceMinor },
        { name: 'reason', type: 'textarea', label: 'دلیل' },
        { name: 'refundedAt', type: 'date', label: 'زمان بازپرداخت' },
        { name: 'transactionId', type: 'text', label: 'شناسه تراکنش' },
      ],
    },
    {
      name: 'paymentHistory',
      type: 'array',
      label: 'تاریخچه پرداخت',
      labels: { plural: 'رویدادهای پرداخت', singular: 'رویداد پرداخت' },
      fields: [
        { name: 'methodId', type: 'text', label: 'شناسه روش مبدأ' },
        { name: 'methodTitle', type: 'text', label: 'عنوان روش' },
        { name: 'transactionId', type: 'text', label: 'شناسه تراکنش' },
        { name: 'status', type: 'text', label: 'وضعیت' },
        { name: 'amount', type: 'number', label: 'مبلغ', min: 0, validate: validatePriceMinor },
        { name: 'paidAt', type: 'date', label: 'زمان' },
        { name: 'note', type: 'textarea', label: 'یادداشت' },
      ],
    },
    migrationSourceField({ optional: true }),
    migrationDetailsField(),
  ],
  hooks: {
    // `emitOrderSubmitted` sits beside the others, not before `settleStock`: create-time
    // and status-change-time hooks are independent, and the order in this array is only
    // about which write happens first for a row that is both (never here — create cannot
    // also be a paid transition).
    afterChange: [settleStock, emitOrderSubmitted, emitOrderPaid, emitOrderReversal],
    // Strip fields outside the site key's allow-list before commerce validation.
    beforeValidate: [restrictApiKeyOrderWrite, validateOrderCommerce, snapshotOrder],
  },
  timestamps: true,
}
