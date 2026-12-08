import { isPlatformAdmin } from '@/access/platformAdmin'
import { isShopSite, SHOP_COLLECTIONS } from '@/lib/siteKind'

/**
 * The one place the admin sidebar's information architecture is described.
 *
 * Payload's stock nav groups entities by each collection's static `admin.group`
 * string, which has two limits this platform cannot live with:
 *
 *  1. `admin.group` is a single static value, so a collection shared by both
 *     audiences (`sites`, `users`) can only carry one label. A customer editing
 *     their own website should never read the operator's word for it
 *     («ناوگان» / fleet); an operator running the SaaS should never read the
 *     customer's. One string cannot be both.
 *  2. Good SaaS navigation is *product-oriented*, not table-oriented: "Forms" is
 *     one nav item backed by two collections (`forms`, `form-submissions`), and
 *     history/event tables (`cdn-events`, `webhook-deliveries`, …) belong beside
 *     their parent, not as first-class siblings.
 *
 * So the sidebar is driven by this map instead — see `BizamizNav`. `admin.hidden`
 * is still authoritative for *whether* an entity may appear (it is what
 * `getVisibleEntities` reads, and it is re-derived per user); this map only
 * decides *where* and *under what label* a visible entity is shown, per audience.
 * Anything visible that this map forgets still appears, under a catch-all group,
 * except explicit internal/support tables listed below, so a new collection can never
 * become unreachable by omission.
 *
 * This is navigation only. Every real boundary is a collection/global `access`
 * function (`src/access/*`); nothing here grants or removes a permission.
 */

/** A reference to a Payload collection or global to place in the sidebar. */
export type NavEntityRef = {
  /** Optional label override — a product-oriented name that reads better than the
   *  collection's own label in this context (e.g. `store` → «تنظیمات فروشگاه»). */
  label?: string
  slug: string
  type: 'collection' | 'global' | 'view'
  /** Payload custom collection view path suffix (e.g. `/infrastructure/storage`). */
  viewPath?: string
}

export type NavGroupDef = {
  label: string
  entities: NavEntityRef[]
}

export const collection = (slug: string, label?: string, viewPath?: string): NavEntityRef => ({
  type: 'collection',
  slug,
  label,
  viewPath,
})
/** A top-level admin route (`/admin/<path>`) that is not backed by a collection or global. */
export const view = (path: string, label: string): NavEntityRef => ({
  type: 'view',
  slug: path,
  label,
})
export const global = (slug: string, label?: string): NavEntityRef => ({
  type: 'global',
  slug,
  label,
})

/** Strip the trailing slash Payload uses for a root-mounted admin (`routes.admin === '/'`). */
export const adminBase = (adminRoute: string): string => (adminRoute === '/' ? '' : adminRoute)

/**
 * The one place an admin URL for a Payload entity is spelled out. Every sidebar
 * link and every dashboard shortcut goes through this, so a resource's *type*
 * (collection vs global) — not a hand-typed path — decides its URL. This is what
 * makes it impossible to reintroduce the `/globals/header` bug: `header` is a
 * tenant-scoped collection registered `isGlobal` with the multi-tenant plugin, so
 * it lives at `/collections/header`; only a genuine Payload global gets `/globals`.
 */
export const entityHref = (adminRoute: string, ref: NavEntityRef): string => {
  const base = adminBase(adminRoute)
  if (ref.type === 'view') return `${base}/${ref.slug}`
  if (ref.type === 'global') return `${base}/globals/${ref.slug}`
  if (ref.viewPath) return `${base}/collections/${ref.slug}${ref.viewPath}`
  return `${base}/collections/${ref.slug}`
}

/** The `New …` route for a collection (globals have no create route). */
export const createHref = (adminRoute: string, slug: string): string =>
  `${adminBase(adminRoute)}/collections/${slug}/create`

/**
 * The customer / site-CMS sidebar. Every entity here is a site's own resource,
 * scoped to the tenant by the multi-tenant plugin. A customer never sees the
 * control plane.
 */
