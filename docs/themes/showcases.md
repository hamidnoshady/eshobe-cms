# Theme showcases — the public demo contract

A registered theme can publish one public demo at a stable address:

```text
https://<theme-key>.demo.bizamiz.ir
```

The demo is **platform-owned**. It creates no tenant `sites` row and holds no site API key,
receipt secret, POS/Woo connection, customer cookie, webhook or billing record. Everything it
renders comes from a versioned `showcase-datasets` revision in this repository.

The operator lifecycle (rows, Coolify slots, candidate build, cutover, rollback) is in
[../operations/theme-showcases.md](../operations/theme-showcases.md). This page is what a
theme author declares and verifies.

---

## 1. Declare the dataset

In `eshobe.theme.json`:

```json
{
  "showcase": { "dataset": "cafe-menu" }
}
```

`dataset` is an explicit selector, not a guess from `siteTypes`. The manifest may support
`store`, `business` and `portfolio` and still choose one demo. The CMS refuses a sync when:

- the key has no **active** `showcase-datasets` revision;
- the dataset's `siteType` is not in the manifest's `siteTypes`;
- the dataset is missing a locale the manifest serves;
- a `required` content slot has no binding, or a binding's type differs from the slot's type.

The field is read-only on the package row: the repository is the source of truth. A package
without a valid declaration gets no automatic demo, and the theme CI should fail the
manifest check.

---

## 2. Dataset catalogue

Datasets live at `showcase-datasets/<key>/v<version>/dataset.json` with `media/` beside them.

| Key | Version | Site type | Locales | `verifyPaths` | Suitable for |
| --- | --- | --- | --- | --- | --- |
| `architecture` | 1 | `portfolio` | fa, en | `/`, `/en`, `/about`, `/en/about`, `/contact`, `/projects`, `/projects/sea-house`, `/education/sketching-basics`, `/blog/daylight-first` | architecture/portfolio themes |
| `business` | 1 | `business` | fa, en | `/`, `/about`, `/en` | business/company themes |
| `portfolio` | 1 | `portfolio` | fa, en | `/`, `/about`, `/en` | general portfolio themes |
| `retail` | 1 | `store` | fa, en | `/`, `/about`, `/shop`, `/products/clay-vase` | retail themes |
| `cafe-menu` | **2** | `store` | fa, en | `/`, `/menu`, `/en` | café/menu themes |

The catalogue is code, not a suggestion: a new category gets a new immutable version. A
revision is never edited in place; the seeder activates the highest version and retires the
previous one.

### Dataset shape

`dataset.json` is Payload-shaped, localized arrays per collection, plus:

| Field | Meaning |
| --- | --- |
| `siteType` | `business`, `portfolio` or `store`; must be one the theme supports |
| `locales`, `defaultLocale` | languages the demo serves; must cover the theme's locales |
| `currency` | `IRT`, `IRR`, `USD` or `EUR` |
| `bindings` | slot → `{ type, id }`; the ids the theme reads from `themeRuntime.bindings` |
| `collections` | `pages`, `posts`, `products`, `categories`, `menus`, `header`, `footer`, `forms`, … keyed by locale |
| `media` | filename → `{ mimeType, width, height, alt: { fa, en } }` |
| `verifyPaths` | routes the candidate must answer 200 on before cutover |

`verifyPaths` must be **theme-neutral across the category**. Both café pilots share
`cafe-menu`, so a path only one theme serves would fail the shared candidate. The retail
dataset is shared by retail themes; its `/shop` and `/products/<slug>` paths are part of the
contract, not a suggestion.

### Media

Dataset media is product content: `showcase-datasets/**/media/` is force-included in git and
Docker (the repository ignores `media/` for customer uploads). If an image is missing, the
runtime answers 404 and the candidate gate refuses cutover. Keep attribution in
`showcase-datasets/ATTRIBUTION.md`.

### Seeding

Seed on boot (`SHOWCASE_SEED_ON_BOOT=false` to disable) or explicitly:

```bash
pnpm seed:showcase
```

The seed is idempotent by `(key, version)` and checksum; rerunning after a partial failure
repairs missing rows. See [operations/theme-showcases.md](../operations/theme-showcases.md)
for the admin console and failure handling.

---

## 3. Runtime the theme receives

```text
ESHOBE_CMS_URL=https://cms.bizamiz.ir
ESHOBE_SITE_ID=showcase:<showcase-id>
ESHOBE_SITE_DOMAIN=<theme-key>.demo.bizamiz.ir
ESHOBE_PUBLIC_ORIGIN=https://<theme-key>.demo.bizamiz.ir
ESHOBE_SHOWCASE=true
ESHOBE_SHOWCASE_DATASET=<dataset-key>
ESHOBE_API_KEY=eshobe_showcase_<id>_<dataset>_<signature>
```

