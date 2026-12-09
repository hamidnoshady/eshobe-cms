# Theme manifest and settings standard

**Contract version 1.** This page is the canonical reference for `eshobe.theme.json` and for
the tenant-editable settings a theme declares. It is written against the live parser:

- `src/lib/deploy/manifest.ts` — manifest schema, allowlists, validation and runtime-setting resolution.
- `src/lib/deploy/theme-settings.ts` — setting categories, responsive px schema and CSS emitter.
- `src/deploy/admin/ThemeSettingsRuntimePanel.tsx` — the CMS-owned settings UI.
- `src/endpoints/siteDescriptor.ts` — the resolved values a theme receives.

A theme repository is untrusted input. The CMS **refuses** rather than coerces: unknown
keys, out-of-range values, protected platform variables and unsupported contract versions
reject the sync and keep the previous valid manifest. Treat the tables below as the
allowlist, not as suggestions.

Related pages: [CMS API](./cms-api.md) · [showcases](./showcases.md) · [Docker and CI](./docker-and-ci.md) ·
[theme deployment operations](../operations/theme-deployments.md).

---

## 1. What the manifest is — and is not

The manifest describes the **program**: identity, compatible site types and locales, build
and port, health path, environment variables, registry strategy, tenant settings, content
slots and the demo dataset. It does **not** own:

- a live site's content, menus or products;
- a live site's design tokens (`theme-packages.designDefaults` is copied only on first
  adoption of a different theme or an explicit operator reset);
- secrets. A manifest declares an environment variable's *shape*; it never carries the value.

`contractVersion` is enforced in the parser. A theme declaring a newer contract than the
deployment implements is refused at registration — the cheapest possible moment.

---

## 2. Manifest location, sync and refusal behaviour

Commit `eshobe.theme.json` at the repository root. The CMS reads it during a manual sync
and a GitHub push webhook sync. On failure it records `syncError` and keeps the previous
valid manifest, commit and design defaults. A webhook sync only marks update availability —
it never deploys production.

The same parser runs in the collection hook, the endpoint and the deploy job, and the unit
spec parses without a database. A manifest over 64 KiB is rejected.

---

## 3. Complete example

```json
{
  "contractVersion": 1,
  "key": "my-theme",
  "name": "My Theme",
  "nameFa": "پوستهٔ من",
  "siteTypes": ["business", "portfolio"],
  "locales": ["fa", "en"],
  "proxiesApi": true,
  "capabilities": { "search": true, "contactForm": true },
  "design": {
    "primary": "#0f766e",
    "accent": "#f59e0b",
    "background": "#ffffff",
    "foreground": "#0a0a0a",
    "radius": "md",
    "lineHeight": 1.8
  },
  "deployment": {
    "strategy": "registry_image",
    "registryProvider": "ghcr",
    "registryImageRepository": "ghcr.io/owner/my-theme",
    "registryVisibility": "public"
  },
  "build": {
    "buildPack": "dockerfile",
    "baseDirectory": "/",
    "dockerfileLocation": "Dockerfile",
    "installCommand": null,
    "buildCommand": null,
    "startCommand": null,
    "publishDirectory": null,
    "port": 3000,
    "healthCheckPath": "/api/health",
    "isStatic": false
  },
  "env": [
    {
      "key": "EXAMPLE_PUBLIC_KEY",
      "source": "tenant",
      "required": false,
      "secret": false,
      "labelFa": "کلید عمومی نمونه",
      "help": "یک مقدار اختیاری که مشتری در تنظیمات پوسته وارد می‌کند."
    }
  ],
  "settings": {
    "titleSize": {
      "type": "responsiveFontSize",
      "group": "design",
      "category": "typography",
      "section": "headings",
      "labelFa": "اندازه عنوان",
      "labelEn": "Title size",
      "unit": "px",
      "default": { "desktop": 42, "tablet": 34, "mobile": 28 },
      "min": 14,
      "max": 80,
      "step": 1,
      "locales": ["fa", "en"]
    }
  },
  "contentSlots": [
    { "key": "home", "type": "page", "required": true, "labelFa": "صفحه اصلی" }
  ],
  "showcase": { "dataset": "architecture" }
}
```

