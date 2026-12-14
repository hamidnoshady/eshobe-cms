# Tenant domains and subdomains

Each **Site** is a tenant. A tenant may own one canonical hostname and up to 20
aliases; each alias must be verified before it can serve traffic. Hostname ownership is global across the CMS: no primary domain,
`www` name, campaign subdomain, or legacy domain can be attached to two sites.

## In the CMS

Open **Sites → a site**:

1. Enter the public canonical hostname in **دامنهٔ اصلی**. It may be an apex
   domain such as `acme.ir` or a subdomain such as `shop.acme.ir`. Do not include
   `https://`, a port, or a path.
2. Add `www.acme.ir`, `old-acme.ir`, `campaign.acme.ir`, and similar names under
   **دامنه‌ها و زیردامنه‌های فرعی** as needed.
3. Point each name in DNS to the production server.
4. A platform administrator checks the matching verification box only after the
   DNS record is in place. Caddy then obtains TLS on the first HTTPS request.

The primary hostname is the sole public URL emitted by the CMS: previews,
canonical tags, OG URLs, `robots.txt`, and sitemaps all use it. A verified alias
preserves the requested path and query string but responds with a permanent 308
redirect to the primary hostname. This prevents duplicate indexing and split
analytics. Pending aliases do not resolve a tenant and cannot request a
certificate. In `direct` (Coolify) mode the verified aliases are also attached to
the site's theme application in Coolify so that it serves TLS for them; the
application's own hostnames never include an unverified, stale, suspended,
ambiguous or cross-tenant alias.

Changing the primary hostname clears **دامنهٔ اصلی تأیید شده** automatically;
changing the hostname in an existing alias clears that alias's verification. The
new hostname must be checked again before it can receive TLS.

> DNS verification is intentionally a platform-admin action. A tenant can request
> an alias, but cannot turn an arbitrary `Host` header into an ACME certificate
> request.

## Tenant API (site API key)

A headless tenant can maintain *pending* aliases with its own `role: "site"` API
key. Send the key as `Authorization: Bearer eshobe_live_…`. A browser client calls
its tenant host; a trusted off-domain backend may call the control-plane API with
the same key. In both cases the application resolves the tenant from the key and
verifies it again.

```http
GET /api/site/domains
```

```json
{
  "primary": { "hostname": "acme.ir", "verified": true },
  "aliases": [{ "hostname": "www.acme.ir", "verified": true }]
}
```

```http
POST /api/site/domains
Content-Type: application/json
Authorization: Bearer eshobe_live_…

{ "hostname": "shop.acme.ir" }
```

The new alias is always returned as `verified: false`. A platform administrator
must verify it in the CMS after DNS is configured.

```http
DELETE /api/site/domains
Content-Type: application/json
Authorization: Bearer eshobe_live_…

{ "hostname": "shop.acme.ir" }
```

To change the canonical hostname, keep using the existing dedicated operation:

```http
PATCH /api/site/domain
Content-Type: application/json
Authorization: Bearer eshobe_live_…

{ "domain": "new-acme.ir" }
```

An alias cannot be promoted accidentally. Remove it first, then set it as the
primary hostname; this keeps the global hostname uniqueness rule intact.

## DNS and production proxy

The production Caddy configuration already has one catch-all customer-host block
and on-demand TLS. It calls the internal `GET /api/domain-check?domain=…` endpoint
before asking a certificate authority for any hostname. That endpoint returns 200
only when the hostname belongs to an **active, verified** tenant record; it is not
publicly exposed on the control-plane host.

For DNS:

- Use an **A/AAAA** record to the server IP for an apex domain (`acme.ir`) when
  your DNS provider requires it.
- Use a **CNAME** to the platform's public hostname, or an A/AAAA record to the
  server IP, for `www`, `shop`, and other subdomains.
- Do not point wildcard DNS at the server unless every individual hostname is
  still registered and verified in the CMS. Wildcard DNS alone does not authorise
  certificates: the Caddy ask endpoint is the authority.
