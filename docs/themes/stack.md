# Theme stack and starter standard

A theme is an independently deployed program. It shares the **wire contract** with the CMS,
not its dependency tree, its Node version or its build system. This page records the
supported profiles, the version floor and the starter shape every new theme copies.

---

## 1. Version matrix

The table records what the reference implementations declare. The committed lockfile is
authoritative for a theme; the CMS's `package.json` is authoritative for the CMS.

| Component | CMS (`eshobe-cms`) | Standard reference (`cms-arch3-theme`) | Retail reference (`cms-shop-theme1`) | Café references (`cms-cafe-menu2`, `cms-cafe-theme1`) |
| --- | --- | --- | --- | --- |
| Node | **>= 24** (image `node:24-alpine`) | >= 20.9 (image `node:24-bookworm-slim`) | >= 20 (image `node:22-alpine`) | >= 22 (image `node:22-alpine`) |
| Package manager | pnpm 11.25.0 (`packageManager`) | npm, `package-lock.json` | npm/bun (`bun.lock` present; CI uses npm) | npm, `package-lock.json` |
| Framework | Next 16.3.0 App Router | Next ^16.3.8 App Router | Next ^16.5.0 App Router | Vite ^7.3.1 (menu2) / ^8.3.8 (cafe1) + Node server |
| React | 19.2.6 | ^19.3.0 | ^19.3.1 | ^19.2.0 / ^19.3.1 |
| Payload | 3.90.2 | — (CMS API) | — (CMS API) | — (CMS API) |
| CSS | Tailwind v4 | Tailwind v4 | Tailwind v4 | Tailwind v4 |
| Shared runtime | `@eshobe/site-runtime` workspace | vendored under `vendor/site-runtime` | local helpers in `lib/` | vendored/local |
| Health path | `/api/health` (app) | `/api/health` | `/api/health` | `/api/health` |
| Port | 3000 | 3000 | 3000 | 3000 |

Rules:

- **Do not infer a theme's Node version from the CMS.** The CMS must stay on Node 24 for
  Payload/Next; a theme may use a lower supported LTS. State the floor in `engines` and in
  the Dockerfile base image; CI must use the same major.
- **One package manager per repository.** A committed lockfile and one install command. The
  retail reference currently has `bun.lock` but its CI/Docker fall back to `npm install`;
  treat that as a pilot gap to fix, not as a pattern to copy.
- **A major Next/Payload upgrade is a theme change**, reviewed and tested against the
  contract. The CMS bumping Next does not force a deployed theme to move on the same day.

`@eshobe/site-runtime` is not published to npm. A theme either vendors `packages/site-runtime`
with a provenance note (the arch3 pattern) or reimplements the small helpers it needs and
pins them with tests. Vendoring is preferred for money, digits, dates and routing helpers so
Persian formatting cannot drift per theme.

---

## 2. Supported profiles

### A. Next.js App Router + standalone (standard and retail)

- React Server Components for reads; client components only for interaction (cart, picker,
  menu filters, animation).
- `output: 'standalone'` in `next.config.ts` for the production image.
- The standalone server does **not** copy `public/` or `.next/static`; the image (or a
  `prepare:standalone` script) must copy both, or pages render without CSS or hydration.
- Server-only CMS credentials live in a module marked `server-only`; the browser never sees
  the site key.
- Routes are the theme's own. The locale prefix is `fa` unprefixed and `en` prefixed; every
  route must resolve in both directions and in both locales the site serves.

### B. React + Vite + Node proxy (café)

- `vite build` emits static assets into `dist/`; a small Node server (`server.mjs`) serves
  them and proxies the CMS-owned `/api/*` paths to `ESHOBE_CMS_URL`.
- The proxy preserves the visitor's `Host` on writes. `fetch()` cannot set `Host`; use
  `node:http`/`node:https` (see [cafe-menu.md](./cafe-menu.md) §5.1).
- Health and revalidation are local routes, never proxied.
- The clean café shape is **React + Vite + Node proxy**. The Coffee Poster hybrid (a Node
  server serving a prebuilt Vite bundle, with a demo fallback) remains supported when it
  meets the same contract; it is a compatibility shape, not the default for new themes.