---

A deployable Theme is one `theme-packages` row in the CMS. The UI calls it **Theme / پوسته**;
the internal slug remains `theme-packages` for database/API compatibility. A Theme owns the
GitHub source, manifest, design defaults, build/registry contract, runtime schemas and the
versions/artifacts built from it. It does **not** own a live site's custom design tokens:
`theme-packages.designDefaults` is copied into the site's `theme` document only when the site
first adopts a different Theme after a successful production health check, or when an operator
explicitly chooses **Apply theme defaults**.

## 4. Connection patterns and environment sources

### A. Same-domain production renderer

```text
https://shop.example.com
```

The browser calls CMS-owned paths on the same origin:

```text
/api/site
/api/pages
/api/posts
/api/products
/api/checkout
/api/payments/methods
/api/media/file/*
```

In legacy `edge` mode, Caddy keeps `/api/*` on the CMS and proxies page traffic to the theme.
In Coolify-first `direct` mode the customer DNS points at the theme container, so the theme
must proxy the CMS-owned `/api/*` paths back to `ESHOBE_CMS_URL` and preserve the original
`Host` header. That promise is the manifest flag `proxiesApi: true`; production `direct`
deploys are refused without it. Theme-owned routes such as HTML pages, assets, `/api/health`,
and `/api/revalidate` stay in the theme app.

### B. Server-side CMS access with a Site API key

A managed deployment receives these platform variables (the theme cannot override them):

```text
ESHOBE_CMS_URL
ESHOBE_API_KEY
ESHOBE_SITE_ID
ESHOBE_SITE_DOMAIN
ESHOBE_DEFAULT_LOCALE
ESHOBE_LOCALES
ESHOBE_SITE_TYPE
ESHOBE_CURRENCY
ESHOBE_PUBLIC_ORIGIN
ESHOBE_REVALIDATE_SECRET
ESHOBE_CONTRACT_VERSION
```

Server code may call:

```http
GET ${ESHOBE_CMS_URL}/api/site
Authorization: Bearer ${ESHOBE_API_KEY}
```

Tenant identity comes from **Host** or from **`Authorization: Bearer <site key>`**. It never
comes from `?site=`, a public body `siteId`, or a tenant query parameter. Public host-resolved
`GET /api/site` never returns internal package IDs, Coolify UUIDs, server UUIDs, deployment
secrets, registry credentials, site API keys, revalidation secrets, tenant secret values or
ciphertext.

### C. Deployment hostname

A theme deployment has its own Theme Binding and Coolify application, usually on a wildcard
hostname such as:

```text
https://<site>-<theme>.sites.example.com
```

The CMS health-checks that hostname before moving the customer's domain to the application.
For a `direct` deployment `ESHOBE_PUBLIC_ORIGIN` is the customer's canonical domain; a theme
must not assume the application hostname will remain the public origin. A failed deployment
leaves the previous release and the live site untouched.

## 5. Public and private GitHub repositories

Public repositories are read via `raw.githubusercontent.com` without private credentials.
Private repositories use the platform's `GITHUB_THEME_TOKEN` integration. Tokens stay in the
CMS/Coolify control plane; they are never exposed to tenants, theme containers, manifests,
logs or deployment history. Repository names are parsed as GitHub `owner/name` only, and refs
are validated before they are used.

## 6. Manifest fields