- Keep the control-plane hostname (`CONTROL_PLANE_HOST`) out of tenant domains.

Development uses `*.localhost` names such as `acme.localhost`. They can be used
as a primary or alias for routing tests, but are intentionally never authorised
for public ACME TLS.

## Built-in CDN control plane (Cloudflare and ArvanCloud)

The platform includes CDN management in **زیرساخت → zoneهای CDN**. It is not a Payload plugin and it does not run in the tenant-facing API. A CDN provider token can create DNS records, change TLS and block traffic, so only authenticated platform administrators (superadmins) can save a connection, run a sync or purge cache. API keys of every kind, tenant users and customers cannot access it.

### One active edge provider per zone

Choose **either Cloudflare or ArvanCloud for a zone**. They are alternative authoritative DNS/reverse-proxy providers; routing one hostname through both is not a supported or safe configuration. A site can use a separate CDN zone for each independently delegated DNS zone, but each DNS zone may only belong to one CMS site.

### Safe setup sequence

1. Add the CDN zone with `active` off and enter a least-privilege provider token. The token is AES-256-GCM encrypted using `CDN_INTEGRATIONS_KEY` (or, as a fallback, `PAYLOAD_SECRET`), is write-only, and is never returned by the admin, REST, GraphQL or tenant APIs. Use a distinct `CDN_INTEGRATIONS_KEY` of at least 32 random characters in production.
2. Run `POST /api/cdn/sync` from an authenticated superadmin session with `{ "id": "<zone UUID>" }`. While inactive this only discovers the remote zone and its nameservers; it does not change DNS, TLS, cache or security settings.
3. If the zone does not exist, review the provider account and nameserver change, then explicitly select **ساخت خودکار zone اگر وجود ندارد** and activate the row. Cloudflare zone creation also requires its Account ID. Update registrar nameservers only after the provider reports them.
4. Add only the DNS records the CMS owns. The sync updates records whose provider IDs were previously recorded by CMS. It never deletes a remote record simply because a row was removed from the CMS, and Cloudflare records are marked `eshobe-cms:<zone>:<row>` so manually managed rules are not overwritten.
5. Confirm the canonical tenant domain in **سایت‌ها** only after DNS is live. Caddy's existing verified-domain control remains the source of truth for origin TLS/routing; CDN activation never makes an unverified tenant hostname routable.

A proxied record is limited to `A`, `AAAA` and `CNAME`, which carry HTTP/HTTPS only. MX, TXT and CAA records are rejected before an API call rather than being accidentally put behind the CDN.

### TLS, caching and security

- Use **Full (strict)** unless the provider and origin are deliberately configured otherwise. The Caddy origin needs a valid certificate for the hostname. CDN edge TLS does not eliminate the origin's TLS requirement.
- HSTS must be enabled only after every affected hostname works over HTTPS. In particular, `includeSubdomains` and preload are hard to reverse for browsers.
- The default caching policy respects origin `Cache-Control`. The CMS does not cache HTML, `/admin`, `/api`, or cookie-bearing responses by default. The optional static-assets policy only manages `/_next/static` and `/media` and leaves customer-created rules intact.
- A whole-zone purge is `POST /api/cdn/purge` with `{ "id": "<zone UUID>" }`; URL purge adds `"urls": ["https://example.com/media/a.jpg"]`. These responses are `Cache-Control: no-store`. Every sync/purge leaves a safe, immutable outcome in **رویدادهای CDN**; it contains action summaries only, never provider tokens or upstream response bodies.
- General TLS, HTTP redirect, Cloudflare zone security level, Arvan WAF mode and Arvan DDoS challenge mode are reconciled as configured. Custom firewall/WAF rules are owned by CMS only when the relevant entitlement is explicitly confirmed.

#### ArvanCloud origin TLS — `ssl.mode` is not a zone field

