import type { CollectionConfig } from 'payload'

import { platformAdmin } from '@/access/platformAdmin'
import { hiddenFromCustomers, PLATFORM_GROUPS } from '@/admin/visibility'

/**
 * Set by the boot seed on the one write that realigns a drifted row with its tracked
 * file. Every other update stays behind the immutable-revision guard below.
 */
export const SHOWCASE_DATASET_REPAIR_CONTEXT_KEY = 'bizamizShowcaseDatasetRepair'

/**
 * A versioned, platform-owned demo dataset.
 *
 * One row per (key, version). Themes never own a copy: every theme that declares
 * `showcase.dataset: "<key>"` reads the single `active` revision through the
 * showcase runtime, so two café themes cannot drift into different menus.
 *
 * The content lives in `data` (Payload-shaped documents, localized arrays and a
 * media manifest). It is deliberately *not* seeded into tenant collections: the
 * showcase has no `sites` row, no API key, no receipt secret and no billing.
 */
export const ShowcaseDatasets: CollectionConfig<'showcase-datasets'> = {
  slug: 'showcase-datasets',
  access: {
    create: platformAdmin,
    delete: platformAdmin,
    read: platformAdmin,
    update: platformAdmin,
  },
  admin: {
    defaultColumns: ['key', 'version', 'siteType', 'status', 'checksum', 'activatedAt'],
    description:
      'داده‌های نمونهٔ نسخه‌دار و متعلق به سکو. هر پوسته با showcase.dataset یکی از این‌ها را می‌خواند؛ محتوا در سایت مشتری کپی نمی‌شود.',
    group: PLATFORM_GROUPS.product,
    hidden: hiddenFromCustomers,
    useAsTitle: 'immutableKey',
  },
  labels: { plural: 'داده‌های نمایشی', singular: 'دادهٔ نمایشی' },
  fields: [
    {
      name: 'immutableKey',
      type: 'text',
      unique: true,
      index: true,
      required: true,
      admin: { readOnly: true, description: '<key>@v<version>' },
    },
    {
      type: 'row',
      fields: [
        { name: 'key', type: 'text', required: true, index: true, admin: { width: '50' } },
        { name: 'version', type: 'number', required: true, min: 1, admin: { width: '50' } },
      ],
    },
    {
      type: 'row',
      fields: [
        {
          name: 'siteType',
          type: 'select',
          required: true,
          index: true,
          options: [
            { label: 'کسب‌وکار', value: 'business' },
            { label: 'نمونه‌کار', value: 'portfolio' },
            { label: 'فروشگاه', value: 'store' },
          ],
          admin: { width: '50' },
        },
        {
          name: 'currency',
          type: 'select',
          required: true,
          defaultValue: 'IRT',
          options: [
            { label: 'تومان', value: 'IRT' },
            { label: 'ریال', value: 'IRR' },
            { label: 'دلار', value: 'USD' },
            { label: 'یورو', value: 'EUR' },
          ],
          admin: { width: '50' },
        },
      ],
    },
    {
      type: 'row',
      fields: [
        {
          name: 'locales',
          type: 'json',
          required: true,
          defaultValue: ['fa'],
          admin: {
            width: '50',
            description: 'آرایه‌ای از زبان‌ها، مثل ["fa", "en"].',
          },
        },
        {
          name: 'defaultLocale',
          type: 'select',
          required: true,
          defaultValue: 'fa',
          options: [
            { label: 'فارسی', value: 'fa' },
            { label: 'English', value: 'en' },
          ],
          admin: { width: '50' },
        },
      ],
    },
    {
      name: 'status',
      type: 'select',
      required: true,
      defaultValue: 'draft',
      index: true,
      options: [
        { label: 'پیش‌نویس', value: 'draft' },
        { label: 'فعال', value: 'active' },
        { label: 'بازنشسته', value: 'retired' },
      ],
    },
    {
      name: 'checksum',
      type: 'text',
      index: true,
      admin: { readOnly: true, description: 'SHA-256 محتوای نرمال‌شده؛ مبنای seed تکرارپذیر.' },
    },
    {
      name: 'data',
      type: 'json',
      required: true,
      admin: { description: 'سندهای Payload-shaped، آرایه‌های هر زبان، پیوندها و فهرست رسانه.' },
    },
    {
      name: 'mediaManifest',
      type: 'json',
      admin: { description: 'نام فایل، نوع MIME، ابعاد و متن جانشین.' },
    },
    {
      name: 'verifyPaths',
      type: 'json',
      admin: { description: 'مسیرهایی که پیش از cutover باید ۲۰۰ بدهند.' },
    },
    {
      name: 'activatedAt',
      type: 'date',
      admin: { readOnly: true },
    },
    {
      name: 'notes',
      type: 'textarea',
    },
  ],
  hooks: {
    beforeValidate: [
      ({ data }) => {
        if (!data) return data
        const key = String(data.key ?? '').trim()
        const version = Number(data.version ?? 0)
        if (key && Number.isFinite(version) && version > 0) {
          data.immutableKey = `${key}@v${version}`
          data.key = key
          data.version = version
        }
        return data
      },
    ],
    beforeChange: [
      async ({ data, operation, originalDoc, req }) => {
        if (!data) return data
        // A dataset revision is immutable once written. Changing it in place would
        // silently move every showcase that reads it; a new version is a new row.
        // The seed's own drift repair is the one deliberate exception, and it warns.
        if (operation === 'update' && originalDoc && req.context?.[SHOWCASE_DATASET_REPAIR_CONTEXT_KEY] !== true) {
          for (const field of ['key', 'version', 'checksum', 'data', 'siteType']) {
            if (data[field] !== undefined && JSON.stringify(data[field]) !== JSON.stringify(originalDoc[field])) {
              throw new Error('محتوای یک نسخهٔ داده نمایشی تغییرناپذیر است؛ نسخهٔ تازه بسازید.')
            }
          }
        }
        if (data.status === 'active') {
          data.activatedAt ??= new Date().toISOString()
          // Exactly one active revision per key. Retiring the previous one here keeps
          // the resolver a single indexed read and makes rollback a status write.
          const { docs } = await req.payload.find({
            collection: 'showcase-datasets',
            depth: 0,
            limit: 100,
            overrideAccess: true,
            pagination: false,
            req,
            where: {
              and: [
                { key: { equals: String(data.key ?? '') } },
                { status: { equals: 'active' } },
                ...(originalDoc?.id ? [{ id: { not_equals: originalDoc.id } }] : []),
              ],
            },
          })
          for (const row of docs as unknown as Record<string, unknown>[]) {
            await req.payload.update({
              collection: 'showcase-datasets',
              data: { status: 'retired' },
              depth: 0,
              id: String(row.id),
              overrideAccess: true,
              req,
            })
          }
        }
        return data
      },
    ],
  },
  timestamps: true,
}