| Field | Type | Required | Default | Allowed values / validation | Security meaning and runtime effect |
|---|---|---:|---|---|---|
| `contractVersion` | integer | yes | — | `>=1` and `<=` platform `contractVersion` | Refuses themes written for a newer public renderer contract. Optional fields such as `design` do **not** bump v1. |
| `key` | string | no | slugified `name` | ASCII slug produced by the parser | Public theme identity (`themeRuntime.theme.key`). Use a stable explicit key; changing it creates a new identity. |
| `name` | string | yes | — | non-empty | Operator/customer display name. |
| `nameFa` | string/null | no | `null` | non-empty string if present | Persian display name. |
| `siteTypes` | array | no | `business`, `portfolio`, `store` | only `business`, `portfolio`, `store`; non-empty if supplied | Deploy-time compatibility. The package row may narrow this further. |
| `locales` | string[] | no | `["fa"]` | non-empty strings | Theme UI locale support metadata. The site still decides its served locales. |
| `previewUrl` | string/null | no | `null` | HTTPS only | Catalogue/demo link. Parser also accepts legacy `preview`. |
| `proxiesApi` | boolean | no | `false` | boolean only | Required for Coolify-first direct production because `/api/*` hits the theme container. |
| `capabilities` | object | no | `{}` | `Record<string, boolean>`; non-true values become `false` | Metadata for filtering/reporting; not an execution surface. |
| `design` | object | no | `{}` | keys exactly `primary`, `accent`, `background`, `foreground`, `radius`, `lineHeight` | Optional design defaults copied on adoption/reset only. Unknown keys reject the manifest. |
| `deployment` | object | no | omitted | see below; unknown deployment keys reject | GHCR/registry strategy synced into the theme package on manifest sync. |
| `build` | object | no | `{}` | see below; unknown build keys reject | Instructions projected to Coolify. Treat as untrusted repository input. |
| `env` | array | no | `[]` | max 50 entries; see below | Deployment environment declarations. Values are never taken from the manifest. |
| `settings` | object | no | `{}` | max 50 entries; see below. Types: `boolean`, `text`, `number`, `select`, `responsiveFontSize`. Returned through `GET /api/site`; no rebuild needed. |
| `contentSlots` | array | no | `[]` | max 50 entries; see below | Tenant-scoped content binding schema. |

### `design`

| Key | Type | Required | Default | Allowed values | Runtime effect |
|---|---|---:|---|---|---|
| `primary`, `accent`, `background`, `foreground` | string | no | omitted | hex color accepted by the site theme schema (`#rgb` or `#rrggbb`) | Copied into `theme` only on first successful different-theme production adoption or explicit reset. |
| `radius` | string | no | omitted | `none`, `sm`, `md`, `lg` | Same as site `theme.radius`. |
| `lineHeight` | number | no | omitted | `1.4` through `2.4` | Same as site `theme.lineHeight`. |

Changing `design` in GitHub and syncing the Theme does not repaint existing sites.

### `build`

Current build packs are exactly:

```text
nixpacks
dockerfile
static
dockercompose
```

| Key | Type | Required | Default | Validation / effect |
|---|---|---:|---|---|
| `buildPack` | string | no | `nixpacks` | One of the build packs above. Legacy `pack` is accepted for old manifests. |
| `baseDirectory` | string | no | `/` | Safe path only, no `..`; must start with `/`. |
| `dockerfileLocation` | string/null | no | `null` | Optional safe path for `dockerfile`; <= 500 chars, no control characters or `..`. |
| `installCommand` | string/null | no | `null` | Passed to Coolify only after validation: a single package-manager/framework command (`pnpm`, `npm`, `yarn`, `bun`, `node`, `npx`, `next`, `vite`, `astro`, `nuxt`, `remix`, `gatsby`, `serve`) with simple arguments. Shell operators, quotes, pipes, redirects and control characters are rejected. |
| `buildCommand` | string/null | no | `null` | Same. `null` means let the build pack decide. |
| `startCommand` | string/null | no | `null` | Same. |
| `publishDirectory` | string/null | no | `null` | Static output directory; safe path only. |
| `port` | number/string | no | `3000` | Integer 1–65535. |
| `healthCheckPath` | string/null | no | `null` | Safe path; must start with `/` when present. Coolify's container health check curls it from inside the container against `127.0.0.1:<port>` — IPv4 loopback on purpose (`localhost` resolves to `::1` on IPv6-first images and the check refuses to connect), so the server must answer on IPv4. |
| `isStatic` | boolean | no | `true` only when `buildPack`/legacy `pack` is `static`, else `false` | Coolify static flag. |