ArvanCloud has **no** zone-level `ssl.mode` field. Its `/ssl` endpoint carries only `https_redirect`, `tls_version` (edge) and HSTS. The origin side of TLS is realised **per DNS record** via `upstream_https`. The CMS therefore maps the provider-neutral desired mode onto `upstream_https` and never claims a zone-level field it does not have:

| desired `ssl.mode` | ArvanCloud `upstream_https` |
| --- | --- |
| `flexible` | `off` (edge HTTPS, HTTP to origin) |
| `full` | `on` (HTTPS to origin) |
| `strict` | `on` — **strict certificate validation is not exposed by the ArvanCloud API**, so it is reported as not fully verifiable rather than silently claimed |

An explicit **ArvanCloud → مقصد origin و TLS → HTTPS تا origin (`upstream_https`)** control wins over `ssl.mode`. The same panel can set an origin port and an origin Host header / SNI. The edge minimum TLS (`ssl.minimumTls`) is normalised to ArvanCloud's `TLSv1.2` form before it is sent. Each sync records an `origin-tls-mode` action so the mapping is visible rather than a silent no-op.

#### Per-zone origin override

The shared `cdn-accounts.originTarget` is the default origin for a zone's proxied records, but a zone may set its own **مقصد origin** (with a reason and timestamp) so two sites on different hosts or deployments do not share one IP. A tenant never chooses its origin: the self-service flow always resolves the account's target, and a per-zone override is operator-only.

#### Read-only discovery, connection test and diff (staff)

Several staff-only endpoints complement the mutating `POST /api/cdn/sync`:

| Route | What it does |
| --- | --- |
| `POST /api/cdn/zones/test-connection` `{ id }` | Validates the zone's credentials with a single read and records the outcome. Distinguishes a rejected token from a token that authenticates but cannot see the zone. Read-only at the provider. |
| `POST /api/cdn/zones/discover` `{ id }` | Reads the authoritative remote state — zone, nameservers, DNS records and settings — without mutating anything. The "import existing state" step before adoption or reconciliation. |
| `POST /api/cdn/zones/diff` `{ id }` | Dry-run preview: reads remote state and diffs it against the zone's desired state. Reports which records would be created (`new`), updated (`drifted`), already match (`in-sync`), are foreign and untouched (`external`), and which settings the provider does not support (`unsupported`). Read-only; the apply step is still `POST /api/cdn/sync`. |
| `POST /api/cdn/zones/health` `{ id, allowPrivateOrigin? }` | Runs the bounded origin/edge probe pipeline and returns an origin-vs-public readiness verdict. Catches a site answering 200 locally while the public CDN path is broken — in particular an origin serving a default Traefik certificate. Only probes the zone's own origin target and zone name; private origin addresses are refused unless `allowPrivateOrigin: true`. |
| `POST /api/cdn/zones/adopt` `{ id, providerRecordIds: string[] }` | Explicitly adopts foreign remote records into CMS management before sync will reconcile them. A remote record is only mutated by sync when the CMS owns it; adoption records that ownership. Records whose remote id is not present, or that would collide, are refused. Adoption writes an audit event (`operation: adopt`) to `cdn-events` recording what was adopted and what was refused. |
| `POST /api/cdn/zones/find` `{ account }` | Lists the zones the provider account already holds — the "find existing zone" step of the connection workflow. Read-only; returns only id/name/status, never credentials or records. |
| `POST /api/cdn/zones/connect` `{ account, remoteZoneId, site, zoneName }` | Connects an existing provider zone to a site: creates the CMS zone record that references the remote zone by its provider id, so the next sync reads (rather than creates) it. The zone name must be a hostname of the named site. `provisionIfMissing` is false — the zone already exists at the provider. |
| `POST /api/cdn/accounts/test` `{ provider, apiToken }` | Validates provider credentials before saving an account — the account wizard's "test" step. Lists the zones the token can see; a bad/expired token returns 409. Never persists anything. |
| `POST /api/cdn/accounts` `{ provider, apiToken, name, originTarget?, tenantSelfService? }` | Creates a platform CDN account; the collection's beforeChange hook encrypts the token on save and locks the provider. |

