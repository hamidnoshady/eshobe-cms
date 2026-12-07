import { formBuilderPlugin } from '@payloadcms/plugin-form-builder'
import { multiTenantPlugin } from '@payloadcms/plugin-multi-tenant'
import { nestedDocsPlugin } from '@payloadcms/plugin-nested-docs'
import { redirectsPlugin } from '@payloadcms/plugin-redirects'
import { seoPlugin } from '@payloadcms/plugin-seo'
import { searchPlugin } from '@payloadcms/plugin-search'
import type { Plugin } from 'payload'
import { revalidateRedirects, revalidateRedirectsDelete } from '@/hooks/revalidateRedirects'
import { revalidateSiteGlobal, revalidateSiteGlobalDelete } from '@/hooks/revalidateSiteGlobal'
import { GenerateTitle, GenerateURL } from '@payloadcms/plugin-seo/types'
import { FixedToolbarFeature, HeadingFeature, lexicalEditor } from '@payloadcms/richtext-lexical'
import { searchFields } from '@/search/fieldOverrides'
import { beforeSyncWithSearch } from '@/search/beforeSync'

import type { Config, Page, Post } from '@/payload-types'

import { isPlatformAdmin, platformAdminFieldAccess } from '@/access/platformAdmin'
import { hiddenFromOperators, SITE_CONTENT_GROUP } from '@/admin/visibility'
import { anyone } from '@/access/anyone'
import { apiKeyAware } from '@/access/siteApiKey'
import { redirectRoutingRead, scopedPublicRead } from '@/access/siteRead'
import { idOf } from '@/lib/ids'
import { validateSubmissionData, type SubmissionFormField } from '@/lib/form-submission-validation'
import {
  allowDerivedPublicFormSiteAssignment,
  enforcePublicFormSubmissionRateLimit,
  rejectPublicFormSubmission,
  restorePublicFormSiteAssignment,
  stripPublicFormHoneypot,
  verifyPublicFormChallenge,
} from '@/lib/form-submission-rate-limit'
import { faAdminLabels } from './faAdminLabels'
import { jalaliDates } from './jalaliDates'
import { mcp } from './mcp'
import { mcpAudit } from './mcpAudit'
import { publicReadLimits } from '@/lib/public-read-limits'
import { tenantMediaPicker } from '@/plugins/tenant-media-picker'
import { siteKeyTenantAssignment } from '@/plugins/site-key-tenant-assignment'
import { storage } from './storage'
import { siteUrlForDoc } from '@/lib/site-url'
import { getServerSideURL } from '@/utilities/getURL'

const generateTitle: GenerateTitle<Post | Page> = ({ doc }) => doc?.title ?? ''

/**
 * The URL the SEO tab previews as the search result.
 *
 * The template returned `${getServerSideURL()}/${slug}` — the admin's own origin,
 * no locale segment, and `/home` for the front page. Every one of those is wrong on
 * a platform where each site has its own domain, and it is the string the editor
 * checks their SEO against, so a wrong one teaches them the wrong URL.
 *
 * `req.locale` is whichever locale the tab is being edited in, so an English page
 * previews as `/en/about`.
 */
const generateURL: GenerateURL<Post | Page> = async ({ doc, req }) => {
  const target = await siteUrlForDoc({ doc, req })

  // Falls back to the deployment origin, not a guessed customer domain: this string
  // is shown to an editor, and a plausible-looking wrong domain is worse than an
  // obviously-internal one.
  return target ? target.origin + target.path : getServerSideURL()
}