Unknown build keys (for example `build.command`) are rejected instead of ignored because they
are execution-adjacent input from an untrusted repository.

### `deployment`

Optional. When present, manifest sync copies these fields onto the theme package row so
deployments use immutable GHCR digests instead of Coolify source builds.

| Key | Type | Required | Validation |
|---|---|---:|---|
| `strategy` | string | yes | `coolify_build` or `registry_image` |
| `registryProvider` | string | yes when `strategy` is `registry_image` | `ghcr` |
| `registryImageRepository` | string | yes when `strategy` is `registry_image` | `ghcr.io/owner/image` |
| `registryVisibility` | string | no | `public` (default) or `private` |

### `env`

Each entry declares one environment variable shape:

| Key | Type | Required | Default | Meaning |
|---|---|---:|---|---|
| `key` | string | yes | — | `/^[A-Z][A-Z0-9_]{0,63}$/`; duplicates rejected. |
| `source` | `platform`/`tenant` | no | `tenant` | Who supplies the value. |
| `required` | boolean | no | `false` | Required tenant value before deploy. |
| `secret` | boolean | no | `false` | Tenant value is encrypted and write-only. |
| `labelFa` | string/null | no | `null` | Persian form label. |
| `help` | string/null | no | `null` | Help text. |

`platform` values are controlled by CMS. `tenant` values are supplied through **Site → Theme
Settings** and validated against the manifest. A theme cannot make a protected platform key a
tenant question. Current protected `PLATFORM_ENV_KEYS` are:

```text
ESHOBE_CMS_URL
ESHOBE_SITE_DOMAIN
ESHOBE_SITE_ID
ESHOBE_API_KEY
ESHOBE_DEFAULT_LOCALE
ESHOBE_LOCALES
ESHOBE_SITE_TYPE
ESHOBE_CURRENCY
ESHOBE_REVALIDATE_SECRET
ESHOBE_CONTRACT_VERSION
ESHOBE_PUBLIC_ORIGIN
```

Secret lifecycle:

```text
Theme declares requirement
→ customer enters value in Site Theme Settings
→ CMS encrypts value at rest
→ deploy job decrypts only while creating/updating the Coolify environment
→ secret is never returned by API, admin reads, logs, deployment history or errors
```

Tenant values are limited to 2048 characters. Platform values are written **after** tenant
values in the Coolify environment so protected keys cannot be shadowed even if a future bug
relaxes validation.

### Runtime `settings`

Runtime settings are not environment variables. They are safe presentation/runtime choices that
can change without rebuilding the container and are returned under `GET /api/site` →
`themeRuntime.settings` after validation. `themeRuntime.settingsVersion` is the version of that
emitted shape (`1` today); it is additive, so a theme that ignores a newer key still works.

`settings` is an object whose keys match `/^[a-z][A-Za-z0-9]{0,63}$/`. Each value supports:

| Key | Type | Required | Meaning |
|---|---|---:|---|
| `type` | string | yes | `boolean`, `text`, `number`, `select`, or `responsiveFontSize`. |
| `default` | boolean/number/string/object | no | Must match `type`; for `select`, one of the option values; for `responsiveFontSize`, a `{ desktop, tablet?, mobile? }` object in px (see below). |
| `min`, `max` | number | no | Enforced for `number` values, and required bounds for `responsiveFontSize`. |
| `step` | number | no | `1` | `responsiveFontSize` increment (0.5–50). |
| `unit` | string | no | `px` | `responsiveFontSize` only; `px` is the only accepted value. |
| `options` | array | required for `select` | 1–50 options, each `{ value, labelFa?, labelEn? }`, value <= 100 chars. Not valid for `responsiveFontSize`. |
| `group` | `design`/`general` | no | `general` (or `design` for `responsiveFontSize`) | Where the customer edits it. `design` (typography, layout, motion, colours) appears inside **طراحی سایت** beside the design tokens; `general` (map provider, coordinates, anything that is not how the site looks) appears on the top-level **تنظیمات پوسته** page. |
| `category` | string | no | `typography`, `colors`, `layout`, `navigation`, `motion`, `advanced` | Admin grouping. An unknown value rejects the manifest. Omitted: inferred deterministically from the key (or `typography` for `responsiveFontSize`). |
| `section` | string | no | `general` | Optional sub-group inside a category: `/^[a-z][a-zA-Z0-9-]{0,31}$/`. |
| `advanced` | boolean | no | `false` | Display hint for the compact admin; validation is unchanged. |
| `labelFa`, `labelEn` | string/null | no | Form labels. |
| `help` | string/null | no | Help text. |