The token is **not** a tenant key. The CMS proxy validates the signature and rewrites
`/api/*` to the read-only showcase runtime, which serves the Theme API reads: `/api/site`,
pages/posts/products/categories/taxonomies/menus/header/footer/forms, `/api/slot/:key`, and
`/api/media/file/*`. Writes (checkout, payments, reservations, form submissions, orders)
answer `403 showcase-read-only`. Responses carry `X-Robots-Tag: noindex` and
`X-Eshobe-Dataset-Revision`.

`ESHOBE_SITE_ID` is synthetic (`showcase:<id>`); a theme that verifies it against the
descriptor works unchanged.

Themes must, when `ESHOBE_SHOWCASE=true`:

- show a «نسخه نمایشی» / demo badge;
- hide or disable checkout, order, payment and form submission controls;
- send `noindex` and serve an empty/closed sitemap and robots;
- never require a POS connection, receipt secret, API key or tenant settings.

The showcase deploy injects the platform environment only; a tenant-secret setting
(`ESHOBE_RECEIPT_SECRET`) is absent, so a theme must not crash without it.

---

## 4. Routing and caching

- `cms-site-api` in `/data/coolify/proxy/dynamic/routes.yml` excludes `*.theme.*` **and
  `*.demo.*`**. Without the demo exclusion, `/api/site` on a demo host reaches the CMS with
  the demo `Host` and answers `unknown-host`; the theme then silently falls back to bundled
  data. If a demo renders “too well” while its API is failing, check that exclusion first.
- `* .demo.bizamiz.ir` points at the Coolify proxy (45.94.213.43). Each application gets its
  own certificate through the `letsencrypt` DNS-01 resolver; no wildcard is required.
- The public hostname never changes when a theme updates. Only the artifact/dataset revision
  behind it moves.

---

## 5. Verify a demo

From a clean checkout of the theme, with the demo deployed:

```bash
# 1. The host answers and is marked noindex.
curl -sI https://<theme-key>.demo.bizamiz.ir/ | grep -i 'x-robots-tag\|x-eshobe-dataset-revision'

# 2. The descriptor is the showcase runtime, not a tenant.
curl -s https://<theme-key>.demo.bizamiz.ir/api/site | jq '{name,slug,status,blocks,themeRuntime:.themeRuntime.theme}'

# 3. Every dataset verifyPath renders.
curl -s -o /dev/null -w '%{http_code}\n' https://<theme-key>.demo.bizamiz.ir/
curl -s -o /dev/null -w '%{http_code}\n' https://<theme-key>.demo.bizamiz.ir/menu
curl -s -o /dev/null -w '%{http_code}\n' https://<theme-key>.demo.bizamiz.ir/en

# 4. A write is refused.
curl -s -o /dev/null -w '%{http_code}\n' -X POST \
  -H 'content-type: application/json' --data '{}' \
  https://<theme-key>.demo.bizamiz.ir/api/checkout

# 5. Media resolves.
curl -s -o /dev/null -w '%{http_code}\n' https://<theme-key>.demo.bizamiz.ir/api/media/file/<file>
```

Expected: `x-robots-tag: noindex`, a dataset revision header, 200 on every verify path, 403
on the write, 200 on the media file. Then in a browser: Persian RTL and English LTR, the demo
badge, hidden checkout/form controls, responsive layout at 375/768/1440, and no console
errors on a missing optional collection.

A demo is **not** verified by a health endpoint or a screenshot alone. The candidate gate
checks the homepage, every `verifyPaths` entry and one media file; the theme's own tests
cover the rest.

---

## 6. Demo safety

- No tenant `sites` row, API key, receipt secret, POS/Woo credential, webhook or billing
  record is created.
- Reads are isolated by the signed showcase token; a demo cannot read another demo or a
  tenant. Writes are refused at the runtime, not hidden in the UI only.
- The demo badge and `noindex` are required on every route, including error pages.
- Dataset media and copy are licensed for public demos; record attribution.
- A demo URL is public but not a checkout surface. Do not point a real PSP, a real phone
  number or a real address at it.

---

## 7. CI gate for the declaration

Theme CI validates the declaration independently of the CMS sync:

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

The CMS performs the deeper check (active revision, locales, required slot bindings) at sync.
A theme without a declaration gets no automatic demo; a theme with an invalid one must fail
its own CI before it reaches the CMS.

---

## 8. When a dataset version changes

1. Add a new `v<N>` directory; never edit a released one.
2. Update the dataset table in this page and the package's `showcase.dataset` only if the key
   changes (the key is stable across versions).
3. Re-run `pnpm seed:showcase` and reconcile the affected demos.
4. Verify every shared theme on the new revision; the candidate gate is per theme.
5. Record the revision in the PR and the handoff.

If two themes in a category need different data, they need different dataset keys, not a
mutable shared revision.
