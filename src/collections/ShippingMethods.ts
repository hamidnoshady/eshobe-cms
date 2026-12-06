import type { CollectionConfig } from 'payload'

import { authenticated } from '../access/authenticated'
import { platformAdmin } from '../access/platformAdmin'
import { hiddenFromOperators } from '@/admin/visibility'
import { currencyCodes, validatePriceMinor } from '@/lib/money'
import { cityOptions, provinceOptions } from '@/shipping/regions'
import { shippingMethodEndpoints } from '@/shipping/endpoints'
import {
  normalizeShippingMethod,
  validateShippingMethod,
} from './hooks/shippingMethods'

/**
 * A shop's own delivery options.
 *
 * Owner-managed and site-scoped like products and coupons: one row is one way this
 * shop can deliver («پست پیشتاز», «پیک تهران»), and every row is priced in the same
 * integer minor unit as the products it delivers. The collection is deliberately not
 * a Payload global: a site can have zero, one or fifty methods, and `isGlobal` means
 * exactly one document.
 *
 * Methods start **inactive**. Saving a row is a draft-like act — the owner can preview
 * it, duplicate it, reorder it — and turning it on is the separate, explicit decision
 * that makes it quotable. `archived` is the retirement door: it keeps the row (and the
 * name an old order points at) while removing it from every future quote.
 *
 * `delete` is platform-staff only. A tenant archives; deleting a method that an order
 * names would make history unreadable for the sake of tidying a list.
 */
