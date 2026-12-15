# Deployable themes — from a GitHub repo to a running site on Coolify

**Status: implemented (Wave 11).** This document describes the system as it runs. The
author's side of the contract — `eshobe.theme.json`, the environment a theme receives,
the revalidation webhook — is [`../themes/cms-api.md`](../themes/cms-api.md) §17 and §17b. The
HTTP surface is [`./platform-control-api.md`](./platform-control-api.md) §9. Immutable
GHCR builds, placement layouts, CI registration, promotion, and digest rollback are documented
in [`../operations/theme-artifacts.md`](./theme-artifacts.md).

> **The tenant preview lane was retired on 2026-12-09.** A site's theme is deployed directly
> on its production Coolify application. The theme showcase has its own candidate app, but a
> customer site no longer gets a second preview container, a preview hostname or an extra
> deployment step. Existing preview apps were deleted and their rows are `removed`.

A theme built against the Theme API lives in its own GitHub repository. The operator
registers it, assigns it to a site, and it deploys on the production Coolify project.
The normal product flow no longer chooses between Caddy `edge` and Coolify `direct` —
production is Coolify-first. Legacy `edge` remains behind `ESHOBE_LEGACY_CADDY_EDGE=1`
for existing sites.

---

## 0. The short version

Eight tables exist so that each thing has one owner. You do not need to think about most of
them. A site goes live in five steps, and the **«آمادگی پوسته»** checklist at the top of the
site's «استقرار پوسته» tab tells you which one is open (`GET …/deployment/readiness`):

| # | Step | Who | Where |
|---|---|---|---|
| 1 | Register the theme repo, **sync**, **publish** | operator | `theme-packages` |
| 2 | CI builds the image and registers its digest (registry strategy; needs three repo secrets, see `theme-artifacts.md`) | automatic | `theme-artifacts` |
| 3 | Verify the customer's DNS (`domainVerified`) | operator | site settings |
| 4 | **Assign** the theme to the site — for a verified domain this queues the production deploy | operator | site → «استقرار پوسته» |
| 5 | Choose the theme's pages/categories and fill its variables | customer or operator | site → «تنظیمات پوسته» |

If DNS was not verified at assignment time, assign the theme first and press «استقرار روی
دامنه» after verification. If something looks wrong on the live site, «بازگشت به رندرکنندهٔ
داخلی» (revert) always works. Everything else in this document is what those steps do
underneath.

A page the theme shows is **never found by its slug** once the customer has chosen it in step
4 — the theme's URLs are fixed, the content behind them is bound. See `THEME_API.md`
(«How a theme should consume bindings»).

---

## 1. Who decides what

Deployable themes are **operator-managed**. Which package a site runs, on which server, in
which domain mode, is decided by platform staff — the «استقرار پوسته» tab on a site, or
`/api/platform/sites/:id/deployment*` from the sibling console. There is no customer
theme picker and no customer deploy button, and that is a product decision rather than a
missing feature: a deploy puts third-party code in front of a customer's domain, and the
safety checks around it (verified domain, `proxiesApi`, a health check before anything
switches) are operator judgement calls.

A customer's staff decide exactly one thing: the answers to the variables the theme asked
*them* for (§8). They never name a repository, a package, a server or a mode.

---

## 2. The pieces

| Concept | Slug | Owner | What it holds |
|---|---|---|---|
| Per-site tokens | `theme` | site | Colours/radius — unchanged by any of this. |
| Design defaults | `theme-packages.designDefaults` | platform | Copied only when a site first adopts a different theme or an operator explicitly applies defaults. |
| **Deployable theme** | `theme-packages` | platform | Repository visibility, strategy, manifest, synced/pinned commit, and optional allowed GHCR repository/visibility. |
| **Immutable build** | `theme-artifacts` | platform | One commit's verified image repository + digest, workflow provenance, and build state. |
| **Coolify connection** | `deploy-targets` | platform | Encrypted API token, lane placements, Git capabilities, and registry capabilities. |
| **One attempt** | `site-deployments` | site | Auditable history: status, lane/mode, hostnames, ref/commit, log tail. |
| **Coolify identity** | `theme-bindings` | site | One row per (site × package × lane): `appUuid`, pinned project/server, app name. |
| **Intent** | `sites.assignedThemePackage` | site | Which published package is assigned before any container exists. |
| **Tenant answers** | `site-theme-settings` | site | The customer's values for the manifest's `source: "tenant"` variables (one document per site). |

