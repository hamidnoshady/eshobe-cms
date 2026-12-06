# Theme development

This is the entry point for every Bizamiz CMS theme. Pick a profile, follow its guide, and
use the shared pages for the contract that all profiles implement.

A theme is a standalone program in its own repository: it renders a site's published content
from the CMS API, is built and deployed as a container, and is registered with the CMS as a
theme package. The CMS does not compile theme source at request time.

---

## 1. Choose a profile

| Profile | Site type | Use when | Canonical guide | Reference implementation |
| --- | --- | --- | --- | --- |
| **Standard website** | `business` or `portfolio` | Organisation, studio, portfolio, blog, landing pages, contact forms | [standard.md](./standard.md) | `hamidnoshady/cms-arch3-theme` (`arch2-neutral`, Next.js App Router) |
| **Retail shop** | `store` | Catalogue, product variants, cart, checkout, payment, shipping | [shop.md](./shop.md) | `hamidnoshady/cms-shop-theme1` (Next.js App Router) |
| **Café menu** | `store` + café block | POS-managed menu, table QR, takeaway/counter, signed receipt | [cafe-menu.md](./cafe-menu.md) | `hamidnoshady/cms-cafe-menu2` (React + Vite + Node proxy) and `hamidnoshady/cms-cafe-theme1` (hybrid Node/Vite) |

A theme may support more than one site type (`siteTypes` in the manifest), but its **showcase
dataset** is exactly one and must match one of them. A theme that supports `store` and
`business` still chooses whether its public demo is a shop or a business site.

**Not a profile:** a static marketing export with no CMS connection. It has no tenant, no
published/draft behaviour, no preview and no checkout; it is out of the deployable-theme
contract.

---

## 2. Shared contract pages

| Topic | Canonical page |
| --- | --- |
| Supported language, framework profiles, Node/pnpm versions, starter tree, commands | [stack.md](./stack.md) |
| `eshobe.theme.json`, environment sources, settings, responsive typography, content slots, showcase declaration | [manifest-and-settings.md](./manifest-and-settings.md) |
| Frontend read contracts: descriptor, collections, locale, media, caching, proxy, revalidation | [cms-api.md](./cms-api.md) |
| Theme ↔ CMS ↔ Bizamiz POS ownership, auth, events, compatibility fixtures | [bizamiz-integration.md](./bizamiz-integration.md) |
| Dockerfile baseline, GitHub Actions, GHCR publish/register, preview/promote/rollback | [docker-and-ci.md](./docker-and-ci.md) |
| Automatic public demos: dataset, runtime, cutover, demo safety | [showcases.md](./showcases.md) |

Do not create a second page for a topic above. Profile guides link here instead of restating
the contract; a change to the wire contract is made in the canonical page first.

---

## 3. Quickstarts

All three need **Node 22 or newer** (the CMS itself needs Node 24) and a package manager
matching the repository's committed lockfile. The examples use npm because every reference
theme commits `package-lock.json`.

### Standard website — Next.js App Router

```bash
git clone https://github.com/hamidnoshady/cms-arch3-theme.git my-theme
cd my-theme
npm ci
npm run validate:manifest
ESHOBE_DEV_FIXTURES=1 npm run dev        # http://localhost:3000
```

Open `/`, `/about`, `/contact`, `/projects`, `/projects/<slug>`, `/blog`, `/blog/<slug>`,
`/education`, `/search` and the `/en/...` equivalents. The theme resolves the tenant from
the CMS site key server-side; without one, fixture mode is development-only.

A production build needs the standalone copy step:

```bash
npm run build
npm run start:standalone                 # copies public/ + .next/static, then runs server.js
```

### Retail shop — Next.js App Router

```bash
git clone https://github.com/hamidnoshady/cms-shop-theme1.git my-shop
cd my-shop
npm ci                                   # or `npm install` until a lockfile is committed
npm test                                 # includes the manifest contract test
cp .env.example .env                     # leave ESHOBE_CMS_URL empty to use the built-in mock
npm run dev                              # http://localhost:3000
```

Open `/`, `/shop`, `/products/<slug>`, `/cart`, `/checkout`, `/account` and `/wishlist`.
With `ESHOBE_CMS_URL` set and a site key, the same routes read the real CMS. The WordPress
theme at the repository root is a **separate distribution**; the Next.js app under `app/`,
`lib/` and the image manifest is the CMS pipeline (see [shop.md](./shop.md) §9).