export const plugins: Plugin[] = [
  // First, and before the multi-tenant plugin in particular: it rewrites `media`'s
  // fields and upload handlers, and it must not race the `site` field being added.
  storage,
  redirectsPlugin({
    collections: ['pages', 'posts'],
    overrides: {
      access: {
        // A redirect table is site config: `acme.ir/* → studio.ir/*` is not information
        // one customer should be able to read off another's domain, and a headless
        // renderer resolving a path must not be able to walk the platform's redirects.
        read: apiKeyAware(scopedPublicRead(redirectRoutingRead)),
      },
      admin: {
        group: SITE_CONTENT_GROUP,
        hidden: hiddenFromOperators,
      },
      labels: {
        singular: 'تغییر مسیر',
        plural: 'تغییر مسیرها',
      },
      // @ts-expect-error - This is a valid override, mapped fields don't resolve to the same type
      fields: ({ defaultFields }) => {
        return defaultFields.map((field) => {
          if ('name' in field && field.name === 'from') {
            return {
              ...field,
              admin: {
                description: 'برای اعمال این تغییر، سایت باید بازسازی شود.',
              },
              // Per-`(site, from)`, enforced by `uniqueRedirectFromPerSite`
              // and the SQL index — not the plugin's platform-global unique.
              unique: false,
            }
          }
          return field
        })
      },
      hooks: {
        afterChange: [revalidateRedirects],
        afterDelete: [revalidateRedirectsDelete],
      },
    },
  }),
  nestedDocsPlugin({
    collections: ['categories'],
    generateURL: (docs) => docs.reduce((url, doc) => `${url}/${doc.slug}`, ''),
  }),
  seoPlugin({
    generateTitle,
    generateURL,
  }),
  formBuilderPlugin({
    fields: {
      payment: false,
    },
    formSubmissionOverrides: {
      admin: {
        group: SITE_CONTENT_GROUP,
        hidden: hiddenFromOperators,
      },
      labels: {
        singular: 'پاسخ فرم',
        plural: 'پاسخ‌های فرم',
      },
      hooks: {
        beforeValidate: [
          async ({ data, req }) => {
            const { data: cleanData, filled } = stripPublicFormHoneypot(data)
            const record = cleanData && typeof cleanData === 'object'
              ? cleanData as Record<string, unknown>
              : undefined

            if (filled) {
              // A filled trap is charged to a bounded fallback bucket and gets one
              // generic refusal; neither the honeypot name nor site existence leaks.
              enforcePublicFormSubmissionRateLimit(req, null)
              rejectPublicFormSubmission()
            }

            if (!record) {
              enforcePublicFormSubmissionRateLimit(req, null)
              return cleanData
            }

            /**
             * The submission's site always comes from the form, never from the
             * request. Deriving it also lets the anonymous budget follow the real
             * tenant rather than a caller-controlled form ID or Host header.
             */
            const formValue = record.form
            const formId = formValue && typeof formValue === 'object'
              ? (formValue as { id?: unknown }).id
              : formValue
            if (!formId) {
              enforcePublicFormSubmissionRateLimit(req, null)
              return cleanData
            }

            const form = await req.payload.findByID({
              id: String(formId),
              collection: 'forms',
              depth: 0,
              disableErrors: true,
              // Reading the form only answers "which site owns this?" — the visitor
              // is anonymous by design and cannot be asked to have read access to it.
              overrideAccess: true,
              req,
              select: { fields: true, site: true },
            })
            const formSite = (form as { site?: unknown } | null)?.site
            const siteID = idOf(formSite)
            enforcePublicFormSubmissionRateLimit(req, siteID)

            if (!siteID || !await verifyPublicFormChallenge({ data: record, req, siteID })) {
              rejectPublicFormSubmission()
            }

            // An anonymous visitor's values must fit the form they claim to answer:
            // declared fields only, required ones present, bounded and well-formed.
            // Staff writing through the admin or Local API are not held to it.
            let submission = record
            if (req.payloadAPI !== 'local' && !req.user) {
              const checked = validateSubmissionData(
                (form as { fields?: SubmissionFormField[] } | null)?.fields,
                record.submissionData,
              )
              if (!checked.ok) rejectPublicFormSubmission()
              else submission = { ...record, submissionData: checked.submissionData }
            }

            // The tenant ID is resolved from this persisted form, never from the
            // submitted `site` value. Let the multi-tenant plugin validate this
            // server-derived assignment without treating an anonymous visitor as a
            // member of the site's editor team.
            allowDerivedPublicFormSiteAssignment(req, siteID)

            return { ...submission, site: siteID }
          },
        ],
      },
    },
    formOverrides: {
      admin: {
        group: SITE_CONTENT_GROUP,
        hidden: hiddenFromOperators,
      },
      labels: {
        singular: 'فرم',
        plural: 'فرم‌ها',
      },
      hooks: {
        afterChange: [revalidateSiteGlobal('form')],
        afterDelete: [revalidateSiteGlobalDelete('form')],
      },
      fields: ({ defaultFields }) => {
        return defaultFields.map((field) => {
          if ('name' in field && field.name === 'confirmationMessage') {
            return {
              ...field,
              editor: lexicalEditor({
                features: ({ rootFeatures }) => {
                  return [
                    ...rootFeatures,
                    FixedToolbarFeature(),
                    HeadingFeature({ enabledHeadingSizes: ['h1', 'h2', 'h3', 'h4'] }),
                  ]
                },
              }),
            }
          }
          return field
        })
      },
    },
  }),
  searchPlugin({
    collections: ['posts'],
    beforeSync: beforeSyncWithSearch,
    searchOverrides: {
      access: {
        // The index is a copy of published content, but a *copy* — and it carries the
        // SEO descriptions of every indexed doc. Public and host-scoped, exactly like
        // the pages it mirrors, so search cannot become the side door around
        // `src/access/siteRead.ts`.
        read: scopedPublicRead(anyone),
      },
      admin: {
        group: SITE_CONTENT_GROUP,
        hidden: hiddenFromOperators,
      },
      labels: {
        singular: 'نتیجه جست‌وجو',
        plural: 'نتایج جست‌وجو',
      },
      fields: ({ defaultFields }) => {
        return [...defaultFields, ...searchFields]
      },
    },
  }),
  /**
   * Last on purpose: it adds the `site` field to the collections other plugins
   * create (`forms`, `form-submissions`, `search`, `redirects`), so those have to
   * exist by the time it runs.
   *
   * Any collection missing from `collections` below is shared by every tenant —
   * silently, with no error. Add new collections here in the same commit.
   */
  multiTenantPlugin<Config>({
    // Cascade-deletes every document a site owns. Sites are archived, not deleted.
    cleanupAfterTenantDelete: false,
    collections: {
      categories: {},
      // Issue #166 — the custom content engine. Definitions, terms, entries
      // and both relation collections are a site's own rows exactly like
      // pages/posts; unregistered, one customer's CPT schema and entries
      // would be shared (and writable) across every tenant.
      'content-type-definitions': {},
      'taxonomy-definitions': {},
      'taxonomy-terms': {},
      'content-entries': {},
      'entry-term-relations': {},
      'content-relations': {},
      // Issue #166 — menus and comments are site content exactly like posts:
      // unregistered, one tenant's navigation and its readers' comment PII
      // would be shared across every customer.
      menus: {},
      comments: {},
      forms: {},
      'form-submissions': {},
      media: {},
      // Media folders (`folders: true` on Media). Unregistered, every customer saw every
      // other customer's folder tree — and a folder's contents never rendered for a
      // tenant user: the admin lists them through a polymorphic join (`documentsAndFolders`)
      // that inherits Media's `site` read constraint, which a folder row with no `site`
      // can never satisfy, so every subfolder was saved and then invisible.
      'payload-folders': {},
      // Wave 7. A product and an order are as much a site's rows as a page is; an
      // unregistered collection is *shared* between every customer, silently.
      orders: {},
      // Issue #166 — storefront customers and coupons are the shop's own
      // rows; a customer book is PII, so an unregistered entry here would be
      // a cross-tenant personal-data leak, not a cosmetic bug.
      customers: {},
      coupons: {},
      // A shipping method is the shop's own delivery price list — its fees and
      // destination allowlist are commercial data, not shared infrastructure.
      'shipping-methods': {},
      // Issue #166 — the migration ledger. Connector credentials, jobs,
      // raw-payload records and errors are per-site operational data; every
      // one of these nine collections carries exactly one site.
      'migration-sources': {},
      'migration-jobs': {},
      'migration-batches': {},
      'migration-mappings': {},
      'migration-records': {},
      'migration-events': {},
      'migration-errors': {},
      'migration-redirects': {},
      'migration-audits': {},
      // Wave 10. A gateway row holds a merchant's credentials *and* which site they
      // belong to, so this is the one collection where an unregistered entry would not
      // merely leak content — it would hand every tenant a form for every other tenant's
      // PSP account.
      'payment-gateways': {},
      // CDN credentials can rewrite a tenant's DNS and edge security. They are platform
      // admin-only, but still must carry `site`: tenant registration keeps an accidental
      // future access-policy relaxation from turning them into shared infrastructure.
      'cdn-zones': {},
      // Registrar domains, billable workflow rows and their audit events must carry the
      // same site boundary as content. Leaving even the event stream unregistered would
      // let one tenant infer another tenant's domain operations.
      'reseller-domains': {},
      'reseller-domain-operations': {},
      'reseller-domain-events': {},
      // The SaaS control plane's per-site rows. Every one of these is
      // platform-admin-only on `access`, so registration changes nothing a customer
      // can reach today — it is here for the reason CLAUDE.md gives: an unregistered
      // collection is *shared by every tenant, silently*, and a future access
      // relaxation on a subscription or a usage counter would then hand one
      // customer's commercial record to another.
      //
      // Rows are registered unless they are platform-owned catalogue/infrastructure:
      //
      //   - `plans`, `feature-flags`, `theme-packages`, `theme-artifacts`, `deploy-targets`,
      //     `plugins`, `webhooks` are the platform's own catalogue/build output and
      //     infrastructure — the same shape as `api-keys` and `storage-connections`.
      //     A `site` column on a price list or immutable theme build is meaningless.
      //   - `audit-log` and `webhook-deliveries` carry *optional* site references
      //     they declare themselves, because a platform-level action ("settings
      //     changed") belongs to no site. The plugin's `site` field is **required**
      //     by construction (`tenantField`'s validate), so registering them would
      //     make every platform-level audit row unsavable — and would collide with
      //     the `site` field `audit-log` already declares.
      subscriptions: {},
      invoices: {},
      // These four carry exactly one row per site, but they are **not** edited as a
      // Payload global: the plugin's `isGlobal` also installs `GlobalViewRedirect`,
      // which replaces the list route with the first site's document — or with
      // `/create` when that site has no row. For a read-only projection that is a
      // one-way trip to an access-denied create form, and for a support table it
      // hides every other site. `customTenantField` keeps the required, unique
      // `site` relation and the tenant access filter (declared in each collection)
      // while leaving list/detail navigation native and permission-checked.
      'site-entitlements': { customTenantField: true },
      'usage-records': {},
      // Execution-plane billing. One projection and one storage clock per site.
      // Outbox and samples are per-site measurements. Credentials and replay
      // nonces are platform-wide and stay out of this map.
      'central-entitlement-projections': { customTenantField: true },
      'billing-storage-accounts': { customTenantField: true },
      'billing-usage-outbox': {},
      'billing-usage-samples': {},
      // The deployment surface splits the same way. `site-deployments` and
      // `theme-bindings` carry one site; `site-theme-settings` is one document per
      // site but uses `customTenantField` for the same reason as the billing rows
      // above (native list, no first-site redirect). `theme-packages`,
      // `theme-artifacts`, and `deploy-targets` are the operator's Theme catalogue,
      // immutable build outputs, and server list, so they take the documented
      // exception. "Which customer owns the Tehran server?" has no answer, and a
      // required `site` column would make the row unsavable.
      'site-deployments': {},
      'theme-bindings': {},
      'site-theme-settings': { customTenantField: true },
      'site-branding': { isGlobal: true },
      pages: {},
      posts: {},
      products: {},
      redirects: {},
      search: {},
      // One document per site, edited like a global. Payload globals are
      // platform-wide singletons and cannot be tenant-scoped.
      footer: { isGlobal: true },
      header: { isGlobal: true },
      theme: { isGlobal: true },
      store: { isGlobal: true },
    },
    // Shows the `site` field in the admin UI, which is how you catch a document
    // that landed on the wrong tenant.
    debug: process.env.NODE_ENV === 'development',
    /**
     * The plugin's own word for a tenant is "مستاجر" — a lodger. On a platform
     * whose tenants are websites the selector has to read as "which site am I
     * editing?".
     *
     * This has to live here, not in `payload.config`'s `i18n.translations`: the
     * plugin *overwrites* its whole namespace there with these values spread on
     * top, so a config-level override is silently discarded.
     */
    i18n: {
      translations: {
        en: {
          'assign-tenant-button-label': 'Assign site',
          'assign-tenant-modal-title': 'Assign "{{title}}"',
          'field-assignedTenant-label': 'Assigned site',
          'nav-tenantSelector-label': 'Site',
        },
        fa: {
          'assign-tenant-button-label': 'اختصاص سایت',
          'assign-tenant-modal-title': 'اختصاص «{{title}}»',
          'field-assignedTenant-label': 'سایت اختصاص‌یافته',
          'nav-tenantSelector-label': 'سایت',
        },
      },
    },
    // 'tenant' reads as jargon in an app whose tenants are literally websites.
    tenantField: {
      name: 'site',
    },
    tenantsArrayField: {
      includeDefaultField: true,
      // Agency-first: only platform staff assign users to sites. Otherwise a
      // customer who can edit users could add themselves to another site.
      arrayFieldAccess: {
        create: platformAdminFieldAccess,
        update: platformAdminFieldAccess,
      },
      tenantFieldAccess: {
        create: platformAdminFieldAccess,
        update: platformAdminFieldAccess,
      },
      rowFields: [
        {
          name: 'role',
          type: 'select',
          label: 'نقش',
          defaultValue: 'editor',
          required: true,
          options: [
            { label: 'مالک', value: 'owner' },
            { label: 'ویرایشگر', value: 'editor' },
          ],
        },
      ],
    },
    tenantsSlug: 'sites',
    userHasAccessToAllTenants: isPlatformAdmin,
  }),
  // A site key is a tenant principal even though it has no admin user session.
  // Wrap only the plugin's new tenant checks for the collections that accept it.
  siteKeyTenantAssignment,
  // Registers `payload-mcp-api-keys` and `/api/mcp`. After multi-tenant so every
  // tenant-scoped collection already exists in config.
  mcp,
  // Audits every write that arrives over `/api/mcp` into `audit-log`, keyed on the
  // MCP key rather than the user behind it. After `mcp` so the key collection exists.
  mcpAudit,
  // Persian for the labels a plugin hardcodes (MCP capability checkboxes, the
  // nested-docs breadcrumbs field) — see the module. It touches only those two
  // plugin-injected surfaces, never a collection's own labels, and last of the
  // label-shaping plugins so it sees what they add; a Payload or plugin upgrade
  // cannot revert it the way editing `node_modules` would.
  faAdminLabels,
  // These final plugins must see fields/collections/hooks every plugin above adds,
  // including the MCP key collection. Public reads remain capped; tenant-owned upload
  // fields then receive one reusable picker plus a server-side same-site relation guard.
  jalaliDates,
  publicReadLimits,
  tenantMediaPicker,
  // Restore REST/GraphQL mode after field validation, before after-change hooks.
  restorePublicFormSiteAssignment,
]
