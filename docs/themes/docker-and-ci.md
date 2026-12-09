# Docker and CI for themes

This page is the copyable release baseline: one production Dockerfile per verified framework,
one GitHub Actions shape, and the GHCR/artifact/promote/rollback flow the CMS actually
consumes. It ends with the CMS's own publishing pipeline, which is separate from a theme's.

Contract references: [manifest-and-settings.md](./manifest-and-settings.md) (build fields),
[../operations/theme-artifacts.md](../operations/theme-artifacts.md) (operator view),
[../operations/theme-deployments.md](../operations/theme-deployments.md) (lanes/bindings).

---

## 1. Strategy: registry image by default

Use `deployment.strategy: "registry_image"` for anything a customer sees.

| | `registry_image` | `coolify_build` |
| --- | --- | --- |
| Production runs the registered digest | Yes — same digest | No — same source, rebuilt |
| Redeploy | Pull, no build | Rebuild |
| Rollback | Pull an older digest | Rebuild an older commit |
| Build load on the Coolify server | None | A full build per deploy |

`coolify_build` remains allowed for compatibility and for a theme that cannot publish an
image. It resolves a branch only when asked: a deployment without `ref` builds the effective
ref's HEAD, so a production caller must pass the tested commit.

The CMS deploys `ghcr.io/owner/image@sha256:<digest>`, never a mutable tag. Tags are labels.

---

## 2. Dockerfile baseline — Next.js standalone

Reference: `cms-arch3-theme/Dockerfile` and `cms-shop-theme1/Dockerfile`. Required pieces:

- A pinned, supported base. `node:24-bookworm-slim` (arch3) or `node:22-alpine` (shop) are
  both verified; pick one and use it for every stage.
- Multi-stage: `deps` → `build` → `runner`. Install from the committed lockfile; do not
  re-resolve in the image.
- `output: 'standalone'` (unconditional, or gated by `DOCKER_BUILD=1` as the shop does).
- Copy `public/` and `.next/static` into the standalone tree, or serve them from the image
  root with the correct paths. A standalone server without them renders unstyled HTML.
- Non-root runtime (`USER nextjs` / uid 1001), `NODE_ENV=production`, explicit `PORT`.
- `HEALTHCHECK` or the manifest `build.healthCheckPath`; the CMS/Coolify probe curls
  `127.0.0.1:<port><path>`.
- No secret in a build arg, layer or file. `NEXT_PUBLIC_*` values are public by definition.

Minimal shape:

```dockerfile
# syntax=docker/dockerfile:1
FROM node:24-bookworm-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

FROM node:24-bookworm-slim AS build
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .
ENV NEXT_TELEMETRY_DISABLED=1
RUN npm run build

FROM node:24-bookworm-slim AS runner
WORKDIR /app
ENV NODE_ENV=production PORT=3000 HOSTNAME=0.0.0.0
COPY --from=build /app/public ./public
COPY --from=build /app/.next/standalone ./
COPY --from=build /app/.next/static ./.next/static
USER 1001
EXPOSE 3000
CMD ["node", "server.js"]
```

The shop's `next.config.ts` only enables standalone when `DOCKER_BUILD=1`; the Dockerfile
sets it. Keep that condition if local `next start` is part of the developer loop.

---

## 3. Dockerfile baseline — React + Vite + Node proxy

Reference: `cms-cafe-menu2/Dockerfile`.

- `build` stage: install from lockfile, `npm run build` (typecheck + `vite build`), output
  `dist/`.
- `runner` stage: `node:22-alpine`, copy `dist/`, `server.mjs`, `cms-proxy.mjs` and the
  production `node_modules` the server actually imports (the reference server uses only
  Node built-ins, so no runtime deps).
- Non-root user, `EXPOSE 3000`, `CMD ["node", "server.mjs"]`.
- The server must serve `index.html` for the app routes, static assets with content types,
  `/api/health`, `/api/revalidate` locally, and proxy only CMS-owned `/api/*` paths.
- Version static asset URLs by content hash (`?v=<hash>`); an unversioned script with a long
  cache pairs new HTML with old JS after a deploy.

A Node-only server (Coffee Poster hybrid) copies its prebuilt assets and `server.js` the same
way; it is the same contract with a different file layout.

---

## 4. `.dockerignore` and build context

Keep the context deterministic and small: exclude `.git`, `.next`, `node_modules`, `dist`,
test output, `docs`, screenshots, local env files and any secret. Do **not** exclude the
manifest, `public/`, the lockfile or the files the build reads (a missing asset 404s only in
production).

For the CMS itself, `showcase-datasets/**/media/` is force-included because dataset media is
product content. A theme with showcase assets must do the same.

---

## 5. GitHub Actions baseline

The reference workflows (`cms-arch3-theme/.github/workflows/ci.yml` + `publish-image.yml`,
`cms-shop-theme1/.github/workflows/ci-ghcr.yml`, `cms-cafe-menu2/.github/workflows/ci-release.yml`)
share this order:

1. **Pull request:** checkout → manifest validation → install (frozen) → lint/typecheck →
   unit/contract tests → production build → Docker build → container smoke. Read-only,
   no secrets, fork-safe. A PR must **not** push an image or register an artifact.
2. **Default branch / tag:** the same gate, then Buildx push to GHCR, inspect the pushed
   digest, and register that digest with the CMS.
3. **Manual dispatch:** re-run the same pipeline without a new commit.

Required properties:

- `permissions: contents: read` for the gate; add `packages: write` and `id-token: write`
  only to the publish job.