export const CUSTOMER_NAV: NavGroupDef[] = [
  {
    label: 'وب‌سایت',
    entities: [
      // `header`/`footer`/`theme`/`store` are collections registered `isGlobal`
      // with the multi-tenant plugin — one doc per site — so they live under
      // `/collections/*`, not `/globals/*`. Labels default to each entity's own
      // `labels.plural`; only override where the product name genuinely differs.
      collection('pages'),
      collection('header'),
      collection('footer'),
      collection('menus'),
      collection('forms'),
      collection('form-submissions'),
      // SEO & search, then redirects — the «SEO و جستجو» / «تغییر مسیرها» pair.
      collection('search'),
      collection('redirects'),
    ],
  },
  {
    label: 'محتوا',
    entities: [
      collection('posts'),
      collection('categories'),
      collection('media'),
      collection('comments'),
    ],
  },
  {
    // The custom content engine (issue #166): a site's own content types and
    // taxonomies — WordPress custom post types, taxonomies and tags live here
    // as first-class Bizamiz content, never flattened into posts/categories.
    // Entries first (the daily editing surface); the two relation tables last,
    // as the wiring an editor touches only when relating content.
    label: 'انواع محتوا',
    entities: [
      collection('content-entries'),
      collection('taxonomy-terms'),
      collection('content-type-definitions'),
      collection('taxonomy-definitions'),
      collection('entry-term-relations'),
      collection('content-relations'),
    ],
  },
  {
    label: 'فروشگاه',
    entities: [
      // Overview / products / orders / payments / settings order. «نمای کلی» is
      // not its own route — the store control-centre summary is rendered on the
      // dashboard by `storeOverview` (`CustomerDashboard.tsx`), so the products
      // list is the first destination here.
      collection('products'),
      collection('orders'),
      collection('customers'),
      collection('coupons'),
      collection('shipping-methods', 'روش‌های ارسال'),
      collection('payment-gateways', 'پرداخت'),
      collection('store', 'تنظیمات فروشگاه'),
    ],
  },
  {
    // «طراحی و انتشار» — design *and* publishing. A customer's only tenant-scoped
    // resource here is their theme (`theme`, one doc per site). Theme catalogue,
    // domain and deployment are all platform-owned collections
    // (`theme-packages`, `deploy-targets`, `site-deployments` — `hiddenFromCustomers`),
    // so they are not customer nav destinations; domain is edited on the site
    // settings screen. The group carries the product name so the section reads as
    // the customer's design & publishing home even though it fronts one collection.
    label: 'طراحی و انتشار',
    entities: [collection('site-branding', 'هویت بصری'), collection('theme', 'طراحی سایت')],
  },
  {
    label: 'تیم',
    entities: [collection('users', 'اعضای تیم')],
  },
  {
    // The theme's non-design options (map, coordinates, deployment variables, content
    // mapping). Design options live inside «طراحی سایت». A top-level route, never a tab.
    label: 'تنظیمات',
    entities: [view('theme-settings', 'تنظیمات پوسته'), collection('sites', 'تنظیمات سایت')],
  },
  {
    // «ابزارها → درون‌ریزی»: the one WordPress/WooCommerce Import Manager
    // (issue #166, issue #236). A single wizard view first — it owns every
    // action, and both source workflows (WordPress content, WooCommerce
    // commerce) are option groups inside one job — then the job/source ledgers
    // it writes. The bookkeeping collections are operator support detail, not
    // customer nav (`hiddenFromCustomers`). There is deliberately no second
    // import menu, and no per-collection import entry.
    label: 'ابزارها',
    entities: [
      view('migration-center', 'درون‌ریزی (وردپرس / ووکامرس)'),
      collection('migration-jobs', 'کارهای درون‌ریزی'),
      collection('migration-sources', 'منابع درون‌ریزی'),
    ],
  },
]

