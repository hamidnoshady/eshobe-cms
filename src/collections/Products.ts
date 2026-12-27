import type { CollectionConfig, Field, NumberFieldSingleValidation } from 'payload'

import { slugField, validations } from 'payload'

import { authenticated } from '../access/authenticated'
import { authenticatedOrPublished } from '../access/authenticatedOrPublished'
import { apiKeyAware, apiKeyCreateAware, apiKeyUpdateAware, forceApiKeySite, forceApiKeySiteBeforeValidate } from '../access/siteApiKey'
import { scopedPublishedRead } from '../access/siteRead'
import { writeUnlessPublishing } from '../access/publish'
import { PRODUCTS_BASE } from '@/lib/slug'
import { slugifyField } from '@/lib/slug'

import { hiddenFromOperators } from '@/admin/visibility'
import { generatePreviewPath } from '../utilities/generatePreviewPath'
import { revalidateSiteDoc, revalidateSiteDocDelete } from '../hooks/revalidateSiteDoc'
import { generateSlugBeforeValidation } from '../hooks/generateSlugBeforeValidation'
import { uniqueSlugPerSite } from '../hooks/uniqueSlugPerSite'
import { validatePriceMinor } from '../lib/money'
import { userOwnsSite } from '@/lib/commerce-permissions'
import { MAX_MENU_OPTIONS, MAX_MENU_SELECTIONS } from '@/lib/cafe-menu'
import { validateSaleWindow } from '@/lib/product-commerce'
import { enforceQuota } from '@/collections/hooks/enforceQuota'
import { migrationDetailsField, migrationSourceField } from './fields/migrationSource'
import { menuSourceFields } from './fields/menuSource'
import { validateMenuSource } from './hooks/validateMenuSource'
import { validateProductCommerce } from './hooks/validateProductCommerce'
import { deriveProductCommerce } from './hooks/deriveProductCommerce'
import { recordStockAdjustments } from './hooks/recordStockAdjustments'
import { stampBizamizSaleRequest } from './hooks/stampBizamizSaleRequest'
import {
  commerceFieldUpdate,
  commerceRequestFieldUpdate,
  projectionFieldUpdate,
  serviceWrittenField,
} from './hooks/commerceAccess'

const validateInventory: NumberFieldSingleValidation = (value, options) => {
  const data = options.data as { menuSourceSystem?: string | null } | undefined
  return validations.number(value, { ...options, required: data?.menuSourceSystem === 'biza_miz' ? false : options.required })
}

/** A `collapsible` keeps field paths identical to the flat schema — it is a section, not a group. */
const section = (label: string, fields: Field[], initCollapsed = false): Field =>
  ({
    type: 'collapsible',
    label,
    admin: { initCollapsed },
    fields,
  }) as Field

type ConditionArgs = { operation?: string; user?: unknown }

/**
 * Hides a commerce control from an editor on an existing document. Creation is
 * left visible so a first save still carries a price; the server-side field
 * access is the boundary, this only stops the form offering an edit that the
 * server would silently discard.
 */
const ownerOnUpdate = (
  data: Record<string, unknown> | undefined,
  _sibling: unknown,
  { operation, user }: ConditionArgs,
): boolean => operation === 'create' || userOwnsSite(user, data?.site)

const ownerAndStandalone = (
  data: Record<string, unknown> | undefined,
  sibling: unknown,
  args: ConditionArgs,
): boolean =>
  !(data?.bizamiz as { connected?: unknown } | undefined)?.connected &&
  ownerOnUpdate(data, sibling, args)

const ownerAndTracked = (
  data: Record<string, unknown> | undefined,
  sibling: unknown,
  args: ConditionArgs,
): boolean => Boolean((sibling as { trackInventory?: unknown } | undefined)?.trackInventory) && ownerOnUpdate(data, sibling, args)

const nonOwnerOnUpdate = (
  data: Record<string, unknown> | undefined,
  _sibling: unknown,
  { operation, user }: ConditionArgs,
): boolean => operation !== 'create' && !userOwnsSite(user, data?.site)

const ownerStandaloneAndTracked = (
  data: Record<string, unknown> | undefined,
  sibling: unknown,
  args: ConditionArgs,
): boolean =>
  !(data?.bizamiz as { connected?: unknown } | undefined)?.connected &&
  ownerAndTracked(data, sibling, args)

/** The explanation is shown whenever the editable commerce fields are not. */
const commerceHiddenNote = (
  data: Record<string, unknown> | undefined,
  sibling: unknown,
  args: ConditionArgs,
): boolean =>
  Boolean((data?.bizamiz as { connected?: unknown } | undefined)?.connected) ||
  nonOwnerOnUpdate(data, sibling, args)