export const ShippingMethods: CollectionConfig<'shipping-methods'> = {
  slug: 'shipping-methods',
  access: {
    create: authenticated,
    delete: platformAdmin,
    read: authenticated,
    update: authenticated,
  },
  admin: {
    defaultColumns: [
      'name',
      'availabilityMode',
      'shippingFee',
      'packagingFee',
      'freeShippingPolicy',
      'active',
      'displayOrder',
    ],
    description:
      'روش‌های ارسال این فروشگاه. روش تازه غیرفعال ذخیره می‌شود؛ پس از بازبینی پیش‌نمایش، آن را فعال کنید. روش بایگانی‌شده از سفارش‌های تازه حذف می‌شود اما در تاریخچه می‌ماند.',
    group: 'فروشگاه',
    hidden: hiddenFromOperators,
    useAsTitle: 'name',
  },
  labels: {
    plural: 'روش‌های ارسال',
    singular: 'روش ارسال',
  },
  defaultSort: 'displayOrder',
  endpoints: shippingMethodEndpoints,
  fields: [
    {
      name: 'ownerTools',
      type: 'ui',
      admin: {
        components: {
          Field: '@/shipping/admin/ShippingMethodTools',
        },
      },
    },
    {
      name: 'name',
      type: 'text',
      label: 'نام روش ارسال',
      localized: true,
      maxLength: 120,
      required: true,
      admin: {
        description: 'همان چیزی که خریدار در سبد و تسویه می‌بیند؛ مثلاً «پست پیشتاز».',
      },
    },
    {
      name: 'description',
      type: 'textarea',
      label: 'توضیح کوتاه',
      localized: true,
      maxLength: 1000,
      admin: {
        description: 'اختیاری. در کنار نام روش، وقتی چند گزینه وجود دارد، نمایش داده می‌شود.',
      },
    },
    {
      name: 'deliveryEstimate',
      type: 'text',
      label: 'زمان تقریبی تحویل',
      localized: true,
      maxLength: 120,
      admin: {
        description: 'اختیاری؛ مثلاً «۲ تا ۳ روز کاری».',
      },
    },
    {
      name: 'availabilityMode',
      type: 'select',
      label: 'مقصدها',
      defaultValue: 'all',
      options: [
        { label: 'همهٔ مقصدهایی که فروشگاه به آن‌ها ارسال می‌کند', value: 'all' },
        { label: 'فقط استان/شهرهای انتخاب‌شده', value: 'selected' },
      ],
      required: true,
      admin: {
        description:
          '«همه» یعنی هر نشانی که در فرم خرید وارد شود. «انتخاب‌شده» یعنی فقط استان‌ها یا شهرهای فهرست پایین.',
        position: 'sidebar',
      },
    },
    {
      name: 'destinations',
      type: 'array',
      label: 'مقصدهای مجاز',
      labels: { plural: 'مقصدها', singular: 'مقصد' },
      admin: {
        condition: (data) => data?.availabilityMode === 'selected',
        description:
          'هر ردیف یک استان (همهٔ شهرها) یا یک شهر مشخص است. اگر یک شهر انتخاب شود، فقط همان شهر مشمول است.',
        initCollapsed: false,
      },
      fields: [
        {
          name: 'provinceId',
          type: 'select',
          label: 'استان',
          options: provinceOptions,
          required: true,
        },
        {
          name: 'cityId',
          type: 'select',
          label: 'شهر',
          options: cityOptions,
          admin: {
            condition: (_data, siblingData) => Boolean(siblingData?.provinceId),
            description: 'خالی بگذارید تا همهٔ شهرهای این استان مشمول باشند.',
          },
        },
      ],
    },
    {
      name: 'rateSource',
      type: 'select',
      label: 'منبع نرخ ارسال',
      defaultValue: 'fixed',
      options: [
        { label: 'مبلغ ثابت (همین صفحه)', value: 'fixed' },
        { label: 'نرخ زندهٔ پست با پست‌ریت', value: 'postrate' },
      ],
      admin: {
        description:
          'برای «پست پیشتاز/سفارشی» با نرخ روز، پست‌ریت را انتخاب کنید. نرخ از API پست‌ریت و بر اساس وزن و مقصد محاسبه می‌شود؛ مبلغ ثابت پایین نادیده گرفته می‌شود.',
      },
    },
    {
      type: 'row',
      fields: [
        {
          name: 'postrateService',
          type: 'select',
          label: 'سرویس پست‌ریت',
          options: [
            { label: 'پست پیشتاز', value: 'pishtaz' },
            { label: 'پست سفارشی', value: 'sefareshi' },
          ],
          admin: {
            condition: (data) => data?.rateSource === 'postrate',
            description: 'خالی یعنی سرویس پیش‌فرض تنظیمات فروشگاه.',
            width: '50',
          },
        },
        {
          name: 'postrateCartonSize',
          type: 'select',
          label: 'سایز کارتن این روش',
          options: Array.from({ length: 9 }, (_, index) => ({
            label: index === 8 ? 'نامتعارف یا بزرگ‌تر از ۹' : `سایز ${index + 1}`,
            value: String(index + 1),
          })),
          admin: {
            condition: (data) => data?.rateSource === 'postrate',
            description: 'خالی یعنی سایز پیش‌فرض تنظیمات فروشگاه.',
            width: '50',
          },
        },
      ],
    },
    {
      type: 'row',
      fields: [
        {
          name: 'shippingFee',
          type: 'number',
          label: 'هزینهٔ ارسال (واحد خرد)',
          defaultValue: 0,
          min: 0,
          required: true,
          validate: validatePriceMinor,
          admin: {
            condition: (data) => data?.rateSource !== 'postrate',
            description: 'مبلغ ثابت برای هر سفارش، در واحد پول همین سایت. برای ۸۰٬۰۰۰ تومان، ۸۰۰۰۰.',
            width: '50',
          },
        },
        {
          name: 'packagingFee',
          type: 'number',
          label: 'هزینهٔ بسته‌بندی (واحد خرد)',
          defaultValue: 0,
          min: 0,
          validate: validatePriceMinor,
          admin: {
            description: 'مبلغ ثابت و مستقل برای هر سفارش؛ پیش‌فرض صفر.',
            width: '50',
          },
        },
      ],
    },
    {
      name: 'freeShippingPolicy',
      type: 'select',
      label: 'سیاست ارسال رایگان',
      defaultValue: 'fixed',
      options: [
        { label: 'هزینهٔ ثابت', value: 'fixed' },
        { label: 'همیشه رایگان', value: 'always' },
        { label: 'رایگان از مبلغ مشخصی از کالاها', value: 'threshold' },
      ],
      required: true,
      admin: {
        condition: (data) => data?.rateSource !== 'postrate',
        description: 'روش‌های نرخ زندهٔ پست همیشه با نرخ همان استعلام محاسبه می‌شوند.',
      },
    },
    {
      name: 'freeShippingThreshold',
      type: 'number',
      label: 'آستانهٔ ارسال رایگان (واحد خرد، پس از تخفیف)',
      min: 0,
      validate: validatePriceMinor,
      admin: {
        condition: (data) =>
          data?.rateSource !== 'postrate' && data?.freeShippingPolicy === 'threshold',
        description:
          'مبنای مقایسه، جمع کالاها پس از تخفیف است؛ نه مبلغ کل با ارسال و بسته‌بندی. برای ۲٬۰۰۰٬۰۰۰ تومان، ۲۰۰۰۰۰۰.',
      },
    },
    {
      name: 'waivePackagingWhenFree',
      type: 'checkbox',
      label: 'وقتی ارسال رایگان شد، بسته‌بندی هم رایگان شود',
      defaultValue: false,
      admin: {
        condition: (data) =>
          data?.rateSource !== 'postrate' && data?.freeShippingPolicy !== 'fixed',
        description:
          'پیش‌فرض خاموش است: ارسال رایگان یعنی هزینهٔ ارسال صفر، نه بسته‌بندی. برای روش‌هایی که بسته‌بندی هدیه دارند، خاموش بگذارید.',
      },
    },
    {
      name: 'displayOrder',
      type: 'number',
      label: 'ترتیب نمایش',
      min: 0,
      index: true,
      admin: {
        description: 'عدد کوچک‌تر بالاتر می‌آید. ترتیب را می‌توانید از دکمه‌های بالای صفحه هم جابه‌جا کنید.',
        position: 'sidebar',
      },
    },
    {
      name: 'active',
      type: 'checkbox',
      label: 'فعال (در خرید نمایش داده شود)',
      defaultValue: false,
      index: true,
      admin: {
        description: 'روش تازه همیشه غیرفعال ذخیره می‌شود. تا فعال نشود در هیچ استعلامی نمی‌آید.',
        position: 'sidebar',
      },
    },
    {
      name: 'archived',
      type: 'checkbox',
      label: 'بایگانی‌شده',
      defaultValue: false,
      index: true,
      admin: {
        description:
          'روش بایگانی‌شده از سفارش‌های تازه حذف می‌شود، اما هویت و نام آن برای سفارش‌های قبلی می‌ماند.',
        position: 'sidebar',
      },
    },
    {
      name: 'currency',
      type: 'select',
      label: 'واحد پول مبالغ',
      options: currencyCodes,
      access: {
        // Derived from the site's store settings on create and after an explicit
        // currency review. A caller that could set this could quote Rial amounts
        // against a Toman shop.
        create: () => false,
        update: () => false,
      },
      admin: {
        description:
          'واحد پولی که این مبالغ با آن ثبت شده‌اند. اگر واحد پول فروشگاه عوض شود، تا بازبینی و ذخیرهٔ دوباره، این روش در استعلام‌ها نمی‌آید.',
        position: 'sidebar',
        readOnly: true,
      },
    },
    {
      name: 'currencyReviewConfirmed',
      type: 'checkbox',
      label: 'بازبینی واحد پول را انجام دادم',
      defaultValue: false,
      admin: {
        description:
          'فقط وقتی واحد پول فروشگاه تغییر کرده است لازم است. با زدن این کادر و ذخیره، مبالغ فعلی به واحد جدید نسبت داده می‌شوند؛ اعداد را از نو بررسی کنید.',
        position: 'sidebar',
      },
    },
    {
      name: 'preview',
      type: 'ui',
      admin: {
        components: {
          Field: '@/shipping/admin/ShippingMethodPreview',
        },
      },
    },
  ],
  hooks: {
    beforeValidate: [validateShippingMethod],
    beforeChange: [normalizeShippingMethod],
  },
  timestamps: true,
}