Stored values are validated before save and again before returning through `/api/site`; unknown
or incorrectly typed settings are rejected.

### Responsive typography: `type: "responsiveFontSize"`

One entry describes one semantic role (page title, body copy, menu label). It is **not** three
settings, and it counts once against the 50-entry cap.

```json
{
  "settings": {
    "titleSize": {
      "type": "responsiveFontSize",
      "group": "design",
      "category": "typography",
      "section": "headings",
      "labelFa": "اندازه عنوان صفحه",
      "labelEn": "Page title size",
      "unit": "px",
      "default": { "desktop": 42, "tablet": 34, "mobile": 28 },
      "min": 14,
      "max": 80,
      "step": 1,
      "locales": ["fa", "en"]
    }
  }
}
```

Rules the parser enforces:

- `default.desktop` is required; `tablet`/`mobile` may be omitted and inherit. Every value is a
  finite number in `[min, max]` and on the `step` grid.
- `locales` is an optional subset of `fa`/`en`; a locale override the setting did not declare is
  rejected. A site that does not serve that locale never sees the tab.
- Any unknown key inside `default` or `locales` rejects the manifest. Strings such as `"42px"`,
  arrays and CSS are never accepted, which is what keeps a value out of a CSS custom property it
  does not belong in.

Stored overrides (`site-theme-settings.runtimeSettings[key]`) keep only explicit choices:

```json
{ "desktop": 48, "locales": { "fa": { "tablet": 30 } } }
```

Resolution precedence — applied by the CMS, not by the theme:

```text
explicit locale + device
→ inherited locale + device (desktop → tablet → mobile)
→ explicit base device
→ inherited base device
→ manifest default
```

`GET /api/site` emits the **resolved** numbers, so a theme writes CSS directly:

```json
{
  "themeRuntime": {
    "settingsVersion": 1,
    "settings": {
      "titleSize": {
        "desktop": 48,
        "tablet": 48,
        "mobile": 48,
        "unit": "px",
        "locales": { "fa": { "desktop": 48, "tablet": 30, "mobile": 30 } }
      }
    }
  }
}
```

`locales` appears only for languages the customer actually overrode. Representative breakpoints
are desktop `>= 1024px`, tablet `768–1023px`, mobile `< 768px`; they are CSS ranges, not
user-agent detection.

A theme applies the numbers with the same three ranges. The reference emitter used by the CMS
contract tests (and safe to copy) is `responsiveFontSizeCss` in
`src/lib/deploy/theme-settings.ts`; its output is:

```css
.page-title { font-size: 48px; }
@media (max-width: 1023px) {
  .page-title { font-size: 48px; }
}
@media (max-width: 767px) {
  .page-title { font-size: 48px; }
}
:root[lang="fa"] .page-title { font-size: 48px; }
/* …locale rules only when that language differs */
```

Every interpolated value is a validated number and every locale is allowlisted, so a stored
setting can never become a CSS declaration. Use a semantic selector per role; do not patch
individual elements inline.

### Legacy percent values