A theme on another framework may be accepted if it meets the same runtime contract, but it
must ship its own verified Dockerfile, health endpoint, proxy/revalidation behavior and
contract tests. The two profiles above are the ones the platform tests.

---

## 3. Starter tree

### Next.js profile

```text
my-theme/
├── .dockerignore
├── .env.example
├── .github/workflows/ci.yml
├── Dockerfile
├── README.md
├── app/
│   ├── [...slug]/page.tsx
│   ├── api/[...path]/route.ts      # CMS proxy for /api/*
│   ├── api/health/route.ts
│   ├── api/revalidate/route.ts
│   ├── layout.tsx
│   └── page.tsx
├── components/
├── lib/
│   ├── cms/client.ts               # server-only, key-scoped
│   ├── cms/types.ts
│   └── money.ts                    # or vendored @eshobe/site-runtime
├── next.config.ts                  # output: 'standalone'
├── package.json
├── package-lock.json
├── public/
├── eshobe.theme.json
├── tests/
└── tsconfig.json
```

### Vite + Node profile

```text
my-cafe/
├── .dockerignore
├── .env.example
├── .github/workflows/ci-release.yml
├── Dockerfile
├── README.md
├── eshobe.theme.json
├── index.html
├── package.json
├── package-lock.json
├── server.mjs                      # static + CMS proxy + health
├── cms-proxy.mjs
├── src/
│   ├── main.tsx
│   ├── App.tsx
│   └── lib/cms.ts
├── tests/
├── vite.config.ts
└── tsconfig.json
```

Both starters need `.env.example` with placeholders only. A reference that lacks one is a
gap to close, not an exemption.

---

## 4. Local commands

Every repository exposes the same conceptual commands, whatever the package manager:

| Purpose | Command (npm example) | Required? |
| --- | --- | --- |
| Install exactly | `npm ci` | yes |
| Dev server | `npm run dev` | yes |
| Validate manifest | `npm run validate:manifest`, or the repository's test suite (the retail reference runs `lib/manifest.test.ts` from `npm test`) | yes |
| Typecheck | `npm run typecheck` | yes |
| Lint | `npm run lint` | yes |
| Unit/contract tests | `npm test` | yes |
| Production build | `npm run build` | yes |
| Production start | `npm start` (Vite) / `npm run start:standalone` (Next) | yes |
| Full local gate | `npm run verify` (compose the above) | recommended |
| Mock/fixture CMS | documented in the theme README | recommended |

The CMS repository itself uses:

```bash
pnpm install --frozen-lockfile
pnpm lint
pnpm typecheck
pnpm test:int
pnpm test:e2e
pnpm build
```

Do not copy `pnpm` commands into a theme that commits `package-lock.json`.

---

## 5. Tooling and quality gates

- **Manifest validation** must run before install/build in CI. The CMS parser is the
  authority; a theme may vendor a schema/validator, but it must agree with
  `src/lib/deploy/manifest.ts` and the dataset map.
- **TypeScript** is the default for new themes. A JavaScript theme may ship, but it still
  needs the same contract tests and a typecheck-equivalent (JSDoc or `tsc --checkJs`).
- **Tests** cover the CMS adapter (recorded fixtures, no live CMS), money/date formatting,
  route resolution, and the profile's risky path (checkout, menu order, receipt).
- **Accessibility and RTL** are testable: logical CSS properties, `dir` from the locale,
  keyboard reachability, focus visibility, reduced motion, 200% zoom.
- **Docker smoke** must fetch a rendered route, a static asset and a CMS contract response —
  not only poll a health endpoint.
- **No secrets in PR jobs.** Fork PRs run without CMS credentials; live integration is a
  stage-aware job on the default branch or an approved environment.

---

## 6. Dependency and contract policy

- A theme pins its own dependencies in its lockfile. The CMS does not inject packages.
- A shared helper (money, digits, routing) is vendored with a provenance commit and a
  contract test against the CMS's exported shape.
- The wire contract is `contractVersion: 1`. A theme that needs a new field opens a CMS
  contract change first; it does not depend on an unreleased branch.
- Existing themes may stay on a tested framework/profile that meets the contract. New
  themes start from one of the two starters above.
