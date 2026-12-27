import type { CollectionConfig } from 'payload'

import {
  BlocksFeature,
  FixedToolbarFeature,
  HeadingFeature,
  HorizontalRuleFeature,
  InlineToolbarFeature,
  lexicalEditor,
} from '@payloadcms/richtext-lexical'

import { hiddenFromOperators, SITE_CONTENT_GROUP } from '@/admin/visibility'
import { authenticated } from '../../access/authenticated'
import { authenticatedOrPublished } from '../../access/authenticatedOrPublished'
import {
  apiKeyAware,
  apiKeyCreateAware,
  apiKeyUpdateAware,
  forceApiKeySite,
} from '../../access/siteApiKey'
import { scopedPublishedRead } from '../../access/siteRead'
import { writeUnlessPublishing } from '../../access/publish'
import { Banner } from '../../blocks/Banner/config'
import { Code } from '../../blocks/Code/config'
import { MediaBlockInline } from '../../blocks/MediaBlock/config'
import { MediaGrid } from '../../blocks/MediaGrid/config'
import { revalidateSiteDoc, revalidateSiteDocDelete } from '../../hooks/revalidateSiteDoc'
import { generateSlugBeforeValidation } from '../../hooks/generateSlugBeforeValidation'
import { uniqueSlugPerSite } from '../../hooks/uniqueSlugPerSite'
import { generatePreviewPath } from '../../utilities/generatePreviewPath'
import { populateAuthors } from './hooks/populateAuthors'
import { POSTS_BASE } from '@/lib/slug'

import {
  MetaDescriptionField,
  MetaImageField,
  MetaTitleField,
  OverviewField,
  PreviewField,
} from '@payloadcms/plugin-seo/fields'
import { slugifyField } from '@/lib/slug'
import { slugField } from 'payload'
import { enforceQuota } from '@/collections/hooks/enforceQuota'
import { migrationDetailsField, migrationSourceField } from '../fields/migrationSource'
import { validatePostRelations } from '../hooks/validatePostRelations'