### Café menu — React + Vite + Node proxy

```bash
git clone https://github.com/hamidnoshady/cms-cafe-menu2.git my-cafe
cd my-cafe
npm ci
npm run validate:manifest
npm run dev                              # http://localhost:3000, Vite HMR + CMS proxy
```

Open `/` and `/menu`; `/menu?tableToken=<token>` is the POS table-QR entry point. Without a
reachable CMS the reference serves its bundled demo menu, which is fine for layout work and
**never** evidence that the integration works. With `ESHOBE_CMS_URL` set, verify the real
descriptor and a counter-payment order as described in [cafe-menu.md](./cafe-menu.md) §10.

The Coffee Poster hybrid is the alternative café shape: a Node server serves prebuilt Vite
assets (`npm run build`, `npm start`). It follows the same wire contract.

---

## 4. Build order

Build in this order; each step is a gate for the next.

1. **Content model** — choose the site type and dataset, then enumerate the pages,
   collections and slots the theme renders. Write the manifest's `contentSlots` before the
   components so the customer-facing bindings exist on day one.
2. **Runtime shell** — layout, `lang`/`dir`, fonts, design tokens from `GET /api/site`,
   locale routing (`fa` unprefixed, `en` prefixed), 404 and error boundaries.
3. **Read layer** — one CMS client, server-only credentials, cache tags and revalidation
   receiver. Every read is host- or key-scoped; never accept a tenant from a query or body.
4. **Content routes** — home, list, detail, search, contact/form; published and draft-safe.
5. **Profile features** — retail cart/checkout/shipping/payment, or café menu/QR/order/receipt.
6. **Settings and slots** — declare only settings the UI can render; consume resolved values;
   bind content by document id, never by slug.
7. **States** — empty catalogue, missing binding, sold out, invalid modifier/QR, gateway
   failure, stale quote, CMS unreachable, cross-tenant 404.
8. **Tests** — manifest validation, unit/contract tests against recorded fixtures, one
   Docker smoke test that fetches a rendered route, an asset and `/api/site`.
9. **Packaging** — multi-stage Dockerfile, non-root runtime, health endpoint, `.dockerignore`.
10. **Release** — CI gate, GHCR digest, artifact registration, preview, promotion.

---

## 5. Shared release checklist

- [ ] `eshobe.theme.json` validates; `contractVersion` matches the target CMS; `siteTypes`,
      `locales`, `contentSlots` and `showcase.dataset` agree with the dataset.
- [ ] A committed lockfile and one documented install command reproduce the build.
- [ ] Lint, typecheck, unit/contract tests and production build pass locally and in CI.
- [ ] `npm run build` produces the same artifact shape the Dockerfile expects
      (Next standalone + `public` + `.next/static`, or Vite `dist/` + Node proxy).
- [ ] Docker image runs as non-root, listens on the manifest port and answers
      `build.healthCheckPath` on `127.0.0.1` without calling the CMS.
- [ ] Smoke checks cover a rendered route, a static asset and a CMS contract response.
- [ ] No secret, site key, receipt secret or CMS URL is present in client bundles or logs.
- [ ] Persian RTL at 375/768/1440, English LTR, keyboard and reduced-motion checks pass.
- [ ] Published/preview behavior is correct: drafts need a preview token; published reads
      are host-scoped; unknown hosts 404.
- [ ] CI builds only after the gate passes, pushes GHCR, then registers the **actual** digest.
- [ ] Preview and production use the same digest; a failed candidate keeps the previous
      release; rollback is a pull of an older digest (not a rebuild).
- [ ] The showcase (if declared) renders the shared dataset with no tenant site, no POS
      connection, no writes and `noindex`.

The exact commands, workflow snippets and digest verification are in
[docker-and-ci.md](./docker-and-ci.md).

---

## 6. Version matrix

The authoritative versions are in [stack.md](./stack.md#1-version-matrix). Do not copy a
version from a theme's README without checking its lockfile: the reference themes are on
Next 16 / React 19 / Node 22+, while the CMS is on Node 24 / pnpm 11. A theme is a separate
program; it does not share the CMS's dependency tree or its Node version floor.