/**
 * The platform / operator console. Every entity here runs the SaaS. Supporting
 * history/event and per-site override tables (`usage-records`, `site-entitlements`,
 * `site-theme-settings`, `*-events`, `*-operations`, `webhook-deliveries`) are
 * deliberately NOT primary items: they are per-site/contextual detail, surfaced in
 * a site's Customer-360/deployment/theme views or by support deep link when needed.
 * Some support tables are also kept out of the generic «سایر» catch-all below. The group order mirrors the product information
 * architecture: who the customers are, then the product catalogue,
 * then the infrastructure that runs it, then integrations, then day-to-day
 * operations, then the platform's own settings.
 */
export const PLATFORM_NAV: NavGroupDef[] = [
  {
    label: 'مشتریان',
    entities: [collection('sites'), collection('users')],
  },
  {
    // The product catalogue: features, themes, plugins. `site-theme-settings` is a
    // per-site override table, not a catalogue product — it belongs to a site's
    // context, so it is not a primary item here (deep link/contextual support only).
    label: 'محصول',
    entities: [
      collection('feature-flags', 'قابلیت‌ها'),
      collection('theme-packages', 'پوسته‌ها'),
      collection('showcase-datasets', 'داده‌های نمایشی'),
      collection('plugins', 'افزونه‌ها'),
    ],
  },
  {
    // The resources that run the fleet: domains, CDN, storage, deploy targets,
    // payment policy. History/event tables that describe these resources
    // (`reseller-domain-operations`, `reseller-domain-events`, `cdn-events`) are
    // contextual detail, not primary infrastructure products, so they are demoted
    // to «سایر» rather than sitting beside the resource they log.
    label: 'زیرساخت',
    entities: [
      // Several of these carry table-oriented labels that read as noise at the top
      // level of Infrastructure («رکوردها», «نام‌سرورها»); clarified here without
      // touching the collection's own label (which stays correct in context).
      collection('reseller-domains', 'دامنه‌ها'),
      collection('domain-reseller-products', 'کاتالوگ TLD'),
      global('domain-reseller'),
      collection('cdn-zones', 'CDN — زون‌ها'),
      collection('cdn-accounts', 'CDN — حساب‌ها'),
      collection('storage-connections', 'ذخیره‌سازی اشیا', '/infrastructure/storage'),
      collection('storage-connections', 'پشتیبان‌گیری', '/infrastructure/backups'),
      collection('deploy-targets', 'سرورهای انتشار'),
      // Platform payment policy — which gateway adapters are globally allowed —
      // is infrastructure, distinct from a customer's per-site gateway config.
      global('payments', 'پرداخت'),
    ],
  },
  {
    // Machine-to-machine surfaces. `webhook-deliveries` is a per-webhook attempt
    // log — contextual detail under a webhook, not a primary product — so it is
    // demoted to «سایر» rather than listed as a sibling of the webhook config.
    label: 'یکپارچه‌سازی',
    entities: [
      collection('api-keys'),
      collection('payload-mcp-api-keys', 'کلیدهای MCP'),
      collection('webhooks'),
      collection('billing-service-credentials', 'اعتبارنامهٔ صورت‌حساب'),
    ],
  },
  {
    // Day-to-day running of the fleet: deployments and the audit trail. Activity
    // and system-health are composed read-only views (`OperatorDashboard`,
    // `GET /api/platform/overview` + the events feed), not collections, so they
    // have no sidebar entity of their own.
    label: 'عملیات',
    entities: [
      collection('site-deployments', 'انتشارها'),
      collection('theme-showcases', 'دموهای پوسته'),
      collection('central-entitlement-projections', 'وضعیت تجاری'),
      collection('billing-usage-outbox', 'خروجی مصرف'),
      collection('audit-log', 'Audit'),
    ],
  },
  {
    label: 'تنظیمات سکو',
    entities: [global('platform-settings')],
  },
]

/**
 * Raw implementation tables that are intentionally reachable only by deep link or
 * contextual views, not by the generic catch-all. Navigation is not authorization:
 * the collections keep their access rules, but normal operators should not have to
 * assemble Theme Runtime Infrastructure from these backend nouns.
 */
export const INTERNAL_SUPPORT_COLLECTIONS = new Set([
  'site-theme-settings',
  'theme-artifacts',
  'theme-bindings',
  // The migration importer's working ledgers: reached from a job's context
  // or by support deep link, never assembled by hand from the sidebar.
  'migration-batches',
  'migration-mappings',
  'migration-records',
  'migration-events',
  'migration-errors',
  'migration-redirects',
  'migration-audits',
])

