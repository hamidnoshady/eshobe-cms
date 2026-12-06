# Bizamiz CMS

Multi-tenant website platform on Payload 3 + Next.js. One deployment hosts many customer
sites — business, portfolio and store — each with its own domain, locales, content, theme and
(payment, if the site is a shop).

**Persian-first.** `fa` is the base locale, RTL is the default direction, Vazirmatn is the
customer-site typeface, dates render in Shamsi (Jalali) and money is integer minor units of
the site's currency. English LTR is supported per site; the admin panel is bilingual.

- Documentation index → [`docs/README.md`](./docs/README.md)
- Theme development standard → [`docs/themes/README.md`](./docs/themes/README.md)
- Operations (deploy, domains, payments) → [`docs/operations/`](./docs/operations/)
- POS/billing/Torob contracts → [`docs/integrations/`](./docs/integrations/)
- Architecture rules and gotchas → [`CLAUDE.md`](./CLAUDE.md)
- Plans and wave records are history → [`docs/history/`](./docs/history/)

## Names

The product is **Bizamiz CMS** (`سیستم مدیریت محتوای بیزامیز`). `eshobe` survives only as a
compatibility identifier: the GHCR image and Compose project (`eshobe-cms`), the `ESHOBE_*`
variables a deployed theme reads, `@eshobe/site-runtime`, the `eshobe.theme.json` manifest,
the `eshobe_live_` key prefix, `x-eshobe-*` headers/cookies, `source_system: 'eshobe'` and the
AES/HMAC context strings. Renaming one would break a deployed theme, a running deployment or a
stored credential.

## Prerequisites

- Node **>= 24** and pnpm **11** (the repository sets `packageManager: pnpm@11.25.0`).
- Docker (or a reachable Postgres 16) for the dev database.
- For theme work, read [`docs/themes/stack.md`](./docs/themes/stack.md); themes may run on a
  lower supported Node version and their own package manager.

## Getting started

```bash
docker compose up -d db          # dev Postgres on 5433
cp .env.example .env             # then set PAYLOAD_SECRET
pnpm install --frozen-lockfile
pnpm dev                         # http://localhost:3000 — admin at /admin
```

Generate a real secret instead of the placeholder:

```bash
openssl rand -base64 48
```

A production process refuses to start on a placeholder or short secret.

## Commands

| Command | What it does |
| --- | --- |
| `pnpm dev` | Next + Payload in development |
| `pnpm build` | Production Next build |
| `pnpm start` | Start the built app |
| `pnpm lint` | ESLint (includes RTL/logical-CSS rules) |
| `pnpm typecheck` | `tsc --noEmit` |
| `pnpm test:int` | Vitest integration suites |
| `pnpm test:e2e` | Playwright e2e |
| `pnpm generate:types` | Regenerate `payload-types.ts` after config changes |
| `pnpm generate:importmap` | Regenerate the admin import map (CI checks freshness) |
| `pnpm payload migrate:create` | Create a migration after a schema change |
| `pnpm migrate` | Apply migrations via `MIGRATE_DATABASE_URL` (never web) |
| `pnpm seed` / `pnpm seed:showcase` | Seed a dev database / showcase datasets |
| `./scripts/backup-postgres.sh` | Database dump helper (production host) |
| `./scripts/backup-object-storage.sh` | Media copy helper |

## CI and publishing

Every pull request runs `ci.yml`: lint, typecheck, build + import-map freshness, Docker build
and the srv1 compose/migration smoke, Vitest integration + ownership replay, and Playwright.
**`ci-success`** is the one aggregate check to require. A merge to `main` runs `publish.yml`,
which calls the same suite and publishes `ghcr.io/hamidnoshady/eshobe-cms` (public package;
srv1 pulls through a mirror). Deployment is a separate Coolify step — see
[`docs/operations/deployment.md`](./docs/operations/deployment.md).

## Themes

A theme is a standalone repository/program, built against `contractVersion: 1`:

| Profile | Site type | Reference |
| --- | --- | --- |
| Standard website | `business` / `portfolio` | `hamidnoshady/cms-arch3-theme` |
| Retail shop | `store` | `hamidnoshady/cms-shop-theme1` |
| Café menu | `store` + café block | `hamidnoshady/cms-cafe-menu2`, `hamidnoshady/cms-cafe-theme1` |

Start at [`docs/themes/README.md`](./docs/themes/README.md); the API is
[`docs/themes/cms-api.md`](./docs/themes/cms-api.md); the manifest/settings contract is
[`docs/themes/manifest-and-settings.md`](./docs/themes/manifest-and-settings.md).

## Repository layout

```text
src/                 Payload collections, endpoints, app routes, admin components
packages/site-runtime/  shared headless runtime (vendored by themes)
showcase-datasets/   versioned demo datasets + licensed media
demo-packs/          authoring source for the showcase datasets (not runtime)
scripts/             migrations, seeds, backups, showcase builder, dev tools
tests/               int, e2e, deployment smoke and fixtures
docs/                documentation tree (see docs/README.md)
billing-contract/    versioned billing JSON schemas/fixtures
```

## License

MIT for this repository. Theme assets and fonts carry their own licences; see the theme
repository and `showcase-datasets/ATTRIBUTION.md`.