All are platform-staff only; no API key qualifies. Test/discover results are written to the zone's read-only operational fields (`lastConnectionTest*`, `lastDiscoverAt`) and surfaced in `GET /api/cdn/status`.

#### Origin/edge probe pipeline

`src/cdn/probe.ts` runs bounded, SSRF-guarded probes (DNS delegation, origin TCP, origin TLS with correct SNI, public CDN TLS) and classifies a default origin certificate (e.g. `TRAEFIK DEFAULT CERT`) as a failure rather than a healthy handshake. A site is `live` only when origin and public paths are healthy and no default certificate is served — the `graphite-arc.com` regression fixture (Arvan edge → srv1 proxy → theme) asserts this end to end.

#### Deployment readiness gate

`src/cdn/readiness.ts` joins the sync result and the probe verdict into a single ready/blocked decision. A deployment is not live until the desired state was applied (no blocked sync actions) and both origin and public paths answer with a real certificate — the gate surfaces which condition blocked it (sync not applied, origin invalid, public down, or a default certificate).

#### Traefik DNS-01 provisioning

`src/cdn/traefik.ts` generates the Traefik dynamic-config fragment for an ACME certificate issued via DNS-01 against the zone's own DNS provider. `zoneCertificateDomains` derives the cert domains from the zone apex and record names; `traefikDns01Config` wires the resolver and certificate. Pure config generation — the deployment pipeline writes it to the Traefik dynamic directory.

#### Provider capability matrix

`src/cdn/capabilities.ts` is the single source of truth for what each provider actually supports. ArvanCloud and Cloudflare are deliberately **not** treated as interchangeable: a control the provider's API does not expose is reported `unsupported` with an explanation rather than silently sent and claimed as applied. The diff endpoint returns the matrix for the zone's provider so the UI can disable unsupported controls with that explanation.

### Shared account and tenant self-service

The platform can hold one shared ArvanCloud account (`cdn-accounts`, `tenantSelfService`)
and create a zone for a customer's own apex domain. `POST /api/site/cdn/zone` checks the
zone name belongs to the calling site and that no other site holds a hostname inside it,
then writes the platform's proxied records (the site's hostnames → `originTarget`) and
queues one sync. A platform subdomain shared with sibling sites (`*.eshobe.com`,
`*.bizamiz.ir`) is deliberately **not** delegated as its own zone.

ArvanCloud API keys are sent verbatim in `Authorization` — the panel issues them as
`Apikey <key>`; the adapter accepts a bare key or that full value and never double-prefixes
it. ArvanCloud wraps every response in `{ data, message }`; `src/cdn/service.ts` unwraps it,
reads nameservers from `ns_keys`, and compares DNS record type/name case-insensitively
(Arvan stores `a`/`cname` lower-case while the CMS presents `A`/`CNAME`).

The tenant card and purge resolve the site's **primary** zone (`zoneName === site.domain`),
not whichever of a site's legacy zones the database returned first.

### Plans, premium capabilities and origin protection

Provider plans and token permissions vary. The **قابلیت‌ها و entitlement پلن** checkboxes are deliberately opt-in evidence that the platform has purchased/confirmed a capability. Without the relevant entitlement, advanced cache behavior that ignores cookies and custom WAF/firewall rules are reported as **blocked**, not silently attempted or claimed successful. This lets future platform premium plans use the same capability model without granting a paid provider feature by mistake.

Cloudflare API tokens should be scoped to the one zone and only the permissions needed (DNS edit, Zone settings edit, Cache purge, and Rulesets/WAF edit only if used). ArvanCloud uses the CDN API key associated with that domain/account. Rotate either token by entering a new value; leave the field empty to retain the prior encrypted value, or use the explicit clear checkbox to remove it.