/** Group name for any visible entity this map did not place — see the file header. */
export const OTHER_GROUP_LABEL = 'سایر'

export type ResolvedNavEntity = NavEntityRef & { id: string; href: string }
export type ResolvedNavGroup = { label: string; entities: ResolvedNavEntity[] }

/**
 * Turn the audience's map into a rendered group list: choose the map by role,
 * keep only entities the user may actually see (`visibleEntities`, itself derived
 * from `admin.hidden`), and sweep anything visible-but-unplaced into one trailing
 * group so nothing is ever silently unreachable.
 */
export const resolveNavGroups = ({
  adminRoute,
  siteType,
  user,
  visible,
}: {
  adminRoute: string
  /**
   * The customer's site type. `store` keeps the shop section; any other *known* type
   * drops it, because a portfolio has no products to manage. `undefined` — the type
   * could not be read — hides nothing: a shop owner must never lose their orders to a
   * failed lookup. Ignored for the operator console.
   */
  siteType?: null | string
  user: unknown
  visible: { collections: string[]; globals: string[] }
}): ResolvedNavGroup[] => {
  const operator = isPlatformAdmin(user)
  const map = operator ? PLATFORM_NAV : CUSTOMER_NAV
  const hideShop = !operator && typeof siteType === 'string' && !isShopSite(siteType)
  const shopSlugs = new Set<string>(SHOP_COLLECTIONS)
  const visibleCollections = new Set(visible.collections)
  const visibleGlobals = new Set(visible.globals)

  const isVisible = (e: NavEntityRef) => {
    // A route's own view re-checks membership; the sidebar only offers it to customers.
    if (e.type === 'view') return !operator
    if (e.type === 'collection') {
      if (hideShop && shopSlugs.has(e.slug)) return false
      return visibleCollections.has(e.slug)
    }
    return visibleGlobals.has(e.slug)
  }

  const hrefFor = (e: NavEntityRef): string => entityHref(adminRoute, e)
  const idFor = (e: NavEntityRef) => {
    // A collection can have more than one product entry (the storage connection
    // and its backups workspace share `storage-connections`). The admin DOM ids
    // must therefore include the custom view path, or two nav links collide.
    const viewSuffix = e.viewPath ? `-${e.viewPath.replace(/[^a-z0-9]+/gi, '-')}` : ''
    if (e.type === 'collection') return `nav-${e.slug}${viewSuffix}`
    if (e.type === 'view') return `nav-view-${e.slug}`
    return `nav-global-${e.slug}`
  }

  const placed = new Set<string>()
  const key = (e: NavEntityRef) => `${e.type}:${e.slug}`

  const groups: ResolvedNavGroup[] = map
    .map((group) => ({
      label: group.label,
      entities: group.entities
        .filter((e) => {
          if (!isVisible(e)) return false
          placed.add(key(e))
          return true
        })
        .map((e) => ({ ...e, href: hrefFor(e), id: idFor(e) })),
    }))
    .filter((group) => group.entities.length > 0)

  // Anything visible the map did not place (a new collection, or the operator's
  // `PLATFORM_ADMIN_SHOW_SITE_COLLECTIONS` escape hatch putting content back).
  const leftovers: ResolvedNavEntity[] = []
  for (const slug of visible.collections) {
    const e = collection(slug)
    if (hideShop && shopSlugs.has(slug)) continue
    if (!placed.has(key(e)) && !INTERNAL_SUPPORT_COLLECTIONS.has(slug)) {
      leftovers.push({ ...e, href: hrefFor(e), id: idFor(e) })
    }
  }
  for (const slug of visible.globals) {
    const e = global(slug)
    if (!placed.has(key(e))) leftovers.push({ ...e, href: hrefFor(e), id: idFor(e) })
  }
  if (leftovers.length > 0) groups.push({ label: OTHER_GROUP_LABEL, entities: leftovers })

  return groups
}
