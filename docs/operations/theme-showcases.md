# Theme showcases — automatic public demos

A registered theme can publish one public demo at a stable address:

```
https://<theme-key>.demo.bizamiz.ir
```

The demo is **platform-owned**. It creates no tenant `sites` row, holds no site API
key, receipt secret, POS/Woo connection, customer cookie, webhook or billing record.
Everything it renders comes from a versioned `showcase-datasets` revision.

## 1. Declare the dataset

In `eshobe.theme.json`:

```json
{
  "showcase": { "dataset": "cafe-menu" }
}
```

The key is an explicit selector, not a guess from `siteTypes`: a theme may support
`store`, `business` and `portfolio`, but only one dataset is its demo. The CMS refuses
a sync when:

- the key has no **active** `showcase-datasets` revision;
- the dataset's `siteType` is not in the manifest's `siteTypes`;
- the dataset is missing a locale the manifest serves; or
- a `required` content slot has no binding in the dataset, or a binding's type differs
  from the slot's declared type.

The field is read-only on the package row. The repo is the source of truth.

## 2. Dataset shape

Datasets live in the CMS repo:

```
showcase-datasets/<key>/v<version>/dataset.json
showcase-datasets/<key>/v<version>/media/<file>
```

`dataset.json` is Payload-shaped, localized arrays per collection, plus:

| Field | Meaning |
|---|---|
| `siteType` | `business`, `portfolio` or `store`; must be one the theme supports |
| `locales`, `defaultLocale` | languages the demo serves; must cover the theme's locales |
| `currency` | `IRT`, `IRR`, `USD` or `EUR` |
| `bindings` | slot → `{ type, id }`; the same ids the theme reads from `themeRuntime.bindings` |
| `collections` | `pages`, `posts`, `products`, `categories`, `menus`, `header`, `footer`, `forms`, … keyed by locale |
| `media` | filename → `{ mimeType, width, height, alt: { fa, en } }` |
| `verifyPaths` | routes the candidate must answer 200 on before cutover |

A revision is immutable. Bumping content means a new `v<N>` directory; the seeder
activates the highest version and retires the previous one. Themes in the same
category (e.g. Coffee Poster and Daneh Coffee) always resolve the same active
revision.

Seed on boot (`SHOWCASE_SEED_ON_BOOT=false` to disable) or explicitly:

```bash
pnpm seed:showcase
```

The seed is idempotent by `(key, version)` and checksum; rerunning after a partial
failure repairs the missing rows.

## 3. Runtime the theme talks to

The showcase deployment receives:

```
ESHOBE_CMS_URL=https://cms.bizamiz.ir
ESHOBE_SITE_ID=showcase:<showcase-id>
ESHOBE_SITE_DOMAIN=<theme-key>.demo.bizamiz.ir
ESHOBE_PUBLIC_ORIGIN=https://<theme-key>.demo.bizamiz.ir
ESHOBE_SHOWCASE=true
ESHOBE_SHOWCASE_DATASET=<dataset-key>
ESHOBE_API_KEY=eshobe_showcase_<id>_<dataset>_<signature>
```

The token is **not** a tenant key. The CMS proxy validates the signature and rewrites
`/api/*` to the read-only showcase runtime, which serves the Theme API reads:
`/api/site`, pages/posts/products/categories/taxonomies/menus/header/footer/forms,
`/api/slot/:key`, and `/api/media/file/*`. Writes (checkout, payments, reservations,
form submissions, orders) answer `403 showcase-read-only`. Responses carry
`X-Robots-Tag: noindex` and `X-Eshobe-Dataset-Revision`.

`ESHOBE_SITE_ID` is synthetic (`showcase:<id>`); a theme that verifies it against the
descriptor (Coffee Poster does) works unchanged.

Themes must, when `ESHOBE_SHOWCASE=true`:

- show a «نسخه نمایشی» badge;
- hide/disable checkout, order, payment and form submission controls;
- send `noindex` and serve an empty/closed sitemap and robots.

## 4. Deployment and cutover

`theme-showcases` holds one row per package: hostname, desired/live commit, artifact
and dataset revision, status, error and two Coolify application slots.

**Placement rule:** every showcase application lives in the **customer sites** project
(`tidxrlxroj1raimtgml3farc`) in its dedicated **`showcase`** environment
(`4yozgjdfapxxcosonraaoeoc`) — never in a customer site's `production` environment.
The deploy target's legacy `previewProjectUuid` / `previewEnvironmentName` fields point
there, and `showcasePlacementProblem` refuses a reconciliation that would create or
re-point an app anywhere else. Existing showcase apps were moved there on 2026-12-09.

1. A package sync or a ready artifact stages `desired*` and queues reconcilation.
2. The candidate is built in the **idle** slot on
   `candidate-<theme-key>.demo.bizamiz.ir`.
3. The CMS verifies the candidate homepage, `verifyPaths` and one media file.
4. Only then is the public hostname moved to the candidate, the candidate restarted,
   and the public routes re-verified.
5. On success the old slot is stopped (never deleted) and becomes the rollback. On
   failure the public hostname is returned to the old slot and the row records the
   failure.

Registry themes always deploy `repository@sha256:<digest>`; Git-build themes deploy the
exact synced commit. A package archive stops both slots and releases the hostname.

Operators see preparation status, the copyable URL and «مشاهده دمو» on the package
screen and on the showcase row.

## 5. Media and routing notes

- Dataset media is **product content**: `showcase-datasets/**/media/` is force-included
  in git and Docker (the repository ignores `media/` for customer uploads). If an
  image is missing, the runtime answers 404 and the candidate gate refuses cutover.
- The hand-managed `cms-site-api` router in `routes.yml` excludes
  `*.theme.*` **and `*.demo.*`** hosts. Without the demo exclusion, `/api/site` on a
  demo host is routed to the CMS with the demo `Host` and answers `unknown-host`; the
  theme then silently falls back to its bundled demo data.
- `verifyPaths` must be theme-neutral. The shared `cafe-menu` dataset uses `/`,
  `/menu` and `/en`; both café themes support those. A path one theme does not have
  fails the shared candidate even when the other theme is fine.

## 6. DNS and TLS

`*.demo.bizamiz.ir` points at the Coolify proxy (45.94.213.43). Each application gets
its own certificate through Coolify's `letsencrypt` DNS-01 resolver; no wildcard
certificate is required. The public hostname is never changed when a theme updates.

## 7. CI

Theme CI must reject a manifest without `showcase.dataset`, an unknown key, or a
dataset site type the theme does not support. The CMS validates content, locale and
slot bindings at sync; the theme CI validates the declaration itself.

Starter check (the pilot repos use the same allowlist):

```js
const DATASETS = {
  'cafe-menu': 'store',
  architecture: 'portfolio',
  retail: 'store',
  portfolio: 'portfolio',
  business: 'business',
}
const showcase = manifest.showcase
if (!showcase || typeof showcase !== 'object') fail('showcase.dataset is required')
const key = showcase.dataset
const expectedType = DATASETS[key]
if (!expectedType) fail(`unknown showcase.dataset: ${key}`)
if (!manifest.siteTypes?.includes(expectedType)) {
  fail(`showcase.dataset ${key} requires siteTypes to include ${expectedType}`)
}
```

Add the same declaration to every new theme before its first release: a package with
no dataset gets no automatic demo.
