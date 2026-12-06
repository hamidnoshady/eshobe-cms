# Standard website profile

A content-led site: organisation, studio, portfolio, blog, landing pages and contact forms.
It uses site type `business` or `portfolio` and renders the CMS's pages, posts, custom
content, navigation and forms. Commerce is optional and only appears when the edition
supports `store`; a standard site is not a shop by default.

Reference implementation: [`hamidnoshady/cms-arch3-theme`](https://github.com/hamidnoshady/cms-arch3-theme)
(manifest key `arch2-neutral`, Next.js App Router, showcase dataset `architecture`).

---

## 1. Scope and features

| Feature | Required | Activation |
| --- | --- | --- |
| Home page composed from CMS page blocks | yes | `bindings.home` or home page |
| CMS pages with list/detail routing | yes | published `pages` |
| Blog index and post detail | optional | `capabilities.blog` + published `posts` |
| Portfolio projects / education sections | optional | dataset + categories + `contentSlots` |
| CMS-managed header, footer and menus | yes | `header` / `footer` / `menus` |
| Contact form | optional | `bindings.contactForm` (form document) |
| Site search | optional | `capabilities.search` + published `posts` |
| SEO metadata, sitemap, robots, OG | yes | theme runtime + CMS reads |
| Draft preview | yes | `ESHOBE_PREVIEW_SECRET` + CMS preview route |
| Redirects | yes | per-site `redirects` collection |
| Cart, checkout, payment, shipping | **not part of this profile** | see [shop.md](./shop.md) |

"Optional" means the theme must render an honest empty state when the capability or
content is absent — never invented copy, prices or products. The activation source is
listed because a capability flag is not a promise that content exists.

---

## 2. Versions and dependencies

See [stack.md](./stack.md#1-version-matrix). The reference declares Node >= 20.9, Next
^16.3.8, React ^19.3.0, Tailwind v4 and a committed `package-lock.json`. It vendors
`@eshobe/site-runtime` (not published to npm) and builds with `npm run vendor:build` before
typecheck, lint, test and build.

First run:

```bash
git clone https://github.com/hamidnoshady/cms-arch3-theme.git my-standard-theme
cd my-standard-theme
npm ci
npm run validate:manifest
ESHOBE_DEV_FIXTURES=1 npm run dev       # http://localhost:3000
```

`ESHOBE_DEV_FIXTURES=1` is development-only (`NODE_ENV !== 'production'`). A production
build needs a real CMS or the mock CMS used by the QA scripts:

```bash
node --experimental-strip-types scripts/mock-cms.mjs --port 4010
ESHOBE_CMS_URL=http://127.0.0.1:4010 npm run build
ESHOBE_CMS_URL=http://127.0.0.1:4010 npm run start:standalone
```

---

## 3. Required routes

The route names are the theme's, not the CMS's. Bindings choose **content**, never the URL.

| Route | Renders |
| --- | --- |
| `/` | Home page (binding `home`, fallback slug `home` when unbound) |
| `/<slug>` | A published page |
| `/blog` | Post index (optional) |
| `/blog/<slug>` | Post detail (optional) |
| `/projects`, `/projects/<slug>` | Portfolio index/detail (optional) |
| `/education`, `/education/<slug>` | Education index/detail (optional) |
| `/search?q=…` | Search results (optional) |
| `/contact` | Contact page + form (binding `contact`, `contactForm`) |
| `/api/health` | Local, cheap, CMS-independent health |
| `/api/revalidate` | Signed CMS invalidation receiver |
| `/api/preview` | Draft preview entry (secret-gated) |
| `/sitemap.xml`, `/robots.txt` | Theme-owned, tenant-scoped |
| `/en/...` | English LTR equivalents of every route |

A real CMS page whose slug collides with a theme route is resolved by the theme's route
priority. Document the priority in the theme README and keep it stable; do not let a page
silently shadow `/blog` or `/contact`.

---

## 4. Data contracts

### 4.1 Descriptor — `GET /api/site`

Fetch once per request (or cache by host) and use it for the skeleton:

```ts
type SiteDescriptor = {
  availableLocales: string[]
  defaultLocale: 'fa' | 'en'
  domain: string
  name: string
  slug: string
  status: 'active' | 'suspended' | 'archived'
  contractVersion: 1
  blocks: string[]
  branding: {
    displayName: string
    shortName: string | null
    tagline: string | null
    primaryLogo: MediaRef | null
    compactLogo: MediaRef | null
    homeLogo: MediaRef | null
    favicon: MediaRef | null
    socialImage: MediaRef | null
  }
  store: { currency: 'IRT' | 'IRR' | 'USD' | 'EUR'; paymentProvider: string; shippingEnabled: boolean }
  payments: { currency: string; methods: PaymentMethod[] }
  shipping: { contractVersion: 1; enabled: boolean; methods?: number }
  themeRuntime: {
    theme: { key: string } | null
    settingsVersion: 1
    settings: Record<string, unknown>
    bindings: Record<string, { id: string; type: string; slug: string | null; title: string | null } | null>
  }
  media: { basePath: '/api/media/file'; origin: string }
  menus: { items: MenuSummary[]; locations: string[] }
}
```

Public host-resolved responses never include internal `id`, deployment UUIDs, secrets or
key material. A site key adds `id` and `domainVerified`; use that only server-side.

### 4.2 Pages, posts, categories

```http
GET /api/pages?where[slug][equals]=about&locale=fa&depth=1
GET /api/pages?where[_status][equals]=published&sort=-publishedAt&limit=10&locale=fa
GET /api/posts?where[_status][equals]=published&limit=12&locale=en&depth=1
GET /api/categories?where[slug][equals]=projects&locale=fa
GET /api/menus?where[slug][equals]=header&depth=2&locale=fa
GET /api/header?locale=fa&depth=1
GET /api/footer?locale=fa&depth=1
```

The CMS adds `_status: published` to public reads; still state `where[_status][equals]=published`
when a site key is in play, because a key may read drafts. A `where` from the client may
narrow a public read, never widen it.

### 4.3 Bindings

Read `themeRuntime.bindings.<key>.id` and fetch that document by id, in the request locale,
with `fallbackLocale: false`. A binding is the customer's content choice; the route is
yours. If the bound document has no translation in the active locale, render the missing
state — do not substitute another page by slug.

When a slot is unbound, a first-run hint may look up a page whose slug equals the slot key.
That hint applies **only** when the binding is null/absent.

### 4.4 Forms

```http
POST /api/form-submissions
Content-Type: application/json

{ "form": "<formId>", "submissionData": [
  { "field": "name", "value": "علی" },
  { "field": "email", "value": "ali@example.com" }
] }
```

The CMS derives `site` from the form document; a `site` in the body is ignored. Show a real
confirmation only after a 2xx. On a validation error, keep the form open and render field
errors. Never invent a “sent” state.

### 4.5 Search

```http
GET /api/search?where[or][0][title][like]=قهوه&limit=10&locale=fa
GET /api/search?where[or][0][title][like]=coffee&limit=10&locale=en
```

Each result carries `{ title, slug, doc: { relationTo: 'posts', value } }`. Fetch the
referenced posts by id (or use `depth`) and filter to published rows. An empty query renders
an empty state, not the whole index.

### 4.6 Redirects

Before returning 404, read the tenant's `redirects` rows server-side, normalize the incoming
path (leading `/`, no query/hash, no trailing slash except `/`), and return a **308** to a
resolved reference or custom URL. Follow exactly one hop; ignore a self-rule; preserve the
incoming query when the target has none.

---

## 5. Happy path

1. Visitor opens `https://acme.example/`. The theme asks the CMS for `/api/site` with the
   site key, gets `status: active`, `defaultLocale: fa`, the `home` binding and the resolved
   settings.
2. It fetches the bound home page by id, renders its `layout` blocks, and uses the header,
   footer and menus from the CMS.
3. Navigation to `/about` fetches the bound `about` page; an unbound slot falls back to a
   page with slug `about` only for the first run.
4. `/blog` lists published posts, `/blog/<slug>` renders one, with canonical/hreflang and
   OG metadata.
5. `/contact` renders the form; a submission returns 2xx and a confirmation. The customer
   sees the entry in the CMS.
6. A published content change triggers the CMS renderer webhook; `/api/revalidate` verifies
   the raw-body HMAC and purges the affected paths/tags. A timer expires the cache even if
   a notice is lost.

---

## 6. Failures, empty and draft states

| Situation | Expected behaviour |
| --- | --- |
| Unknown host | 404; never another tenant's content |
| Site suspended/archived | Holding page, `200` + `noindex` (the CMS does this; a theme must too if it owns the domain) |
| Missing optional content (no posts/projects) | Empty state with CMS copy, no fake items |
| Unbound required slot | Readiness warning in the CMS; theme renders a documented empty state |
| Bound document is draft | Published read 404s; preview token required |
| Locale not served | 404, not a fallback that duplicates the home page |
| CMS unreachable | Serve the last good cached page; do not 500 the whole site |
| Form validation error | Field errors, no success message |
| Invalid/expired preview secret | 404/401, never a draft leak |
| Block type the theme does not render | Skip with a development warning; never crash the page |

---

## 7. Manifest and dataset

The reference manifest declares:

```json
{
  "key": "arch2-neutral",
  "contractVersion": 1,
  "siteTypes": ["portfolio"],
  "locales": ["fa", "en"],
  "proxiesApi": true,
  "capabilities": { "blog": true, "contactForm": true, "education": true, "projects": true, "search": true },
  "contentSlots": [
    { "key": "home", "type": "page", "required": false },
    { "key": "about", "type": "page", "required": false },
    { "key": "contact", "type": "page", "required": false },
    { "key": "projectsCategory", "type": "category", "required": false },
    { "key": "educationCategory", "type": "category", "required": false },
    { "key": "blogCategory", "type": "category", "required": false },
    { "key": "contactForm", "type": "form", "required": false }
  ],
  "showcase": { "dataset": "architecture" }
}
```

`architecture` is a `portfolio` dataset with `fa`/`en`, a home/about/contact page, category
bindings and a contact form. A `business` theme chooses the `business` dataset instead; do
not declare a dataset whose site type or locales the theme does not support. See
[manifest-and-settings.md](./manifest-and-settings.md) and [showcases.md](./showcases.md).

---

## 8. Tests

- Manifest parses; `siteTypes`, `locales`, slot types and showcase dataset agree.
- Descriptor fixture: `fa` and `en`, missing optional collections, suspended site.
- Routes: home, page, post list/detail, category, search, contact, 404, `/en/...`.
- Bindings: bound by id, unbound fallback, missing translation, deleted target.
- Forms: valid submission, validation error, network error.
- Draft: no preview token → 404; valid preview token → draft content; invalid secret → 404.
- Redirect: one hop, self-rule ignored, query preserved, cross-tenant row absent.
- Formatting: Shamsi dates, Persian digits, currency unit, no raw numbers.
- Accessibility: keyboard menu, focus, form labels, reduced motion, 200% zoom.
- Docker smoke: `/`, one asset, `/api/site` (or the theme's cached descriptor) and
  `/api/health`.

---

## 9. Definition of done

- [ ] `npm run verify` (manifest → typecheck → lint → tests → build) is green.
- [ ] The theme runs from a clean clone with the documented commands and no secrets.
- [ ] Home, one page, one post (if enabled), contact and 404 work in `fa` and `en`.
- [ ] Published/preview behavior and cross-tenant isolation are tested, not assumed.
- [ ] Manifest and dataset validate; a preview deployment renders from the CMS.
- [ ] Docker image is non-root, healthy and serves a rendered route + asset.
- [ ] CI passes on the PR without secrets and publishes/registers only on the default branch.
- [ ] The theme README states its minimum CMS contract and how to configure preview.
- [ ] A customer can change the bound content and see it without a code deploy.