- Pin action majors (`actions/checkout@v4`, `docker/build-push-action@v6`,
  `docker/setup-buildx-action@v3`). Keep the Node version in one env var.
- Path filters, if used, must still run the manifest gate for a manifest change and the image
  job for a Dockerfile/app change. A skipped required check is not a pass.
- A failing gate must prevent the push. Verify this once by making the build fail on a
  throwaway branch; do not assume job ordering.
- A smoke check must fetch a **rendered route**, a **static asset** and a **CMS contract
  response** (`/api/site` or a fixture), not just `/api/health`.
- The image platform must match the deployment target (`linux/amd64` for the current srv1
  Coolify target). If a multi-arch index is pushed, register the index digest the CMS will
  pull and state it; do not mix an index digest with a platform manifest digest.

---

## 6. GHCR, digest and artifact registration

Before the first CI run, the CMS package must have:

- `deploymentStrategy: registry_image`, `registryProvider: ghcr`;
- `repository` = the CI repository `owner/name` (case-insensitive compare);
- `registryImageRepository` = the image CI pushes, without tag/digest;
- `ESHOBE_THEME_ARTIFACT_SECRET` set on the CMS web process.

The theme repository needs three **CI secrets** (not runtime variables):

| Secret | Value |
| --- | --- |
| `ESHOBE_CMS_URL` | Control-plane origin, e.g. `https://cms.bizamiz.ir` — not a customer domain |
| `ESHOBE_THEME_ARTIFACT_SECRET` | Same value as the CMS server variable |
| `ESHOBE_THEME_PACKAGE_ID` | The `theme-packages` UUID, not the theme key |

Registration request:

```http
POST /api/platform/theme-packages/<package-uuid>/artifacts
X-Eshobe-Signature-256: sha256=<HMAC-SHA256 of the exact raw body>
Content-Type: application/json

{
  "repository": "owner/theme",
  "ref": "main",
  "commit": "<40 hex>",
  "registry": "ghcr",
  "image": "ghcr.io/owner/theme",
  "tag": "<commit>",
  "digest": "sha256:<64 hex>",
  "workflowRunId": "123",
  "workflowRunUrl": "https://github.com/owner/theme/actions/runs/123",
  "platform": "linux/amd64",
  "provenanceAvailable": true,
  "sbomAvailable": true
}
```

Sign the exact bytes you send; re-serialising JSON between signing and sending is a 401.
Status codes: `201` registered, `200` already registered (safe retry), `400` malformed,
`401` bad signature, `404` unknown package, `422` repository/image/ref/commit/digest mismatch,
`503` secret unset. Duplicate `(package, commit, digest)` is idempotent. An operator
`Authorization` header is optional but must be an operator if present; the HMAC is always
required.

The CMS stores the artifact as `ready` immediately and deploys the digest. Verify after
registration:

```bash
docker buildx imagetools inspect ghcr.io/owner/theme@sha256:<digest>
curl -s "$ESHOBE_CMS_URL/api/platform/theme-packages/$ID" | jq '.artifacts'
```

Then deploy that **artifact** to the site's production Coolify application. The CMS runs its
health check on the application's own hostname and only then moves the customer domain; a
failed check keeps the previous release. Rollback selects an older deployment's
artifact/digest and pulls it — it does not rebuild.

Private images: visibility changes only how Coolify pulls. The deploy target needs
`ghcrEnabled` and a Coolify registry credential UUID; the CMS stores only the UUID. A private
source repository still needs `GITHUB_THEME_TOKEN` for manifest sync.

---

## 7. Stage evidence and rollback rehearsal

Record in the theme PR:

- workflow run URL and final commit SHA;
- image repository, tag and **digest**;
- artifact id returned by the CMS;
- application hostname and the routes/health checks that passed;
- production deployment (artifact id/digest) and the post-promotion smoke;
- rollback target (previous artifact/digest) and the result of a rehearsal, or why it was not
  possible.

A digest that never passed the health check must not be promoted. A promotion that re-tags
`latest` without moving the CMS row is not a deployment.

---

## 8. The CMS's own pipeline (separate from themes)

The CMS repository has its own gate and publication; a theme change never triggers it.

- `.github/workflows/ci.yml` runs on every PR, `workflow_dispatch` and `workflow_call`:
  `lint`, `typecheck`, `build` (with import-map freshness), `docker-build` +
  `tests/deployment/compose-smoke.sh`, `test-int` (Vitest + ownership replay),
  `test-e2e` (Playwright). `ci-success` needs all of them and is the single required check.
- `.github/workflows/publish.yml` runs on push to `main` and tags. Its gate is
  `uses: ./.github/workflows/ci.yml`, so the whole suite runs on the exact commit. It pushes
  `ghcr.io/hamidnoshady/eshobe-cms` (`latest` on the default branch, long-sha, semver tags)
  with provenance and SBOM, then pulls every published tag back with
  `docker buildx imagetools inspect` and fails if the digest is not the one it pushed.
- The GHCR package must stay **public**: srv1 pulls through the
  `ghcr-mirror.liara.ir` pull-through cache and the mirror has no upstream credentials.
- Deployment is a separate Coolify action: pin the tested `sha-<short>` (or the long sha) in
  the service compose, take a pre-deploy database dump, recreate only the app, wait for
  health, and smoke-test. Roll back by pinning the previous tag and recreating the app.
- A docs-only merge still runs the full suite because `publish.yml` calls `ci.yml`; do not
  add a `paths-ignore` that lets a documentation change bypass `ci-success`.

The srv1 service, database backup, migration ownership and rollback steps are in
[../operations/deployment.md](../operations/deployment.md).