/** Derived at read time (see `deriveProductCommerce`), never stored. */
const derivedPriceFields = (): Field[] => [
  {
    name: 'effectivePrice',
    type: 'number',
    virtual: true,
    label: 'قیمت مؤثر (محاسبه‌شده)',
    admin: { readOnly: true, description: 'قیمت فروش فعال اگر در بازه باشد؛ وگرنه قیمت عادی. هنگام خواندن محاسبه می‌شود.' },
  },
  {
    name: 'saleActive',
    type: 'checkbox',
    virtual: true,
    label: 'فروش ویژه فعال است',
    admin: { readOnly: true },
  },
  {
    name: 'discountAmount',
    type: 'number',
    virtual: true,
    label: 'مبلغ تخفیف (محاسبه‌شده)',
    admin: { readOnly: true },
  },
  {
    name: 'discountPercent',
    type: 'number',
    virtual: true,
    label: 'درصد تخفیف (محاسبه‌شده)',
    admin: { readOnly: true },
  },
]

/** Stock figures are derived too: a reservation expiring at midnight must not need an edit. */
const derivedStockFields = (): Field[] => [
  {
    name: 'available',
    type: 'number',
    virtual: true,
    label: 'قابل فروش (محاسبه‌شده)',
    admin: { readOnly: true, description: 'موجودی منهای رزروشده.' },
  },
  {
    name: 'stockStatus',
    type: 'select',
    virtual: true,
    label: 'وضعیت موجودی (محاسبه‌شده)',
    admin: { readOnly: true },
    options: [
      { label: 'موجود', value: 'in_stock' },
      { label: 'کمبود', value: 'low_stock' },
      { label: 'ناموجود', value: 'out_of_stock' },
      { label: 'پیش‌خرید', value: 'backorder' },
      { label: 'موجودی شمرده نمی‌شود', value: 'not_tracked' },
      { label: 'نامشخص', value: 'unknown' },
    ],
  },
]

const stockAdjustmentFields = (): Field[] => [
  {
    name: 'adjustments',
    type: 'array',
    label: 'تاریخچهٔ تغییر موجودی',
    labels: { plural: 'تغییرها', singular: 'تغییر' },
    access: { create: serviceWrittenField(), update: serviceWrittenField() },
    admin: {
      condition: ownerAndStandalone,
      initCollapsed: true,
      readOnly: true,
      description: 'هر تغییر موجودی با دلیل، مقدار قبلی و بعدی و کاربر ثبت می‌شود. فقط با ذخیرهٔ خودِ محصول نوشته می‌شود.',
    },
    fields: [
      { name: 'at', type: 'date', label: 'زمان' },
      { name: 'before', type: 'number', label: 'قبل' },
      { name: 'after', type: 'number', label: 'بعد' },
      { name: 'delta', type: 'number', label: 'تغییر' },
      { name: 'reason', type: 'text', label: 'دلیل' },
      { name: 'note', type: 'textarea', label: 'یادداشت' },
      { name: 'actor', type: 'text', label: 'کاربر' },
      {
        name: 'type',
        type: 'select',
        label: 'نوع',
        options: [
          { label: 'دستی', value: 'manual' },
          { label: 'سفارش', value: 'order' },
          { label: 'همگام‌سازی', value: 'sync' },
          { label: 'سامانه', value: 'system' },
        ],
      },
    ],
  },
]

/**
 * The catalogue of a `store` site: one product, one price, buyable straight from
 * the page that lists it.
 *
 * Deliberately *not* `@payloadcms/plugin-ecommerce` — see `docs/history/WAVE-7.md`.
 *
 * Prices are integers in the site's minor currency unit — see `src/lib/money.ts`.
 * There is no `currency` field here on purpose: one site, one currency.
 *
 * The form is organised as `collapsible` sections (not `group`s) so every stored
 * field keeps the path it already had: `price`, `variations.0.price`,
 * `attributeValues` are what checkout, the storefront and the Woo importer read.
 */