export const Posts: CollectionConfig<'posts'> = {
  slug: 'posts',
  access: {
    // A site API key (docs/history/WAVE-9.md §9.4) is that site's own headless client — same rule
    // as `Products`: full read/write for the one site the key names, never a
    // publish. `forceApiKeySite` (below) stops a create/update from naming a
    // different site than the key's own.
    create: apiKeyCreateAware(writeUnlessPublishing('posts')),
    delete: apiKeyAware(authenticated),
    // A site API key (docs/history/WAVE-9.md §9.4) sees its own site's drafts too.
    read: apiKeyAware(scopedPublishedRead(authenticatedOrPublished)),
    update: apiKeyUpdateAware(writeUnlessPublishing('posts')),
  },
  // This config controls what's populated by default when a post is referenced
  // https://payloadcms.com/docs/queries/select#defaultpopulate-collection-config-property
  // Type safe if the collection slug generic is passed to `CollectionConfig` - `CollectionConfig<'posts'>
  defaultPopulate: {
    title: true,
    slug: true,
    categories: true,
    meta: {
      image: true,
      description: true,
    },
  },
  admin: {
    defaultColumns: ['title', 'slug', 'updatedAt'],
    group: SITE_CONTENT_GROUP,
    hidden: hiddenFromOperators,
    /**
     * Same contract as pages: the preview opens on the *site's* domain at the URL a
     * visitor would use (`/posts/hello`, `/en/posts/hello`), which is why `base` is
     * passed — without it a post previews over the page's `/hello`, which 404s.
     */
    livePreview: {
      url: ({ data, req }) => generatePreviewPath({ base: POSTS_BASE, data, req }),
    },
    preview: (data, { req }) => generatePreviewPath({ base: POSTS_BASE, data, req }),
    useAsTitle: 'title',
  },
  labels: {
    singular: 'نوشته',
    plural: 'نوشته‌ها',
  },
  fields: [
    {
      name: 'title',
      type: 'text',
      label: 'عنوان',
      required: true,
      localized: true,
    },
    {
      type: 'tabs',
      tabs: [
        {
          fields: [
            {
              name: 'heroImage',
              type: 'upload',
              relationTo: 'media',
            },
            {
              name: 'content',
              type: 'richText',
              editor: lexicalEditor({
                features: ({ rootFeatures }) => {
                  return [
                    ...rootFeatures,
                    HeadingFeature({ enabledHeadingSizes: ['h1', 'h2', 'h3', 'h4'] }),
                    BlocksFeature({ blocks: [MediaBlockInline, MediaGrid, Banner, Code] }),
                    FixedToolbarFeature(),
                    InlineToolbarFeature(),
                    HorizontalRuleFeature(),
                  ]
                },
              }),
              label: false,
              required: true,
              localized: true,
            },
          ],
          label: 'محتوا',
        },
        {
          fields: [
            {
              name: 'relatedPosts',
              type: 'relationship',
              admin: {
                position: 'sidebar',
              },
              filterOptions: ({ id }) => {
                return {
                  id: {
                    not_in: [id],
                  },
                }
              },
              hasMany: true,
              relationTo: 'posts',
            },
            {
              name: 'categories',
              type: 'relationship',
              admin: {
                position: 'sidebar',
              },
              hasMany: true,
              relationTo: 'categories',
            },
            {
              name: 'taxonomyTerms',
              type: 'relationship',
              label: 'واژه‌های طبقه‌بندی عمومی',
              admin: {
                description: 'برچسب‌ها و طبقه‌بندی‌های عمومی سایت؛ دسته نوشته همان فیلد بالا است.',
                position: 'sidebar',
              },
              hasMany: true,
              relationTo: 'taxonomy-terms',
            },
          ],
          label: 'اطلاعات نوشته',
        },
        {
          name: 'projectMetadata',
          label: 'مشخصات پروژه (اختیاری)',
          admin: { condition: (_data, _siblingData, { user }) => Boolean(user) },
          // Text facts are written per language — «تهران» on the Persian page, "Tehran" on
          // the English one. The date is one value for every language. Localized by
          // migration 20261005_190000_project_metadata_localized, which copies each
          // existing value into every locale the post already has, so nothing a visitor
          // sees changes until an editor translates it.
          fields: [
            { name: 'location', type: 'text', label: 'مکان', localized: true },
            {
              name: 'date',
              type: 'date',
              label: 'تاریخ/سال',
              admin: {
                components: { Field: '@/fields/JalaliDateField#JalaliDateField' },
                date: { pickerAppearance: 'dayOnly' },
              },
            },
            { name: 'area', type: 'text', label: 'مساحت', localized: true },
            { name: 'status', type: 'text', label: 'وضعیت', localized: true },
            { name: 'client', type: 'text', label: 'کارفرما', localized: true },
            {
              name: 'additionalFacts',
              type: 'array',
              label: 'اطلاعات تکمیلی',
              fields: [
                { name: 'label', type: 'text', required: true, label: 'عنوان', localized: true },
                { name: 'value', type: 'text', required: true, label: 'مقدار', localized: true },
              ],
            },
          ],
        },
        {
          name: 'meta',
          label: 'سئو',
          fields: [
            OverviewField({
              titlePath: 'meta.title',
              descriptionPath: 'meta.description',
              imagePath: 'meta.image',
            }),
            MetaTitleField({
              hasGenerateFn: true,
              overrides: { localized: true },
            }),
            MetaImageField({
              relationTo: 'media',
            }),

            MetaDescriptionField({ overrides: { localized: true } }),
            PreviewField({
              // if the `generateUrl` function is configured
              hasGenerateFn: true,

              // field paths to match the target field for data
              titlePath: 'meta.title',
              descriptionPath: 'meta.description',
            }),
          ],
        },
      ],
    },
    {
      name: 'publishedAt',
      type: 'date',
      label: 'تاریخ انتشار',
      admin: {
        components: {
          // Shamsi picker when the admin runs in Persian, Payload's own in English.
          Field: '@/fields/JalaliDateField#JalaliDateField',
        },
        date: {
          pickerAppearance: 'dayAndTime',
        },
        position: 'sidebar',
      },
      hooks: {
        beforeChange: [
          ({ siblingData, value }) => {
            if (siblingData._status === 'published' && !value) {
              return new Date()
            }
            return value
          },
        ],
      },
    },
    {
      name: 'authors',
      type: 'relationship',
      admin: {
        position: 'sidebar',
      },
      hasMany: true,
      relationTo: 'users',
    },
    // This field is only used to populate the user data via the `populateAuthors` hook
    // This is because the `user` collection has access control locked to protect user privacy
    // GraphQL will also not return mutated user data that differs from the underlying schema
    {
      name: 'populatedAuthors',
      type: 'array',
      access: {
        update: () => false,
      },
      admin: {
        disabled: true,
        readOnly: true,
      },
      fields: [
        {
          name: 'id',
          type: 'text',
        },
        {
          name: 'name',
          type: 'text',
        },
      ],
    },
    slugField({ disableUnique: true, localized: true, slugify: slugifyField }),
    migrationSourceField({ optional: true }),
    migrationDetailsField(),
  ],
  hooks: {
    // `POSTS_BASE` is the whole difference between busting `/hello` (no such route
    // for a post) and busting `/posts/hello`.
    afterChange: [revalidateSiteDoc(POSTS_BASE)],
    afterDelete: [revalidateSiteDocDelete(POSTS_BASE)],
    afterRead: [populateAuthors],
    // Access only checked that a site key exists — never trust the payload's own
    // `site` value on a key-authorized write.
    beforeChange: [forceApiKeySite],
    beforeValidate: [enforceQuota('posts'), generateSlugBeforeValidation, uniqueSlugPerSite, validatePostRelations],
  },
  versions: {
    drafts: {
      // Same interval as `pages` — see the note there on why not the template's 100ms.
      autosave: {
        interval: 375,
      },
      schedulePublish: true,
      // Do not persist a blank draft merely by opening /create; the first save is explicit.
      validate: true,
    },
    maxPerDoc: 50,
  },
}