Themes written before this extension declare `number` sizes on a percent scale where `100`
means the original fluid design. **The CMS never reinterprets those values as px.** A stored
scalar under a key that is now `responsiveFontSize` is moved to
`site-theme-settings.legacyRuntimeSettings`, listed in `runtimeSettingsMeta`, and excluded from
the public descriptor; the role falls back to the manifest default until the customer saves an
explicit px value. Legacy values are preserved across theme changes, and saving a value for the
same key is the explicit opt-in that clears the preserved copy. See
[§7 of this page](#7-settings-authoring-standard).

Themes implement presentation behaviour (for example a home-page logo intro); the CMS only
declares the schema, validates tenant overrides, and exposes merged values on
`themeRuntime.settings`.

Example (Graphite home intro — animation logic lives in the theme repository):

```json
{
  "settings": {
    "introAnimation": {
      "type": "boolean",
      "default": true,
      "labelEn": "Home logo intro animation",
      "labelFa": "انیمیشن لوگوی صفحه اول"
    },
    "introDuration": {
      "type": "number",
      "default": 7000,
      "min": 0,
      "max": 20000,
      "labelEn": "Intro duration in milliseconds",
      "labelFa": "مدت انیمیشن به میلی‌ثانیه"
    }
  }
}
```

### `showcase` — automatic public demo

```json
"showcase": { "dataset": "cafe-menu" }
```

Optional for themes registered before this contract; required for every new theme.
`dataset` is one key from the platform-owned `showcase-datasets` catalogue. The CMS
validates at sync that the dataset is active, its `siteType` is in `siteTypes`, it
covers every declared locale, and every required `contentSlots` entry has a binding of
the same type. A theme without a valid declaration gets no automatic demo.

The deployed demo receives a signed `eshobe_showcase_…` token instead of a site key;
the CMS rewrites its `/api/*` reads to a read-only runtime and rejects every write.
Themes must show «نسخه نمایشی» and `noindex` when `ESHOBE_SHOWCASE=true`. Full
contract: [`showcases.md`](./showcases.md).

### `contentSlots`

`contentSlots` is an array of content binding declarations. Supported types are exactly:

```text
page
post
category
form
media
```

Each slot has `{ key, type, required?, labelFa?, labelEn?, help? }`; `key` uses the same
`/^[a-z][A-Za-z0-9]{0,63}$/` pattern and cannot repeat.

Flow:

```text
Theme declares slot
→ Site owner chooses content in Site Theme Settings
→ CMS validates the selected document belongs to the same site
→ CMS stores the binding
→ GET /api/site returns a resolved binding
→ Theme renders it
```

Example response:

```json
{
  "themeRuntime": {
    "theme": { "key": "graphite" },
    "settings": { "showSectionNumbers": true },
    "bindings": {
      "home": { "id": "...", "type": "page", "slug": "home", "title": "خانه" }
    }
  }
}
```

Cross-tenant binding IDs are refused and unresolved/deleted targets return `null` for that slot.

#### How a theme should consume bindings

A binding is the **customer's choice of content**; the URL it appears at is **the theme's**.
Keep the two separate and a customer can call their About page anything.

1. **Routes are the theme's.** A theme that has an "About" section serves it at a fixed path of
   its own choosing (`/about`). Never derive that path from the bound document's slug — a
   Persian site's page is called `درباره-ما`, and nav, sitemap and canonical URLs would all
   move when somebody renames it.
2. **Look the document up by `id`, not by slug.** `bindings.<key>.id` is stable; the slug is
   editable and localized. Read it with the request's `locale` and `fallbackLocale=false`. A
   bound document that has no translation in that locale is *missing* there (404 or an empty
   state) — do not substitute a different page that happens to share a slug.
3. **Slug is only a first-run hint.** With no binding saved (a freshly provisioned site
   before anybody opened «تنظیمات پوسته»), a theme may look for a document whose slug equals
   its section key. The hint applies **only when the slot is unbound** (`null`/absent), never
   as a second opinion next to a binding.
4. **One canonical URL per bound page.** When a visitor reaches a bound page through its own
   slug (a rich-text link, an old bookmark), redirect to the section route. Internal
   references in CMS navigation carry the document `id`, so match on that.
5. **Resolve in one place.** Routes, navigation, sitemap and structured data must all go
   through the same lookup, or a menu item points at a page the route will not render.

The Graphite theme is the reference: `src/lib/theme/sections.ts` (rules, pure) and
`src/lib/cms.ts` (`getSectionPage`, `getHomePage`, `getSectionCategories`).

The operator console's **«آمادگی پوسته»** checklist (`GET …/deployment/readiness`) reports
required slots that are unbound, bound documents that are drafts or deleted, and bound pages
missing a served locale — the three ways a correct deploy still renders an empty page.

---

## 7. Settings authoring standard

These rules are extracted from the November 2026 settings standard (now archived in
[`docs/history/theme-settings-standard-2026-11.md`](../history/theme-settings-standard-2026-11.md);
GitHub #209–#212 are the implementation record). They are current rules, not history:

### Ownership

- **CMS owns** field rendering, validation, persistence, authorization, migrations and the
  preview UX. A theme may not ship its own tenant-facing settings form.
- **The theme owns** the declarative schema, defaults, semantic typography roles, CSS token
  resolver, font assets/licensing and responsive application. Theme-specific choices live
  in the manifest, never in a CMS special case.
- **Site data wins.** Scope by site + installed package; redeploy, upgrade and rollback must
  not reset saved settings or apply new design defaults unless explicitly requested.

### Placement (one click from the sidebar)

- `group: "design"` → **طراحی سایت / Site Design**, beside the site's design tokens.
- `group: "general"` → the top-level **تنظیمات پوسته / Theme Settings** page.
- Never bury a setting in a document tab, a menu or a hidden page. Saving one group must
  not reset the other; the save path merges.
- Use the categories `typography`, `colors`, `layout`, `navigation`, `motion`, `advanced`
  and an optional `section` sub-group. Mark rarely used fields `advanced: true` rather than
  removing them from validation.

### Controls and data

- Prefer Payload-native controls and real numeric inputs with `min`/`max`/`step`. Always
  show units and limits; a slider is optional, never the only input.
- Support Reset field / Reset section / Restore theme defaults without touching other
  sections or overwriting stored values implicitly.
- Secrets stay write-only and separate from public design values.
- Preserve Persian RTL and English LTR labels, keyboard access, contrast, focus and help
  copy. Distinguish *inherited* from *custom* responsive values and do not lose unsaved
  edits when switching device, locale or section.

### Responsive typography

- One manifest entry per semantic role (display, H1, H2, H3, lead, body, summary, UI,
  navigation, button, card title, menus, label, meta, caption), with independent
  desktop / tablet / mobile **px** values. Not three settings per breakpoint.
- Breakpoints match the theme's CSS: desktop `>= 1024px`, tablet `768–1023px`,
  mobile `< 768px`. Inheritance is desktop → tablet → mobile only when a value is omitted.
- Use semantic CSS tokens, not inline `font-size` patches. Never inject an unvalidated
  string into a custom property.
- **Never reinterpret a legacy percent `number` as px.** Values a new manifest no longer
  declares (or whose type changed) move verbatim to `legacyRuntimeSettings`, are listed in
  `runtimeSettingsMeta`, and are excluded from the descriptor. Saving a px value for that
  key is the explicit opt-in that clears the preserved copy. There is no automatic
  percent→px conversion.

### Acceptance contract

CMS side (delivered): official controls; categorized compact UI; independent device/locale
px; inherited-vs-custom state; scoped reset; legacy preservation; tenant/access/secret/
manifest/rollback/cache tests; `GET /api/site` exposes resolved values.

Theme side (per adopting theme): CSS at 375/768/1440 matches the saved values for headings,
menus, forms, cards and prose; E2E in Persian RTL and English LTR including accessibility
and reduced motion; a minimum supported CMS contract documented.

### Theme checklist before using a new setting type

1. Confirm the target CMS deployment implements it (`contractVersion` / the parser).
2. Declare the setting in the manifest with bounded `min`/`max` and a default.
3. Consume the resolved value from `GET /api/site` → `themeRuntime.settings`; do not fetch
   a second private endpoint.
4. Add a fixture/test for absent, default, overridden and legacy values.
5. Record the minimum CMS version in the theme README.