`theme-packages` and `deploy-targets` are platform-wide (the documented exception to the
multi-tenant registration rule, and in `platformWide` in `tests/int/store.int.spec.ts`).
`theme-bindings`, `site-deployments` and `site-theme-settings` are registered with the multi-tenant plugin.

`sites.renderedBy` (`platform` | `deployment`) and `sites.activeDeployment` say who serves
the customer's domain. Both are written only by the deploy service (field access denies
every caller, including platform admins, so a stale admin form cannot put an old value
back).

---

## 3. Registering a theme

1. Create a `theme-packages` row: repository (`owner/name`), visibility, default ref, and
   optionally a **pinned commit** (every new deploy then builds exactly that commit),
   a default target, a `requiredFeature` (a plan feature key) and design defaults copied on adoption.
2. **«همگام‌سازی از گیت‌هاب»** (`POST /api/platform/theme-packages/:id/sync`) reads
   `eshobe.theme.json` at the ref, validates it (`parseThemeManifest` refuses rather than
   coerces), projects it into read-only fields, and stores `syncedCommitSha` — the commit
   the ref pointed at. A failed sync keeps the previous manifest and records `syncError`.
   Editing `defaultRef` by hand afterwards clears `syncedCommitSha` until the next sync.
3. **«انتشار»** (`POST …/publish`, admin session only) refuses a package with no manifest,
   no contract version, or no active deploy target.
4. **(اختیاری) وب‌هوک گیت‌هاب** — `POST /api/platform/theme-packages/github-webhook` on the
   control-plane host only. Configure GitHub `push` events with the same secret as
   `GITHUB_THEME_WEBHOOK_SECRET`. When a push lands on a package's `defaultRef`, the CMS
   re-syncs that package (same rules as manual sync). **No site is redeployed**; operators
   only see «نسخهٔ جدید موجود است» until they deploy the new version explicitly. Duplicate
   `X-GitHub-Delivery` ids are ignored.

