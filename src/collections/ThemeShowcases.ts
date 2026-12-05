import type { CollectionConfig } from 'payload'

import { platformAdmin } from '@/access/platformAdmin'
import { hiddenFromCustomers, PLATFORM_GROUPS } from '@/admin/visibility'
import { themeShowcaseEndpoints } from '@/endpoints/themeShowcases'

export const SHOWCASE_STATUSES = [
  'draft',
  'queued',
  'building',
  'verifying',
  'ready',
  'failed',
  'archived',
] as const

export type ShowcaseStatus = (typeof SHOWCASE_STATUSES)[number]

export const SHOWCASE_STATUS_LABELS: Record<ShowcaseStatus, string> = {
  archived: 'بایگانی‌شده',
  building: 'در حال ساخت',
  draft: 'آمادهٔ شروع',
  failed: 'ناموفق',
  queued: 'در صف',
  ready: 'آماده',
  verifying: 'در حال بررسی',
}

/**
 * The platform-owned public identity of one theme package.
 *
 * One row per theme package, one stable hostname (`<key>.demo.bizamiz.ir`). It is
 * deliberately **not** a `sites` row: a demo has no owner, no plan, no API key, no
 * POS or Woo connection and no billing. The row records what should be running
 * (`desired*`) and what is actually serving (`live*`), so an update that fails can
 * leave the last verified release live.
 *
 * Two Coolify application slots make the cutover reversible: the candidate is built
 * and health-checked on a sibling hostname; only then is the public hostname moved
 * to it. The previous slot is stopped, never deleted, and remains the rollback.
 */
export const ThemeShowcases: CollectionConfig<'theme-showcases'> = {
  slug: 'theme-showcases',
  access: {
    create: platformAdmin,
    delete: platformAdmin,
    read: platformAdmin,
    update: platformAdmin,
  },
  admin: {
    defaultColumns: ['themePackage', 'hostname', 'status', 'datasetKey', 'liveCommit', 'updatedAt'],
    description:
      'دموی عمومی و خودکار هر پوسته. یک نشانی ثابت، دادهٔ نمایشی مشترک، و دو اسلات Coolify برای cutover و بازگشت.',
    group: PLATFORM_GROUPS.operations,
    hidden: hiddenFromCustomers,
    useAsTitle: 'hostname',
  },
  endpoints: themeShowcaseEndpoints,
  labels: { plural: 'دموهای پوسته', singular: 'دموی پوسته' },
  fields: [
    {
      name: 'actions',
      type: 'ui',
      admin: { components: { Field: '@/deploy/admin/ThemeShowcaseActions' } },
      label: 'عملیات',
    },
    {
      type: 'row',
      fields: [
        {
          name: 'themePackage',
          type: 'relationship',
          relationTo: 'theme-packages',
          required: true,
          unique: true,
          index: true,
          admin: { width: '50' },
        },
        {
          name: 'themeKey',
          type: 'text',
          label: 'کلید پوسته',
          required: true,
          index: true,
          admin: { width: '50', readOnly: true },
        },
      ],
    },
    {
      type: 'row',
      fields: [
        {
          name: 'hostname',
          type: 'text',
          required: true,
          unique: true,
          index: true,
          admin: { width: '60', description: 'میزبان ثابت عمومی، مثل coffee-poster.demo.bizamiz.ir' },
        },
        {
          name: 'status',
          type: 'select',
          required: true,
          defaultValue: 'draft',
          index: true,
          options: SHOWCASE_STATUSES.map((value) => ({
            label: SHOWCASE_STATUS_LABELS[value],
            value,
          })),
          admin: { width: '40' },
        },
      ],
    },
    {
      type: 'row',
      fields: [
        {
          name: 'datasetKey',
          type: 'text',
          label: 'کلید داده نمایشی',
          required: true,
          index: true,
          admin: { width: '50' },
        },
        {
          name: 'dataset',
          type: 'relationship',
          relationTo: 'showcase-datasets',
          label: 'نسخهٔ فعال داده',
          index: true,
          admin: { width: '50' },
        },
      ],
    },
    {
      type: 'collapsible',
      label: 'آنچه باید اجرا شود',
      admin: { initCollapsed: false },
      fields: [
        {
          type: 'row',
          fields: [
            { name: 'desiredCommit', type: 'text', index: true, admin: { width: '33', readOnly: true } },
            { name: 'desiredArtifact', type: 'relationship', relationTo: 'theme-artifacts', admin: { width: '33', readOnly: true } },
            { name: 'desiredDatasetRevision', type: 'number', admin: { width: '33', readOnly: true } },
          ],
        },
        {
          name: 'requestedAt',
          type: 'date',
          admin: { readOnly: true },
        },
      ],
    },
    {
      type: 'collapsible',
      label: 'آنچه در حال سرویس است',
      admin: { initCollapsed: false },
      fields: [
        {
          type: 'row',
          fields: [
            { name: 'liveCommit', type: 'text', index: true, admin: { width: '33', readOnly: true } },
            { name: 'liveArtifact', type: 'relationship', relationTo: 'theme-artifacts', admin: { width: '33', readOnly: true } },
            { name: 'liveDatasetRevision', type: 'number', admin: { width: '33', readOnly: true } },
          ],
        },
        {
          type: 'row',
          fields: [
            { name: 'lastHealthyAt', type: 'date', admin: { width: '50', readOnly: true } },
            { name: 'lastCheckedAt', type: 'date', admin: { width: '50', readOnly: true } },
          ],
        },
        {
          type: 'row',
          fields: [
            { name: 'previousCommit', type: 'text', admin: { width: '33', readOnly: true } },
            { name: 'previousArtifact', type: 'relationship', relationTo: 'theme-artifacts', admin: { width: '33', readOnly: true } },
            { name: 'previousDatasetRevision', type: 'number', admin: { width: '33', readOnly: true } },
          ],
        },
      ],
    },
    {
      type: 'collapsible',
      label: 'اسلات‌های Coolify',
      admin: { initCollapsed: true },
      fields: [
        {
          name: 'target',
          type: 'relationship',
          relationTo: 'deploy-targets',
          label: 'سرور استقرار',
          admin: { readOnly: true },
        },
        {
          type: 'row',
          fields: [
            { name: 'publicAppUuid', type: 'text', admin: { width: '50', readOnly: true } },
            { name: 'publicAppName', type: 'text', admin: { width: '50', readOnly: true } },
          ],
        },
        {
          type: 'row',
          fields: [
            { name: 'candidateAppUuid', type: 'text', admin: { width: '50', readOnly: true } },
            { name: 'candidateAppName', type: 'text', admin: { width: '50', readOnly: true } },
          ],
        },
        {
          name: 'candidateHostname',
          type: 'text',
          admin: { readOnly: true, description: 'میزبان بررسی سلامت پیش از cutover.' },
        },
        {
          type: 'row',
          fields: [
            { name: 'lastDeploymentUuid', type: 'text', admin: { width: '50', readOnly: true } },
            { name: 'cutoverAt', type: 'date', admin: { width: '50', readOnly: true } },
          ],
        },
      ],
    },
    {
      name: 'lastError',
      type: 'textarea',
      admin: { readOnly: true },
    },
    {
      name: 'logTail',
      type: 'textarea',
      admin: { readOnly: true },
    },
    {
      name: 'archivedAt',
      type: 'date',
      admin: { readOnly: true },
    },
  ],
  timestamps: true,
}