export const Products: CollectionConfig<'products'> = {
  slug: 'products',
  // PostgreSQL treats NULLs as distinct, so native products remain unrestricted.
  indexes: [{ fields: ['site', 'menuSourceSystem', 'menuSourceId'], unique: true }],
  access: {
    create: apiKeyCreateAware(writeUnlessPublishing('products')),
    delete: apiKeyAware(authenticated),
    read: apiKeyAware(scopedPublishedRead(authenticatedOrPublished)),
    update: apiKeyUpdateAware(writeUnlessPublishing('products')),
  },
  admin: {
    defaultColumns: ['title', 'slug', 'price', 'inventory', 'updatedAt'],
    description: 'قیمت‌ها بر حسب واحد پولِ خودِ این سایت نوشته می‌شود.',
    group: 'فروشگاه',
    hidden: hiddenFromOperators,
    useAsTitle: 'title',
    livePreview: {
      url: ({ data, req }) => generatePreviewPath({ base: PRODUCTS_BASE, data, req }),
    },
    preview: (data, { req }) => generatePreviewPath({ base: PRODUCTS_BASE, data, req }),
  },
  labels: {
    singular: 'محصول',
    plural: 'محصول‌ها',
  },
  defaultPopulate: {
    title: true,
    slug: true,
  },
  fields: [
    section('اطلاعات عمومی', [
      {
        name: 'title',
        type: 'text',
        label: 'عنوان',
        required: true,
        localized: true,
      },
      slugField({ slugify: slugifyField, localized: true, disableUnique: true }),
      {
        name: 'summary',
        type: 'textarea',
        label: 'توضیح کوتاه',
        localized: true,
        admin: { description: 'زیر عنوان در کارت محصول نمایش داده می‌شود.' },
      },
      { name: 'body', type: 'richText', label: 'توضیح کامل', localized: true },
      {
        type: 'row',
        fields: [
          {
            name: 'sku',
            type: 'text',
            label: 'کد کالا',
            index: true,
            admin: { description: 'برای خودتان؛ روی سایت نمایش داده نمی‌شود.', width: '50' },
          },
          {
            name: 'barcode',
            type: 'text',
            label: 'بارکد',
            index: true,
            admin: { description: 'EAN/UPC یا بارکد داخلی فروشگاه.', width: '50' },
          },
        ],
      },
      {
        name: 'terms',
        type: 'relationship',
        label: 'واژه‌های طبقه‌بندی',
        admin: { description: 'دسته/برچسب محصول و دیگر طبقه‌بندی‌ها.' },
        hasMany: true,
        relationTo: 'taxonomy-terms',
      },
      {
        type: 'row',
        fields: [
          {
            name: 'upsells',
            type: 'relationship',
            label: 'فروش مکمل (upsell)',
            admin: { width: '50' },
            hasMany: true,
            relationTo: 'products',
          },
          {
            name: 'crossSells',
            type: 'relationship',
            label: 'فروش جانبی (cross-sell)',
            admin: { width: '50' },
            hasMany: true,
            relationTo: 'products',
          },
        ],
      },
    ], false),

    section('گونه محصول', [
      {
        name: 'productType',
        type: 'select',
        label: 'گونه محصول',
        access: { update: commerceFieldUpdate },
        admin: {
          condition: ownerAndStandalone,
          description:
            'ساده مستقیم خریده می‌شود؛ متغیر از روی تنوع‌ها؛ گروهی چند محصول را کنار هم می‌گذارد؛ خارجی به نشانی بیرونی می‌رود و در سبد بیزامیز فروخته نمی‌شود.',
        },
        defaultValue: 'simple',
        options: [
          { label: 'ساده', value: 'simple' },
          { label: 'متغیر (با تنوع)', value: 'variable' },
          { label: 'گروهی', value: 'grouped' },
          { label: 'خارجی/وابسته', value: 'external' },
        ],
      },
      {
        type: 'row',
        fields: [
          {
            name: 'virtual',
            type: 'checkbox',
            label: 'مجازی (بدون ارسال)',
            access: { update: commerceFieldUpdate },
            admin: { condition: ownerAndStandalone, width: '50' },
            defaultValue: false,
          },
          {
            name: 'downloadable',
            type: 'checkbox',
            label: 'دانلودی',
            access: { update: commerceFieldUpdate },
            admin: { condition: ownerAndStandalone, width: '50' },
            defaultValue: false,
          },
        ],
      },
      {
        name: 'externalUrl',
        type: 'text',
        label: 'نشانی محصول خارجی',
        admin: { condition: (_data, siblingData) => siblingData?.productType === 'external' },
      },
      {
        name: 'buttonText',
        type: 'text',
        label: 'متن دکمه خارجی',
        admin: { condition: (_data, siblingData) => siblingData?.productType === 'external' },
        localized: true,
      },
      {
        name: 'groupedProducts',
        type: 'relationship',
        label: 'محصول‌های گروه',
        admin: { condition: (_data, siblingData) => siblingData?.productType === 'grouped' },
        hasMany: true,
        relationTo: 'products',
      },
    ]),

    section('ویژگی‌ها', [
      {
        name: 'attributes',
        type: 'array',
        label: 'ویژگی‌ها',
        labels: { plural: 'ویژگی‌ها', singular: 'ویژگی' },
        admin: {
          description: 'ویژگی‌هایی که در تنوع استفاده می‌شوند، محورهای ساخت تنوع هستند.',
        },
        fields: [
          { name: 'key', type: 'text', label: 'کلید پایدار', required: true, admin: { description: 'مثل color یا size؛ با تغییر ترتیب ویژگی‌ها عوض نمی‌شود.' } },
          { name: 'name', type: 'text', label: 'نام', localized: true, required: true },
          { name: 'visible', type: 'checkbox', label: 'نمایش در صفحه محصول', defaultValue: true },
          { name: 'usedForVariation', type: 'checkbox', label: 'استفاده در تنوع', defaultValue: false },
          {
            name: 'options',
            type: 'array',
            label: 'گزینه‌ها',
            labels: { plural: 'گزینه‌ها', singular: 'گزینه' },
            fields: [{ name: 'value', type: 'text', label: 'مقدار', localized: true, required: true }],
          },
        ],
      },
    ]),

    section('تنوع‌ها', [
      {
        name: 'variationWorkspace',
        type: 'ui',
        admin: {
          components: { Field: '@/admin/fields/VariationWorkspace' },
        },
      },
      {
        name: 'defaultVariationKey',
        type: 'text',
        label: 'تنوع پیش‌فرض',
        access: { update: commerceFieldUpdate },
        admin: {
          condition: ownerAndStandalone,
          readOnly: true,
          description: 'از جدول تنوع‌ها انتخاب می‌شود؛ اولین تنوعی که خریدار بدون انتخاب می‌بیند.',
        },
      },
      {
        name: 'variations',
        type: 'array',
        label: 'تنوع‌ها',
        access: { update: commerceFieldUpdate },
        admin: {
          condition: (data, siblingData, args) =>
            siblingData?.productType === 'variable' && ownerAndStandalone(data, siblingData, args),
          description: 'خرید با «کلید» هر تنوع انجام می‌شود و سطر سفارش همان کلید و قیمت زمان خرید را نگه می‌دارد.',
        },
        labels: { plural: 'تنوع‌ها', singular: 'تنوع' },
        fields: [
          section('شناسه و ویژگی‌ها', [
            {
              name: 'key',
              type: 'text',
              label: 'کلید پایدار',
              index: true,
              admin: {
                readOnly: true,
                description: 'از ترکیب ویژگی‌ها ساخته می‌شود و با تغییر ترتیب ویژگی‌ها عوض نمی‌شود.',
              },
            },
            { name: 'label', type: 'text', label: 'برچسب', localized: true },
            {
              type: 'row',
              fields: [
                { name: 'sku', type: 'text', label: 'کد کالا', index: true, admin: { width: '50' } },
                { name: 'barcode', type: 'text', label: 'بارکد', index: true, admin: { width: '50' } },
              ],
            },
            { name: 'active', type: 'checkbox', label: 'فعال', defaultValue: true },
            { name: 'image', type: 'upload', label: 'تصویر تنوع', relationTo: 'media' },
            {
              name: 'attributeValues',
              type: 'json',
              label: 'مقادیر ویژگی‌ها',
              admin: { hidden: true, description: 'نگاشت کلید ویژگی به گزینه انتخاب‌شده.' },
            },
            {
              name: 'attributeEditor',
              type: 'ui',
              admin: {
                components: { Field: '@/admin/fields/VariationAttributesField' },
              },
            },
            {
              type: 'row',
              fields: [
                {
                  name: 'weightGrams',
                  type: 'number',
                  label: 'وزن تنوع برای نرخ پست (گرم)',
                  min: 1,
                  max: 30000,
                  admin: { width: '50', description: 'اگر خالی بماند وزن خود محصول یا وزن پیش‌فرض فروشگاه استفاده می‌شود.' },
                },
                { name: 'weight', type: 'text', label: 'وزن (متن قدیمی)', admin: { width: '50' } },
              ],
            },
            { name: 'sourceId', type: 'text', label: 'شناسه تنوع در مبدأ', index: true, admin: { readOnly: true } },
            { name: 'sourceStatus', type: 'text', label: 'وضعیت در مبدأ', admin: { readOnly: true } },
          ], true),

          section('قیمت', [
            {
              type: 'row',
              fields: [
                {
                  name: 'price',
                  type: 'number',
                  label: 'قیمت عادی',
                  min: 0,
                  required: true,
                  access: { update: commerceFieldUpdate },
                  validate: validatePriceMinor,
                  admin: { width: '50' },
                },
                {
                  name: 'compareAtPrice',
                  type: 'number',
                  label: 'قیمت پیشین (نمایشی)',
                  min: 0,
                  access: { update: commerceFieldUpdate },
                  validate: validatePriceMinor,
                  admin: {
                    width: '50',
                    description: 'فقط برای نمایش خط‌خورده است و به‌عنوان فروش ویژه تفسیر نمی‌شود.',
                  },
                },
              ],
            },
            {
              name: 'salePrice',
              type: 'number',
              label: 'قیمت فروش ویژه',
              min: 0,
              access: { update: commerceFieldUpdate },
              admin: { condition: (data) => !data?.bizamiz?.connected },
              validate: (
                value: unknown,
                options: { siblingData?: Record<string, unknown> },
              ) => {
                const sibling = options.siblingData
                return validateSaleWindow({
                  price: sibling?.price as number | undefined,
                  saleEnd: sibling?.saleEnd as string | undefined,
                  salePrice: value as number | undefined,
                  saleStart: sibling?.saleStart as string | undefined,
                })
              },
            },
            {
              type: 'row',
              fields: [
                {
                  name: 'saleStart',
                  type: 'date',
                  label: 'شروع فروش ویژه',
                  access: { update: commerceFieldUpdate },
                  admin: { width: '50', condition: (data) => !data?.bizamiz?.connected },
                },
                {
                  name: 'saleEnd',
                  type: 'date',
                  label: 'پایان فروش ویژه',
                  access: { update: commerceFieldUpdate },
                  admin: { width: '50', condition: (data) => !data?.bizamiz?.connected },
                },
              ],
            },
            ...derivedPriceFields(),
          ], true),

          section('موجودی', [
            {
              name: 'trackInventory',
              type: 'checkbox',
              label: 'موجودی را بشمار',
              access: { update: commerceFieldUpdate },
              defaultValue: false,
              admin: { description: 'خاموش یعنی «همیشه موجود».' },
            },
            {
              name: 'inventory',
              type: 'number',
              label: 'موجودی',
              min: 0,
              access: { update: commerceFieldUpdate },
              admin: {
                condition: (_data, siblingData) => Boolean(siblingData?.trackInventory),
                description: 'موجودی فیزیکی. تغییر آن با دلیل، در تاریخچه ثبت می‌شود.',
              },
              required: true,
              validate: validateInventory,
            },
            {
              name: 'reserved',
              type: 'number',
              label: 'رزروشده',
              min: 0,
              defaultValue: 0,
              access: { create: projectionFieldUpdate, update: projectionFieldUpdate },
              admin: {
                readOnly: true,
                condition: (_data, siblingData) => Boolean(siblingData?.trackInventory),
                description: 'واحدهایی که سفارش‌های در انتظار نگه داشته‌اند؛ سامانه می‌نویسد.',
              },
            },
            {
              type: 'row',
              fields: [
                {
                  name: 'lowStockThreshold',
                  type: 'number',
                  label: 'آستانهٔ کمبود',
                  min: 0,
                  access: { update: commerceFieldUpdate },
                  admin: {
                    width: '50',
                    condition: (_data, siblingData) => Boolean(siblingData?.trackInventory),
                  },
                },
                {
                  name: 'backorders',
                  type: 'select',
                  label: 'پیش‌خرید',
                  defaultValue: 'no',
                  access: { update: commerceFieldUpdate },
                  admin: {
                    width: '50',
                    condition: (_data, siblingData) => Boolean(siblingData?.trackInventory),
                  },
                  options: [
                    { label: 'مجاز نیست', value: 'no' },
                    { label: 'با اطلاع', value: 'notify' },
                    { label: 'مجاز است', value: 'yes' },
                  ],
                },
              ],
            },
            ...derivedStockFields(),
            ...stockAdjustmentFields(),
          ], true),

          section('اتصال بیزامیز', [
            {
              name: 'bizamizVariationId',
              type: 'text',
              label: 'شناسهٔ تنوع در بیزامیز',
              index: true,
              access: { create: projectionFieldUpdate, update: projectionFieldUpdate },
              admin: { readOnly: true },
            },
            {
              name: 'sourceRevision',
              type: 'text',
              label: 'نسخهٔ مبدأ',
              access: { create: projectionFieldUpdate, update: projectionFieldUpdate },
              admin: { readOnly: true },
            },
            {
              name: 'syncStatus',
              type: 'select',
              label: 'وضعیت همگام‌سازی',
              access: { create: projectionFieldUpdate, update: projectionFieldUpdate },
              admin: { readOnly: true },
              options: [
                { label: 'همگام', value: 'synced' },
                { label: 'در انتظار', value: 'pending' },
                { label: 'در حال همگام‌سازی', value: 'syncing' },
                { label: 'ناموفق', value: 'failed' },
                { label: 'تعارض', value: 'conflict' },
                { label: 'قطع', value: 'disconnected' },
              ],
            },
            {
              name: 'priceProjection',
              type: 'json',
              label: 'تصویر قیمت بیزامیز',
              access: { create: projectionFieldUpdate, update: projectionFieldUpdate },
              admin: { hidden: true },
            },
            {
              name: 'inventoryProjection',
              type: 'json',
              label: 'تصویر موجودی بیزامیز',
              access: { create: projectionFieldUpdate, update: projectionFieldUpdate },
              admin: { hidden: true },
            },
          ], true),
        ],
      },
    ]),

    section('قیمت‌گذاری', [
      {
        name: 'pricingAccessNote',
        type: 'ui',
        admin: {
          condition: commerceHiddenNote,
          components: { Field: '@/admin/fields/CommerceAccessNote' },
        },
      },
      {
        name: 'price',
        type: 'number',
        label: 'قیمت عادی',
        required: true,
        min: 0,
        access: { update: commerceFieldUpdate },
        admin: {
          condition: ownerAndStandalone,
          description: 'عدد صحیح، بر حسب واحد پول این سایت (پیش‌فرض: تومان).',
        },
        validate: validatePriceMinor,
      },
      {
        name: 'compareAtPrice',
        type: 'number',
        label: 'قیمت پیشین (نمایشی)',
        min: 0,
        access: { update: commerceFieldUpdate },
        admin: {
          condition: ownerAndStandalone,
          description: 'اختیاری؛ با خط‌خوردگی کنار قیمت نمایش داده می‌شود و فروش ویژه محسوب نمی‌شود.',
        },
        validate: validatePriceMinor,
      },
      {
        name: 'salePrice',
        type: 'number',
        label: 'قیمت فروش ویژه',
        min: 0,
        access: { update: commerceFieldUpdate },
        admin: {
          condition: ownerAndStandalone,
          description: 'اگر کمتر از قیمت عادی باشد و در بازهٔ زمانی زیر قرار بگیرد، قیمت مؤثر همین است.',
        },
        validate: (
          value: unknown,
          options: { data?: Record<string, unknown> },
        ) => {
          const data = options.data
          return validateSaleWindow({
            price: data?.price as number | undefined,
            saleEnd: data?.saleEnd as string | undefined,
            salePrice: value as number | undefined,
            saleStart: data?.saleStart as string | undefined,
          })
        },
      },
      {
        type: 'row',
        fields: [
          {
            name: 'saleStart',
            type: 'date',
            label: 'شروع فروش ویژه',
            access: { update: commerceFieldUpdate },
            admin: { width: '50', condition: ownerAndStandalone },
          },
          {
            name: 'saleEnd',
            type: 'date',
            label: 'پایان فروش ویژه',
            access: { update: commerceFieldUpdate },
            admin: { width: '50', condition: ownerAndStandalone },
          },
        ],
      },
      ...derivedPriceFields(),
      {
        type: 'ui',
        name: 'legacyPriceNote',
        admin: {
          components: { Field: '@/admin/fields/LegacyPriceNote' },
        },
      },
    ]),

    section('موجودی', [
      {
        name: 'stockAccessNote',
        type: 'ui',
        admin: {
          condition: commerceHiddenNote,
          components: { Field: '@/admin/fields/CommerceAccessNote' },
        },
      },
      {
        name: 'trackInventory',
        type: 'checkbox',
        label: 'موجودی را بشمار',
        access: { update: commerceFieldUpdate },
        admin: { condition: ownerAndStandalone, description: 'خاموش یعنی «همیشه موجود».' },
        defaultValue: false,
      },
      {
        name: 'inventory',
        type: 'number',
        label: 'موجودی',
        min: 0,
        access: { update: commerceFieldUpdate },
        admin: {
          condition: ownerStandaloneAndTracked,
          description: 'موجودی فیزیکی. برای کالاهای عادی با پرداخت کم می‌شود؛ موجودی منوی مبدأ فقط همگام می‌شود.',
        },
        required: true,
        validate: validateInventory,
      },
      {
        name: 'reserved',
        type: 'number',
        label: 'رزروشده',
        min: 0,
        defaultValue: 0,
        access: { create: serviceWrittenField(), update: serviceWrittenField() },
        admin: {
          readOnly: true,
          condition: ownerStandaloneAndTracked,
          description: 'واحدهایی که سفارش‌های در انتظار نگه داشته‌اند؛ سامانه می‌نویسد.',
        },
      },
      {
        type: 'row',
        fields: [
          {
            name: 'lowStockThreshold',
            type: 'number',
            label: 'آستانهٔ کمبود',
            min: 0,
            access: { update: commerceFieldUpdate },
            admin: { width: '50', condition: ownerStandaloneAndTracked },
          },
          {
            name: 'backorders',
            type: 'select',
            label: 'پیش‌خرید',
            defaultValue: 'no',
            access: { update: commerceFieldUpdate },
            admin: { width: '50', condition: ownerStandaloneAndTracked },
            options: [
              { label: 'مجاز نیست', value: 'no' },
              { label: 'با اطلاع', value: 'notify' },
              { label: 'مجاز است', value: 'yes' },
            ],
          },
        ],
      },
      ...derivedStockFields(),
      {
        name: 'adjustmentReason',
        type: 'text',
        label: 'دلیل تغییر موجودی',
        access: { update: commerceFieldUpdate },
        admin: {
          condition: ownerStandaloneAndTracked,
          description: 'اگر موجودی را تغییر می‌دهید، دلیلش را بنویسید؛ در تاریخچه ثبت می‌شود و خودش پاک می‌شود.',
        },
      },
      {
        name: 'adjustmentNote',
        type: 'textarea',
        label: 'یادداشت تغییر موجودی',
        access: { update: commerceFieldUpdate },
        admin: { condition: ownerStandaloneAndTracked },
      },
      ...stockAdjustmentFields(),
    ]),

    section('ارسال', [
      {
        type: 'row',
        fields: [
          { name: 'length', type: 'text', label: 'طول', admin: { width: '25' } },
          { name: 'width', type: 'text', label: 'عرض', admin: { width: '25' } },
          { name: 'height', type: 'text', label: 'ارتفاع', admin: { width: '25' } },
          { name: 'weight', type: 'text', label: 'وزن (متن قدیمی)', admin: { width: '25' } },
        ],
      },
      {
        name: 'weightGrams',
        type: 'number',
        label: 'وزن محصول برای نرخ پست (گرم)',
        min: 1,
        max: 30000,
        admin: {
          description:
            'برای محاسبهٔ نرخ زندهٔ پست‌ریت. اگر خالی بماند، از فیلد «وزن» قدیمی یا وزن پیش‌فرض فروشگاه استفاده می‌شود.',
        },
      },
    ]),

    section('تصاویر', [
      {
        name: 'image',
        type: 'upload',
        label: 'تصویر',
        relationTo: 'media',
      },
      {
        name: 'gallery',
        type: 'upload',
        label: 'نگارخانه',
        hasMany: true,
        relationTo: 'media',
      },
    ]),

    section('سئو', [
      { name: 'metaTitle', type: 'text', label: 'عنوان سئو', localized: true },
      { name: 'metaDescription', type: 'textarea', label: 'توضیح سئو', localized: true },
      { name: 'canonicalUrl', type: 'text', label: 'نشانی کانونی' },
      { name: 'noindex', type: 'checkbox', label: 'در موتور جست‌وجو نمایه نشود', defaultValue: false },
    ]),

    section('اتصال بیزامیز', [
      {
        name: 'bizamizPanel',
        type: 'ui',
        admin: {
          components: { Field: '@/admin/fields/BizamizConnectionPanel' },
        },
      },
      {
        name: 'bizamiz',
        type: 'group',
        label: 'دادهٔ اتصال',
        admin: {
          hidden: true,
          description:
            'این گروه را سامانهٔ بیزامیز با کلید همین سایت می‌نویسد. قیمت و موجودی محصول متصل، تصویرِ سامانهٔ مبدأ است.',
        },
        fields: [
          {
            name: 'connected',
            type: 'checkbox',
            defaultValue: false,
            access: { create: projectionFieldUpdate, update: projectionFieldUpdate },
          },
          {
            name: 'productId',
            type: 'text',
            label: 'شناسهٔ محصول در بیزامیز',
            index: true,
            access: { create: projectionFieldUpdate, update: projectionFieldUpdate },
          },
          {
            name: 'growthEnabled',
            type: 'checkbox',
            label: 'امکان رشد فعال است',
            defaultValue: false,
            access: { create: projectionFieldUpdate, update: projectionFieldUpdate },
          },
          {
            name: 'inventoryEnabled',
            type: 'checkbox',
            label: 'امکان انبار فعال است',
            defaultValue: false,
            access: { create: projectionFieldUpdate, update: projectionFieldUpdate },
          },
          {
            name: 'priceSource',
            type: 'select',
            label: 'منبع قیمت',
            access: { create: projectionFieldUpdate, update: projectionFieldUpdate },
            options: [
              { label: 'حسابداری (قیمت پایه)', value: 'accounting' },
              { label: 'رشد (فروش ویژه)', value: 'growth' },
              { label: 'همین سایت', value: 'cms' },
            ],
          },
          {
            name: 'inventorySource',
            type: 'select',
            label: 'منبع موجودی',
            access: { create: projectionFieldUpdate, update: projectionFieldUpdate },
            options: [
              { label: 'انبار بیزامیز', value: 'bizamiz' },
              { label: 'همین سایت', value: 'cms' },
            ],
          },
          {
            name: 'syncStatus',
            type: 'select',
            label: 'وضعیت همگام‌سازی',
            access: { create: projectionFieldUpdate, update: projectionFieldUpdate },
            options: [
              { label: 'همگام', value: 'synced' },
              { label: 'در انتظار', value: 'pending' },
              { label: 'در حال همگام‌سازی', value: 'syncing' },
              { label: 'ناموفق', value: 'failed' },
              { label: 'تعارض', value: 'conflict' },
              { label: 'قطع', value: 'disconnected' },
            ],
          },
          {
            name: 'lastSyncedAt',
            type: 'date',
            label: 'آخرین همگام‌سازی موفق',
            access: { create: projectionFieldUpdate, update: projectionFieldUpdate },
          },
          {
            name: 'syncError',
            type: 'textarea',
            label: 'خطای همگام‌سازی',
            access: { create: projectionFieldUpdate, update: projectionFieldUpdate },
          },
          {
            name: 'priceProjection',
            type: 'json',
            access: { create: projectionFieldUpdate, update: projectionFieldUpdate },
            admin: { hidden: true },
          },
          {
            name: 'inventoryProjection',
            type: 'json',
            access: { create: projectionFieldUpdate, update: projectionFieldUpdate },
            admin: { hidden: true },
          },
          {
            name: 'activePromotions',
            type: 'json',
            access: { create: projectionFieldUpdate, update: projectionFieldUpdate },
            admin: { hidden: true },
          },
          {
            name: 'request',
            type: 'group',
            label: 'درخواست قیمت فروش',
            fields: [
              {
                name: 'salePrice',
                type: 'number',
                label: 'قیمت فروش پیشنهادی',
                min: 0,
                access: { create: commerceRequestFieldUpdate, update: commerceRequestFieldUpdate },
                validate: validatePriceMinor,
              },
              {
                name: 'note',
                type: 'textarea',
                label: 'یادداشت درخواست',
                access: { create: commerceRequestFieldUpdate, update: commerceRequestFieldUpdate },
              },
              {
                name: 'requestedAt',
                type: 'date',
                label: 'زمان درخواست',
                access: { create: serviceWrittenField(), update: serviceWrittenField() },
              },
              {
                name: 'requestedBy',
                type: 'text',
                label: 'درخواست‌دهنده',
                access: { create: serviceWrittenField(), update: serviceWrittenField() },
              },
            ],
          },
        ],
      },
    ]),

    section('پیشرفته', [
      ...menuSourceFields(),
      {
        name: 'externalInventory',
        type: 'checkbox',
        label: 'موجودی در سامانهٔ مبدأ مدیریت می‌شود',
        defaultValue: false,
        admin: {
          description: 'موجودی کالا فقط تصویری از سامانهٔ مبدأ است؛ پرداخت در بیزامیز آن را کم نمی‌کند.',
          readOnly: true,
        },
      },
      {
        name: 'menuAvailability',
        type: 'select',
        label: 'وضعیت عرضه در منو',
        defaultValue: 'available',
        options: [
          { label: 'قابل سفارش', value: 'available' },
          { label: 'تمام شده', value: 'sold_out' },
          { label: 'غیرفعال', value: 'unavailable' },
        ],
      },
      {
        name: 'menuOrder',
        type: 'number',
        label: 'ترتیب در منو',
        defaultValue: 0,
        admin: { step: 1 },
      },
      {
        name: 'modifierGroups',
        type: 'array',
        label: 'گروه‌های افزودنی منو',
        maxRows: 50,
        labels: { plural: 'گروه‌های افزودنی', singular: 'گروه افزودنی' },
        admin: { description: 'افزودنی‌ها از تنوع‌های محصول جدا هستند؛ شناسه‌ها از سامانهٔ مبدأ می‌آیند.' },
        fields: [
          { name: 'sourceId', type: 'text', label: 'شناسهٔ پایدار گروه', required: true, maxLength: 128 },
          { name: 'label', type: 'text', label: 'عنوان گروه', localized: true, required: true },
          { name: 'minSelections', type: 'number', label: 'کمترین انتخاب', defaultValue: 0, min: 0, max: 100, required: true },
          {
            name: 'maxSelections',
            type: 'number',
            label: 'بیشترین انتخاب',
            defaultValue: 1,
            min: 1,
            max: MAX_MENU_SELECTIONS,
            required: true,
          },
          { name: 'active', type: 'checkbox', label: 'فعال', defaultValue: true },
          { name: 'menuOrder', type: 'number', label: 'ترتیب نمایش', defaultValue: 0 },
          {
            name: 'options',
            type: 'array',
            label: 'گزینه‌های افزودنی',
            maxRows: MAX_MENU_OPTIONS,
            labels: { plural: 'گزینه‌ها', singular: 'گزینه' },
            fields: [
              { name: 'sourceId', type: 'text', label: 'شناسهٔ پایدار گزینه', required: true, maxLength: 128 },
              { name: 'label', type: 'text', label: 'عنوان گزینه', localized: true, required: true },
              {
                name: 'priceDelta',
                type: 'number',
                label: 'تغییر قیمت (واحد خرد)',
                defaultValue: 0,
                required: true,
                validate: (value: unknown) =>
                  typeof value === 'number' && Number.isSafeInteger(value)
                    ? true
                    : 'تغییر قیمت باید عدد صحیح در واحد خرد باشد.',
              },
              { name: 'active', type: 'checkbox', label: 'فعال', defaultValue: true },
              { name: 'menuOrder', type: 'number', label: 'ترتیب نمایش', defaultValue: 0 },
            ],
          },
        ],
      },
      migrationSourceField({ optional: true }),
      migrationDetailsField(),
    ]),
  ],
  versions: {
    drafts: {
      /** Same interval as pages — see the note in `src/collections/Pages/index.ts`. */
      autosave: { interval: 375 },
      // Do not persist a blank draft merely by opening /create; the first save is explicit.
      validate: true,
    },
    maxPerDoc: 25,
  },
  hooks: {
    afterChange: [revalidateSiteDoc(PRODUCTS_BASE)],
    afterDelete: [revalidateSiteDocDelete(PRODUCTS_BASE)],
    afterRead: [deriveProductCommerce],
    // Access only checked that a site key exists — never trust the payload's own
    // `site` value on a key-authorized write.
    beforeChange: [forceApiKeySite, recordStockAdjustments, stampBizamizSaleRequest],
    beforeValidate: [forceApiKeySiteBeforeValidate, enforceQuota('products'), generateSlugBeforeValidation, uniqueSlugPerSite, validateMenuSource, validateProductCommerce],
  },
}