Only a published package can be deployed. `siteTypes` is checked twice: the manifest's list
(the author's claim) and the row's (the operator's narrowing).

A `deploy-targets` row needs its self-test (`POST /api/deploy-targets/self-test`) green
before a deploy is worth trying; its token is encrypted with `src/lib/deploy/crypto.ts`,
masked on read, and blank-on-save means unchanged.

---

## 4. The production lane

There is one tenant lane now: `production`. It uses
`deploy-targets.productionProjectUuid` and the verified primary domain; after the health
check it sets `activeDeployment` + `renderedBy: deployment`. The retired `preview` lane
remains only as historical enum values and rows marked `removed`.

`POST …/deployment { lane: "preview" }` answers **410**. New callers should send
`lane: "production"` (or omit the lane; the default is production). `domainMode=direct`
is the production mode, and `edge` is rejected unless `ESHOBE_LEGACY_CADDY_EDGE=1`.

Operator flow — one console, no rehearsal app:

1. Register/sync/publish the package.
2. Verify customer DNS.
3. Assign the package to the site (`POST …/theme-assignment` or admin UI). A verified
   domain is deployed immediately; an unverified one waits for DNS.
4. If DNS was verified later, press «استقرار روی دامنه» (`POST …/deployment
   { lane: "production", package }`).

The console is the **«استقرار پوسته»** tab on the site document
(`/admin/collections/sites/:id/deployment`) — platform staff only; a customer's own
staff do not see the tab, the view refuses them, and every route behind it re-checks.
It is laid out as the flow itself — a readiness checklist, one «روی دامنه» status card,
then the two actions:

| Step | Button | Request |
|---|---|---|
| ۱ انتخاب پوسته | «انتخاب پوسته و استقرار روی دامنه» | `POST …/theme-assignment { package }` (auto-deploys on a verified domain) |
| ۲ استقرار روی دامنه | «استقرار نسخهٔ ‹sha› روی دامنه» | `POST …/deployment { lane: "production", package }` |

«اجرای دوبارهٔ نسخهٔ فعلی» (`POST …/redeploy { lane: "production" }`) rebuilds the
current production version for changed «تنظیمات پوسته» variables, a new primary domain
(`needsRedeploy`) or a broken container. Redeploy reuses the source row's artifact and
commit.
With `registry_image` production runs the immutable digest; with `coolify_build` it
rebuilds the reviewed commit, which is the same source but not the same bytes
([`theme-artifacts.md`](./theme-artifacts.md#which-strategy-to-use)). Stop, revert and
rollback live in the collapsed «توقف و بازگشت» and «تاریخچهٔ استقرارها» sections.
A direct link to the tab sits on
the **«نمای ۳۶۰ مشتری»** overview pane. Rows in **«انتشارها»** (`site-deployments`) are
history: `create` on that collection is closed to everybody, admins included — a row is
born in `createDeployment` with its artifact and hostnames already resolved, and a
hand-made row (no artifact, no application hostname) is a row that can only fail at run time.

---

## 4 (legacy). The domain modes (historical rows)

| Mode | Customer DNS | Coolify app answers on | Caddy | `renderedBy` after success |
|---|---|---|---|---|
| `edge` *(legacy)* | Caddy | `<site-key>-<key>.<wildcard>` only | proxies **pages** of the customer domain to the app; `/api/*` stays on `web:3000` | `deployment` |
| `direct` | Coolify | `<site-key>-<key>.<wildcard>`, plus the customer domain and its verified aliases once healthy (§5 step 5) | not in the path any more | `deployment` |

- The `preview` mode is retired. Rows that used it are history (`removed`/`stopped`), are
  not returned by the console API and can no longer be created, redeployed or rolled back
  (`410`). Do not write `preview` into new rows.
- `<site-key>` is the first 12 hex digits of the site id — the same key the Coolify
  application name uses — so the whole theme key fits in the label
  (`f8ce1dbaeeeb-cms-arch3-theme.<wildcard>`). Older rows keep the long
  `<site-id>-…` names they were created with until their next deploy.
- `direct` requires `domainVerified` and a manifest that declares `proxiesApi: true` —
  otherwise checkout, forms and media stop working the moment DNS moves.
- `/api/domain-check` refuses a certificate for a hostname a *live `direct`* deployment has
  taken off the edge; `edge` sites keep getting theirs.

---

## 5. A deployment's lifecycle

```
POST …/deployment ─► queued ─► creating ─► building ─► verifying ─► live
                        │          │           │   ▲        │
                        │          │           │   └────────┤ direct: domain moved, restart
                        └──────────┴───────────┴────────────┴─► failed ─► (retry = new row / queued)
                                                                live ─► stopped
```

1. **Create** (`POST /api/platform/sites/:id/deployment`, 202). Every refusal that needs no
   network happens here, before a row exists: site not active, package unpublished,
   wrong site type, plan without `requiredFeature`, no target, unsafe ref, unverified
   domain for `edge`/`direct`, `direct` without `proxiesApi`, target without a wildcard
   domain. The ref is `effectiveRefFor`: explicit ref › pinned commit › default ref.
2. **Run** — the jobs queue (`advanceDeployments`, once a minute; `POST …/poll` does the
   same step on demand). Each tick takes at most 10 in-flight rows, oldest `updatedAt`
   first, and works through them **one after another**, on the same `default` queue as
   scheduled publishing. The row is claimed `queued → creating`, the site is re-checked
   (a site suspended while its deploy waited is refused), and then:
   - an incomplete row is repaired first, before anything plans from it: a registry row
     that arrived without its artifact link gets the ready artifact for its commit
     (its own ref when that is a sha, else what the package would deploy now — never
     overriding an artifact an operator chose), and a row missing its application
     hostname (`previewDomain`, the Coolify name health checks use) gets one derived
     exactly as `createDeployment` derives it;
   - the Coolify application is found by its deterministic name or created — **`appUuid` is
     stored before anything else can fail**; a reused application is re-pointed at the new
     branch/commit/image and hostnames before it builds, via `PATCH` with only the fields
     Coolify's update route accepts (no placement or credential fields, which its allowlist
     rejects);
   - a `role: "site"` API key is minted for this deployment;
   - the environment is written (`buildEnvironment` — platform values last, so a tenant
     value can never shadow them; tenant secrets decrypted only here);
   - the build starts → `building`.
3. **Poll** — Coolify's build status moves the row to `verifying` or `failed`.
4. **Verify** — refused if the site is no longer active, or (for `edge`/`direct`) if the
   site's primary domain is not the one this build was made for or is unverified. Then a
   health check against the **application's own Coolify hostname** (the customer domain
   may still point at the old app, whose built-in renderer would answer 200),
   at the manifest's `healthCheckPath` (else `/`). The probe does not follow redirects. A
   2xx passes; a 3xx passes only on the `/` fallback, never on a declared health path.
   A 404/502/503/504 or a network error (DNS, refused, timeout) means "not answering yet":
   it is retried within the tick (`DEPLOY_HEALTH_ATTEMPTS`, default 6, `DEPLOY_HEALTH_RETRY_MS`,
   default 5000 apart) but never past `DEPLOY_HEALTH_BUDGET_MS` (default 30 s) per row per
   tick, then retried on later ticks until `DEPLOY_HEALTH_DEADLINE_MS` (default 10 min)
   after the first unanswered probe, which fails the row. Any other status fails it at once.
5. **Take the domain** (`direct` only, `moveSiteDomain`). A `direct` application is
   created on its own hostname only: the customer's domain usually still belongs to the
   theme being replaced, and Coolify refuses a hostname two applications claim
   (`Domain conflicts detected`). Once the build is healthy, the domain — plus the site's
   *verified* aliases, which are persisted on the active site and not claimed by any
   other tenant — is removed from the configuration of the site's application that holds
   it (whose *running* container keeps its routing labels and goes on serving), added to
   this one, and this one is restarted (no rebuild). The row goes back to `building` to
   follow that restart, then through the health check again, and only then is promoted.
   Unverified, stale, suspended, ambiguous and cross-tenant aliases are never attached.
   So switching a site from one theme to another, and back, works every time and without
   a gap. A domain or alias held by an application that is not this site's is never
   taken: the row fails and says whose it is. If the deployment fails after taking the
   domain, `returnSiteDomain` gives the moved domains back to the site's active
   application and stops the failed one. A redeploy that reuses an application already
   holding the domain re-points it with the same verified aliases.
6. **Promote** — the row becomes `live` first, then what it replaces is stopped (every
   other production row of the site), then the package's design defaults are copied only
   if this is the first successful adoption of a different theme, then
   `renderedBy`/`activeDeployment` switch. Historical preview rows are ignored.

A row whose `updatedAt` has not changed for an hour is failed by the queue. A `verifying`
row rewrites `lastError` on every retry, so it is bounded by the health deadline above
instead; while it waits, `healthCheckedAt` holds the time of the first unanswered probe.
**A failed deploy changes
nothing but its own row**: the previous live deployment and the site stay exactly as they
were. One caveat, from sharing an application between redeploys of the same theme: the
new container replaces the old one through Coolify's own deploy of that application. A
build that fails leaves the running container in place; whether an *unhealthy* new
container is swapped in is Coolify's rolling-update behaviour, which depends on the
application having a health check — so declare `healthCheckPath` in the manifest.

---

## 6. Redeploy, upgrade, rollback, stop, revert

- **Redeploy / upgrade** — `POST …/deployment/redeploy` (the console's «اجرای دوبارهٔ نسخهٔ
  فعلی») creates a *new* row from the latest deployment in the requested `lane` (its
  package and target), for the site's *current* primary domain. It runs every check a
  create does. The body is `{ lane?, ref?, domainMode?, artifact?, upgrade? }`:
  - by default it runs the source row's own version: its artifact (registry, no build) and
    its commit (`coolify_build` rebuilds that commit);
  - `upgrade: true` takes what the package would deploy now: the ready artifact for the
    pinned/synced commit (registry), or the effective ref, pin else `defaultRef` HEAD
    (`coolify_build`). An explicit `artifact` or `ref` overrides either.
- **New version available** — `GET …/deployment` reports `update: { deployedCommit,
  latestCommit, packageRef, updateAvailable }` for a live deployment. `latestCommit` is the
  pin, else `syncedCommitSha`; the comparison is between commit shas, never branch names,
  and it is "different from what the package would deploy now" — the CMS does not order
  commits. No GitHub request is made to answer it; **run a sync to learn about a new
  commit** (upgrades are opt-in per site, `is_auto_deploy_enabled` is `false` on every
  application). The console shows «نسخهٔ جدید موجود است».
- **Rollback** — `POST …/rollback { deployment }` redeploys that row's `commitSha` as a new
  production row. A registry row reuses its artifact and digest, with no build. A
  `coolify_build` row is rebuilt: the sha goes to Coolify as `git_commit_sha` on the default
  branch. An explicit commit beats the package's pin.
- **Stop** — `POST …/stop { deployment }` stops the Coolify application (never deletes it),
  marks the row `stopped`, revokes its API key and, if it served the site, hands the site
  back to the built-in renderer. Repeating a stop only repeats the Coolify call — which is
  how an operator retries a stop Coolify did not acknowledge (the row's `lastError` says so).
- **Revert** — `POST …/revert` stops everything the site has running and sets
  `renderedBy: platform`. The escape hatch that makes the feature safe to try.

---

## 7. The site's lifecycle

A hook on `sites` (`src/deploy/lifecycle.ts`) applies the same rules whichever path wrote
the site — the admin form, `PATCH /api/platform/sites/:id`, `PATCH /api/site/domain`, the
subscription lifecycle.

- **Suspended or archived** — every deployment holding (or about to hold) an application
  is stopped through `stopDeployment`: live, in-flight and queued rows, plus failed
  rows whose container may still be up. Applications are kept, history is kept, keys are
  revoked, the site returns to the built-in renderer, whose holding page answers for it.
  Best-effort: a Coolify outage does not block the suspension; it is logged and written
  onto the row so the operator can press stop again.
- **Reactivated** — nothing is restarted and nothing is queued. The site is *eligible* to
  be deployed again; an operator redeploys when they choose to.
- **Primary domain changed** — a live `edge`/`direct` deployment built for the old domain
  is left running but is reported `needsRedeploy` by `GET …/deployment`, with the message
  «دامنهٔ اصلی سایت پس از این استقرار تغییر کرده است. برای فعال‌شدن پوسته روی دامنهٔ جدید،
  استقرار مجدد انجام دهید.» The routing table drops it (the new domain is served by the
  built-in renderer meanwhile), promotion of any build made for the old domain is refused,
  and `domainVerified` is reset by the domain change itself. Verify the new domain, then
  redeploy. `needsRedeploy` is derived from the rows on read, never stored — it cannot drift.

---

## 8. Tenant settings («تنظیمات پوسته»)

The customer-facing half. A document tab on the site, visible to the site's own staff and
to operators, generated from the manifest of the theme the site runs (the live production
deployment, else the most recent production attempt — a first deploy that failed
for want of a required value is exactly when the form is needed). No theme → an
explanatory empty state.

Backed by `GET|POST /api/site-theme-settings/current?site=<id>` (collection endpoints):

- an admin **session** only; the caller must be a member of that site (or platform staff).
  Owners write, editors read. A site key, another site's staff and anonymous callers get
  403. The package is resolved server-side; a package or site in the body is ignored.
- deployment environment accepts only keys the manifest declares `source: "tenant"`; a platform variable
  (`ESHOBE_*`) or an undeclared key is a 400 and nothing is written; values are capped at
  2048 characters.
- secrets are write-only: encrypted at rest, masked on every read (an `afterRead` hook the
  deploy job bypasses with a context flag), reported only as "set". A blank secret box
  means *unchanged*; «حذف مقدار ذخیره‌شده» is the explicit clear.
- runtime settings are generated from the manifest's closed schema and take effect immediately without a deployment;
- content selectors are generated from `contentSlots`, and every selected relationship is checked against the same tenant;
- the raw `site-theme-settings` collection's create/update are platform-only.

Environment values take effect on the next deployment. Runtime settings and bindings trigger
signed renderer revalidation on save. A value a newer manifest no longer declares is ignored,
not a deploy failure.

---

## 9. Routing through Caddy (`edge` mode)

`buildRoutingTable` (`src/deploy/routing.ts`) emits a route only for a deployment that is
`live`, in `edge` mode, on an `active` site whose primary domain is verified and still equal
to the deployment's `domain` — plus that site's *verified* aliases. It is served as
`GET /api/platform/routing` and rendered into `theme-routes.caddy`:

```caddy
map {host} {theme_upstream} {
	default ""
	acme.ir acme-ir-bazaar.sites.example.com
}
```

The Caddyfile's `@themed` matcher proxies non-API paths to `https://{theme_upstream}` with
the upstream's own `Host` and `X-Forwarded-Host: {host}`; every `/api/*` carve-out precedes
it, and `/admin*` on a customer domain stays a 404.

**Automatic regeneration.** When `THEME_ROUTES_FILE` is set, the web process rewrites the
file itself:

- requested after every transition that can change it — an edge deployment going live,
  stopping or being superseded (rollback and redeploy included), revert, and a site's
  status, primary domain, verification or verified aliases changing while it is themed;
  not requested for `direct` rows or sites with no deployed theme;
- coalesced for one second, then built from committed state on a fresh connection;
- written atomically (temporary file + rename) and skipped when no route changed;
- best-effort: a failure is logged and the previous map stays; nothing that requested it
  fails. The queue task also regenerates once a minute as a safety net (unchanged maps
  are not rewritten).

In `docker-compose.prod.yml` the map lives in the `theme_routes` volume: written by `web`
at `/app/theme-routes/theme-routes.caddy`, mounted read-only into Caddy at
`/etc/caddy/theme-routes/`, which runs with `--watch` and reloads when the adapted config
changes. A directory volume rather than a bind-mounted file, because a rename is invisible
through a single-file bind mount. The image seeds the volume with the committed empty map;
a missing import is a Caddy that will not boot, which is also why `theme-routes.caddy` is
committed.

**Without `THEME_ROUTES_FILE`** (a topology where the web process cannot write Caddy's
file) run the script from cron or after a deploy:

```sh
CMS_URL=https://admin.example.com PLATFORM_API_KEY=eshobe_live_… \
  node scripts/render-theme-routes.mjs /etc/caddy/theme-routes/theme-routes.caddy
```

It shares the renderer, exits non-zero without touching the file on any failure, and
needs `caddy reload` unless Caddy runs with `--watch`.

The srv1 production deployment (Coolify service) does not run the bundled Caddy; normal
production is `direct`, where Coolify/Traefik owns the domain. Legacy `edge` remains only
when `ESHOBE_LEGACY_CADDY_EDGE=1`.

---

## 10. Content changes reach the theme

`notifyRenderers` posts to every live deployment of the site at
`https://<application host>/api/revalidate` (the application's Coolify hostname — in
`edge` mode the customer domain's `/api/*` belongs to the CMS), signed with that deployment's own
`ESHOBE_REVALIDATE_SECRET`, plus the global `REVALIDATE_WEBHOOK_URL` fallback.

The v1 signature is `x-eshobe-signature: sha256=<hex HMAC-SHA256(secret, rawBody)>` — the
raw body only. `x-eshobe-timestamp` is sent but **not** signed. This differs from the
platform webhooks (`<timestamp>.<body>`) on purpose: deployed themes verify the published v1
scheme, and changing it would make every one of them reject every notice silently. A
timestamped signature is a v2 contract change, made in `THEME_API.md` first.
`tests/int/renderer-webhook.int.spec.ts` pins the exact bytes.

---

## 10b. Automatic theme showcases

A published package with `showcase.dataset` gets one platform-owned demo at
`https://<theme-key>.demo.bizamiz.ir`. It is not a `sites` row and has no tenant key;
see [`../operations/theme-showcases.md`](./theme-showcases.md) for the dataset contract, the
read-only runtime and the two-slot (candidate → public) cutover.

Operationally: syncing a package or marking an artifact `ready` queues reconciliation;
the `advanceShowcases` task builds the candidate, verifies the homepage,
`dataset.verifyPaths` and one media file, then moves the stable public hostname. Failed
updates leave the previous slot live and record `lastError` on `theme-showcases`.

## 11. Secrets

| Secret | At rest | Leaves the process |
|---|---|---|
| Coolify token (`deploy-targets.apiToken`) | AES-256-GCM, `src/lib/deploy/crypto.ts` | never; masked on read, blank = unchanged, `clearApiToken` to wipe |
| Tenant secret answers (`site-theme-settings.secretValues`) | AES-256-GCM | only into the Coolify environment at deploy time |
| Deployment site key | hash only (`api-keys`) | once, into the Coolify environment; revoked on stop/supersede |
| Revalidation secret (`site-deployments.revalidateSecret`) | AES-256-GCM | into the Coolify environment; field unreadable |

`ESHOBE_API_KEY` and `ESHOBE_REVALIDATE_SECRET` are runtime-only variables. Coolify's error
bodies and log tails are scrubbed (`scrubDetail`) before they reach a row. No API response
carries ciphertext. Rotating `DEPLOY_SECRET_KEY` (or `PAYLOAD_SECRET` when it is unset)
invalidates every stored token and tenant secret; there is no re-encryption job.

---

## 11b. Control-plane configuration

Read per call from the **web** process's environment. Every compose file passes `web` an
explicit allowlist, so a variable set on the Coolify service (or the portable compose) but missing from that list never
reaches the process. `docker-compose.srv1.yml` passes the four secrets below (blank by
default); the tuning variables use their defaults there.

| Variable | Needed for | Unset means |
|---|---|---|
| `ESHOBE_THEME_ARTIFACT_SECRET` | `registry_image` CI callbacks | Callback answers 503; no artifact can be registered, so no registry deploy can run. |
| `GITHUB_THEME_TOKEN` | Sync of a **private** theme repository (read-only PAT) | Sync of a private repo fails; public repos are unaffected. |
| `GITHUB_THEME_WEBHOOK_SECRET` | `POST /api/platform/theme-packages/github-webhook` | Webhook answers 503; manual sync still works. |
| `DEPLOY_SECRET_KEY` | Encrypting Coolify tokens and tenant secrets | Falls back to `PAYLOAD_SECRET`. Setting it later makes every stored value undecryptable (§11). |
| `DEPLOY_CMS_URL` | `ESHOBE_CMS_URL` given to themes. Must be reachable from the theme containers without a Host/SNI-routing proxy in between (internal network address); a change reaches running apps only on redeploy, and live rows report `needsRedeploy` until then | `NEXT_PUBLIC_SERVER_URL` |
| `DEPLOY_PUBLIC_SCHEME` | `http` for local Coolify only | `https`. |
| `DEPLOY_HEALTH_ATTEMPTS`, `DEPLOY_HEALTH_RETRY_MS`, `DEPLOY_HEALTH_BUDGET_MS`, `DEPLOY_HEALTH_DEADLINE_MS` | Tuning the promotion probe (§5) | 6 attempts, 5000 ms apart, 30 s per tick, 10 min overall. |
| `THEME_ROUTES_FILE` | Legacy `edge` only (§9) | Routes are rendered by the script instead. |
| `JOBS_AUTORUN` | Running the queue that advances deployments | Rows stay «در صف» unless «بررسی وضعیت» is pressed. |

### After a CMS upgrade

Schema changes to the deployment collections, and to anything Payload itself expects (the
Payload 3.90 upgrade added columns in `20261004_130000_payload_390_columns.ts`), ship as
migrations. In production the one-shot `migrate` service applies them before `web` starts,
and a failed migration keeps the new `web` from starting at all. A deploy console that
errors with `column … does not exist` after an upgrade means that step did not run against
this database (`pnpm payload migrate:status`).

---

## 12. Troubleshooting

| Symptom | Look at |
|---|---|
| Stays «در صف» | The jobs queue is not running (`JOBS_AUTORUN`, `src/instrumentation.ts`); «بررسی وضعیت» advances it by hand. |
| Stays «در حال بررسی سلامت» with «پوسته پاسخ نداد» in `lastError` | The application hostname does not resolve or refuses connections from the CMS. It is retried every minute and fails at the health deadline (§5); fix DNS/proxy and redeploy. |
| `failed` with «بررسی سلامت پاسخ 30x گرفت» | The declared `healthCheckPath` redirects. It must answer 200 itself. |
| CI registration answers 503 / 401 / 422 | 503: `ESHOBE_THEME_ARTIFACT_SECRET` is not in the web process (§11b). 401: the secret differs or the body was re-serialised after signing. 422: `repository` or `image` does not match the package row. See `theme-artifacts.md`. |
| CI registration answers 404 from a customer domain | `ESHOBE_CMS_URL` in the theme repo must be the control-plane origin; `/api/platform/*` is not routed on customer domains. |
| Production shows code that was not the reviewed commit | The deploy was made over the API without `ref`, or with `upgrade: true`, on a `coolify_build` package; those build `defaultRef` HEAD (§4). |
| `failed` with «تنظیمات پوسته کامل نیست» | A required tenant variable is empty — the customer fills it in «تنظیمات پوسته», then redeploy. |
| `failed` at verification with the domain message | The primary domain changed during the build. Verify the new domain, redeploy. |
| `failed` with «برای این کامیت هنوز تصویر آماده و تأییدشده‌ای وجود ندارد» | A registry-strategy package whose commit has no ready `theme-artifacts` row. The CI callback (see `../operations/theme-artifacts.md`) registers one; wait for the build or deploy the artifact that exists. A row that arrives without an artifact is repaired automatically at run time — this message now means the registry genuinely has nothing ready for that commit. |
| `failed` at re-pointing with Coolify «Validation failed» | The PATCH contract changed: `src/deploy/coolify.ts` `repointApplication` builds the body from Coolify's update-route allowlist; its doc comment records the shapes (digest pin as `repo@sha256` name + bare-hash tag). |
| Domain or application hostname 503 «no available server» | Coolify's container health check could not connect: apps get `health_check_host: 127.0.0.1` pinned for exactly this (IPv6 `localhost` → `::1` refused). If a container is unhealthy, its port binding is the next thing to check. |
| Live, but the customer domain shows the built-in site | `edge`: is the site's domain verified and equal to the row's `domain`? Is `theme-routes.caddy` current (`GET /api/platform/routing`, the web log's `theme routes:` lines)? Is Caddy running with `--watch`? |
| `needsRedeploy` in the console | §7 — the domain moved after the deploy. |
| «نسخهٔ جدید موجود است» never appears | Run a sync: the notice compares against the commit the last sync resolved. |
| A stop left a container running | The row's `lastError` says Coolify refused; press stop again. |
| Everything disappeared after a key rotation | §11 — re-enter the Coolify token and ask customers to re-enter secrets. |

---

## 13. Not built

Stated so nobody reads their absence as a bug:

- a customer-facing theme picker or deploy button (§1);
- deleting Coolify applications — the platform only stops them; the `removed` status
  records one an operator deleted by hand;
- automatic GitHub polling for new commits — a sync is the operator's action;
- ordering commits ("newer" vs "different") — `updateAvailable` means "different from what
  the package would deploy now";
- a timestamp-signed revalidation webhook (a v2 contract).

## Tenant runtime configuration boundary

Code, repositories, targets, deployment environment, promotion and logs remain operator
concerns. Site owners manage reusable branding, generic design tokens, manifest-declared
runtime options and content mappings. These values are delivered through `/api/site` and
updated without a Coolify rebuild; editor-facing presentation toggles must not use `env`.