Finally, CDN proxy mode does **not** itself prevent direct requests to the origin IP. At the network firewall/load-balancer layer, allow only Cloudflare or ArvanCloud published edge ranges (plus required health-check/administration paths) to reach ports 80/443. Keep that list maintained from the provider's official IP ranges; do not trust a client-supplied `X-Forwarded-For` header.

### The shared CDN account (one connection for every zone)

A superadmin enters the platform's ArvanCloud or Cloudflare account once, in **زیرساخت → CDN — حساب‌ها** (`cdn-accounts`). The token gets the same treatment as a zone token (AES-256-GCM with `CDN_INTEGRATIONS_KEY`, write-only, masked on every read, blank on save means unchanged) and the collection is platform-admin only on every operation. A zone then picks that account in its **حساب CDN سراسری** field instead of carrying a token of its own; a zone's own token, if set, still wins. Disabling the account stops every zone that uses it from syncing or purging. An account cannot be deleted while a zone names it, and its provider cannot change after creation.

For Cloudflare this is an **account-level** token (Zone:Edit, DNS:Edit, Zone Settings:Edit, Cache Purge) because it must reach zones that do not exist yet. That is a wider blast radius than one token per zone, and the boundary that contains it is in code: every tenant route finds the zone from the site key, never from a request value.

### Tenant self-service

Turn on **سلف‌سرویس مشتری** on the account (at most one per provider). It is refused until the account has a working token, an **origin target** (the platform's IP; Cloudflare also accepts a hostname, Arvan does not because the apex cannot be a CNAME there) and, for Cloudflare, the Account ID. Then a site key may:

| Route | What it does |
| --- | --- |
| `GET /api/site/cdn` | Status, nameservers to set at the registrar, records. With no zone, `selfService` lists the providers on offer. |
| `POST /api/site/cdn/zone` `{ zoneName, provider? }` | Creates the site's zone on the shared account. `zoneName` must be one of the site's own hostnames or its immediate parent (`www.acme.ir` → `acme.ir`), and no other site may hold a hostname inside it. One zone per site. |
| `PUT /api/site/cdn/records` `{ records: [...] }` | Replaces the tenant's **own** records (A/AAAA/CNAME/MX/TXT/CAA). Always DNS-only, at most 50, and never the name of a platform record. A removed row is deleted at the provider if the CMS created it. |
| `POST /api/site/cdn/sync` | Re-check (did the registrar pick up the nameservers?). Once a minute. |
| `DELETE /api/site/cdn/zone` | Detaches the zone. Nothing changes at the provider; move the nameservers back first. |

What the tenant cannot do: choose the origin (the platform writes proxied records for the site's hostnames, pointing at the origin target only), proxy a record of its own, or change TLS, cache, HSTS, WAF or security rules — a tenant-created zone takes the collection's defaults (Full strict, respect origin cache) and the operator can still edit it. Operator-created zones stay read-only to the tenant apart from purge.

Writes answer `202`: provider calls run in the `cdnZoneSync` job (every minute, five zones per tick), not in the request. A failed sync is recorded on the zone (`lastSyncOk: false`) and in **رویدادهای CDN**, and is not retried until the tenant asks again. These routes are site-key routes used by the POS builder over the control plane's own `Host`, so like the existing `/api/site/cdn` they have no Caddy carve-out.

## Deployable themes and DNS

**تأیید DNS** and **انتشار پوسته روی دامنه** are separate steps:

- Verifying the primary hostname only proves the customer pointed DNS correctly and allows TLS on that name.
- Production theme publish (`lane=production`) additionally requires a verified primary domain and attaches the theme on Coolify/Traefik to that hostname.
- Until publish completes, the site may still be served by the built-in renderer even when DNS is verified.

Changing the primary hostname resets verification and marks production deployments as needing redeploy; the Coolify application identity (`theme-bindings`) is preserved — only domains on the existing app are updated after a successful redeploy.
