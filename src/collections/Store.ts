import type { CollectionConfig } from 'payload'

import { authenticated } from '../access/authenticated'
import { currencyCodes, currencies } from '../lib/money'
import { paymentProviderOptions } from '../payments'
import { scopedPublicRead } from '../access/siteRead'
import { hiddenFromOperators } from '@/admin/visibility'
import { revalidateSiteGlobal, revalidateSiteGlobalDelete } from '@/hooks/revalidateSiteGlobal'
import { guardStoreShipping } from './hooks/storeShipping'
import { guardStorePostrate } from './hooks/storePostrate'
import { postrateCityOptions, postrateServiceOptions } from '@/postrate/cities'

/**
 * A store site's commerce settings — one document per site, edited like a global.
 *
 * Per-site, not per-product and not platform-wide, because both of those get the
 * answer wrong: a currency is a property of who is being paid, and a single global
 * setting would make "sell in Toman" the platform's opinion instead of the
 * customer's.
 *
 * Registered `isGlobal: true` in the multi-tenant plugin's `collections` map, like
 * `theme`, `header` and `footer` — Payload globals cannot be tenant-scoped.
 */
export const Store: CollectionConfig<'store'> = {
  slug: 'store',
  access: {
    create: authenticated,
    delete: authenticated,
    // Public, and only because everything public is a rendering input: the
    // storefront needs the currency to draw a price at all. The one field a visitor
    // must never see — the card number to transfer to — locks its own read below.
    read: scopedPublicRead(),
    update: authenticated,
  },
  admin: {
    group: 'فروشگاه',
    hidden: hiddenFromOperators,
  },
  labels: {
    singular: 'فروشگاه',
    plural: 'فروشگاه',
  },
  fields: [
    {
      name: 'currency',
      type: 'select',
      label: 'واحد پول',
      defaultValue: 'IRT',
      options: currencyCodes.map((code) => ({
        label:
          code === 'IRT'
            ? 'تومان (پیش‌فرض)'
            : code === 'IRR'
              ? 'ریال (واحد رسمی — ۱۰ ریال = ۱ تومان)'
              : `${currencies[code].unit.en} (${code})`,
        value: code,
      })),
      required: true,
      admin: {
        description:
          'همهٔ قیمت‌های همین سایت بر حسب همین واحد نوشته و محاسبه می‌شوند. تبدیل تومان به ریال در کد انجام نمی‌شود: واحد را یک‌بار انتخاب کنید.',
      },
    },
    {
      name: 'paymentProvider',
      type: 'select',
      label: 'روش دریافت وجه',
      admin: {
        description:
          '«کارت به کارت» به شمارهٔ کارت پایین نیاز دارد؛ «درگاه HTTP» به متغیرهای محیطی PAYMENT_HTTP_* — بدون آن‌ها، پرداخت با خطای «پیکربندی نشده» رد می‌شود.',
      },
      defaultValue: 'bank',
      options: paymentProviderOptions,
      required: true,
    },
    {
      name: 'shipping',
      type: 'group',
      label: 'ارسال کالا',
      admin: {
        description:
          'ارسال برای فروشگاه‌های کالایی است. با فعال‌کردن آن، انتخاب روش ارسال در سبد و تسویهٔ خریدار الزامی می‌شود.',
      },
      fields: [
        {
          name: 'enabled',
          type: 'checkbox',
          label: 'ارسال کالا فعال است',
          defaultValue: false,
          admin: {
            description:
              'برای فعال‌کردن باید حداقل یک روش ارسال فعال با واحد پول فعلی فروشگاه وجود داشته باشد. با فعال‌شدن، خرید بدون انتخاب روش ارسال معتبر پذیرفته نمی‌شود.',
          },
        },
        {
          name: 'settingsLink',
          type: 'ui',
          admin: {
            components: {
              Field: '@/shipping/admin/StoreShippingLink',
            },
          },
        },
      ],
    },
    {
      name: 'postrate',
      type: 'group',
      label: 'پست‌ریت (نرخ زنده پست)',
      admin: {
        description:
          'کلید API پست‌ریت مخصوص همین دامنه است؛ فقط برای روش‌هایی که «نرخ زنده پست» را انتخاب کرده‌اند استفاده می‌شود. کلید در پاسخ عمومی فروشگاه نمایش داده نمی‌شود.',
      },
      fields: [
        {
          name: 'enabled',
          type: 'checkbox',
          label: 'محاسبهٔ نرخ پست با پست‌ریت فعال است',
          defaultValue: false,
          admin: {
            description:
              'برای فعال‌کردن، کلید API و شهر مبدأ را وارد کنید. نرخ فقط برای شهرهای پشتیبانی‌شدهٔ پست‌ریت (تهران، اصفهان، مشهد، شیراز، تبریز، کرج، رشت، اهواز) قابل استعلام است.',
          },
        },
        {
          name: 'apiKey',
          type: 'text',
          label: 'کلید API پست‌ریت',
          access: {
            // `store` is publicly readable for prices and currency. A carrier token has
            // no business in that response; only a signed-in site member may read it.
            read: ({ req: { user } }) => Boolean(user),
          },
          admin: {
            description:
              'کلید دامنهٔ همین فروشگاه از پنل پست‌ریت (postrate.ir/dashboard). مثال: pr_live_… — این کلید فقط در سرور استفاده می‌شود و به مرورگر خریدار نمی‌رود.',
          },
        },
        {
          name: 'originCity',
          type: 'select',
          label: 'شهر مبدأ',
          defaultValue: 'tehran',
          options: postrateCityOptions,
        },
        {
          name: 'service',
          type: 'select',
          label: 'سرویس پیش‌فرض پست',
          defaultValue: 'pishtaz',
          options: postrateServiceOptions,
        },
        {
          type: 'row',
          fields: [
            {
              name: 'defaultWeightGrams',
              type: 'number',
              label: 'وزن پیش‌فرض هر قلم (گرم)',
              defaultValue: 500,
              min: 1,
              max: 30000,
              admin: {
                description:
                  'برای محصولاتی که وزنشان ثبت نشده است. در صورت ثبت weightGrams روی محصول یا تنوع، همان اولویت دارد.',
                width: '50',
              },
            },
            {
              name: 'defaultCartonSize',
              type: 'select',
              label: 'سایز کارتن پیش‌فرض',
              options: Array.from({ length: 9 }, (_, index) => ({
                label: index === 8 ? 'نامتعارف یا بزرگ‌تر از ۹' : `سایز ${index + 1}`,
                value: String(index + 1),
              })),
              admin: {
                description: 'اختیاری؛ اگر خالی بماند پست‌ریت بر اساس وزن تخمین می‌زند.',
                width: '50',
              },
            },
          ],
        },
      ],
    },
    {
      name: 'paymentInstructions',
      type: 'textarea',
      label: 'دستور پرداخت',
      admin: {
        description:
          'شمارهٔ کارت یا هر متنی که خریدار باید ببیند تا پول را بفرستد. در API عمومی و در جست‌وجو نمایش داده نمی‌شود.',
      },
      // Field-level, not just a render-time choice: `store` is publicly readable so
      // the storefront can format prices, and a card number must not ride along in
      // that response. `src/lib/order-receipt.ts` is the only reader that gets it,
      // for one order, behind a signed link.
      access: {
        read: ({ req: { user } }) => Boolean(user),
      },
      localized: true,
    },
  ],
  hooks: {
    beforeChange: [guardStoreShipping, guardStorePostrate],
    afterChange: [revalidateSiteGlobal('store')],
    afterDelete: [revalidateSiteGlobalDelete('store')],
  },
}
