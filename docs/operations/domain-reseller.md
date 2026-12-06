# Built-in IRPower / ResellerArea domain reseller

The CMS contains a server-side adapter for the [IRPower ResellerArea API document](https://reseller.irpower.com/files/resellerarea-api.pdf). The platform owns the registrar account. A site owner uses a site API key against the CMS; they never receive the platform's `X-Api-Key`, endpoint credential, or another tenant's rows.

## Important limits of the supplied provider contract

The supplied ResellerArea document describes the following registrar commands:

- `RegisterDomain`, `TransferDomain`, `RenewDomain`;
- `GetDomainNameServers`, `UpdateDomainNameServers`;
- `GetDomainLockStatus`, `UpdateDomainLockStatus`, `GetDomainTransferCode`;
- child nameserver add/update/remove;
- `GetContactInfo`, `IsValidTransfer`, `GetDomainWhoisInfo`, and `UpdateDomainWhoisInfo`.

It does **not** describe a dedicated availability/`CheckDomain` command, nor TLD/wholesale price lookup, domain expiry, or order/provisioning status. The CMS consequently does not claim to know those facts:

- **Availability is checked against the registry's public source**, not the reseller account: IRNIC WHOIS on `whois.nic.ir:43` for `.ir` and its sub-zones, RDAP (`rdap.verisign.com` for com/net, `rdap.org` otherwise) for everything else. `GetDomainWhoisInfo` only knows names the reseller account already holds — it answered “does not exist” for live external domains — so it is not used to declare a name available. A timeout, rate limit or unrecognised answer is `unknown`, never `available`. See `GET /api/site/registrar/search` below.
- `GET /api/site/registrar/quote` is a **price-only** route and does not call the provider; its `availability` reflects this platform's own workflow rows only. Use `…/search` to actually check a name.
- A superadmin maintains the wholesale annual price in the global **کاتالوگ TLDهای نمایندگی** collection. The CMS applies the global registration/transfer/renewal margin configured in **نمایندگی دامنه** and snapshots both cost and selling price when a request is made.
- A `success: true` from `RegisterDomain`, `TransferDomain`, or `RenewDomain` becomes `providerAccepted`, not `active` and not `paid`. The provider contract does not give a status/expiry confirmation command. A platform operator may set a domain to `active` after independently verifying it.

When IRPower supplies availability, price, expiry, or status commands, add them to `src/domain-reseller/service.ts` and replace the manual/unknown projections above; do not infer endpoint names from a different reseller API.

## One-time platform setup

1. Sign in as a platform admin and open **زیرساخت → نمایندگی دامنه**.
2. Enter the IRPower/ResellerArea HTTPS endpoint (the documented default is `https://resellerarea.net/api`) and the platform `X-Api-Key`. For credential-exfiltration protection, the CMS accepts only `resellerarea.net`/its subdomains or `irpower.com`/its subdomains.
3. Enter three global profit percentages: registration, transfer, and renewal. They apply to all sites.
4. Add each sellable suffix to **زیرساخت → کاتالوگ TLDهای نمایندگی**, with its annual wholesale registration, transfer, renewal costs and currency. `pnpm seed:domain-tlds` seeds the initial IRPOWER Slab E list; existing rows are left untouched unless `--update-existing` is passed.
5. Only then turn on **فروش دامنه فعال است**.

The API key is AES-256-GCM encrypted at rest. Its form field is write-only after saving, it is omitted from normal Local/REST/GraphQL reads, and only `resellerConfiguration()` temporarily obtains the plaintext immediately before a server-to-server call. Set `DOMAIN_RESELLER_KEY` to use a dedicated sealing key; otherwise the deployment's `PAYLOAD_SECRET` is used.

The endpoint for the IRPower panel is `https://reseller.irpower.com/api` (the same contract as `https://resellerarea.net/api`). `https://reseller.irpower.com/` is the HTML login portal and returns HTML for every command.

`DOMAIN_DEFAULT_NAMESERVERS` (default `l.ns.arvancdn.ir,w.ns.arvancdn.ir`) is used when a register/transfer request omits nameservers, so a caller only has to send the registrant contact. The platform's CDN zone serves those nameservers. `DOMAIN_RESELLER_TIMEOUT_MS` defaults to **30 s** because WHOIS/registration calls can take 10–15 s.

## Tenant API

Every route below requires `Authorization: Bearer <site API key>`. No request accepts a `site` id in its body — the key names the tenant.

Two deliberate exceptions, and only two: **`GET …/quote` and `GET …/search` also accept a platform key.** Neither places an order nor writes a row, and both return the platform's own catalogue price plus the platform's own margin, so the price is the same answer for every caller. The builder (the POS/accounting platform) prices a domain at the first step of its site-building wizard — before the site, and therefore its site key, exists at all. A platform key gets the coarser availability answer, because `managedHere` ("this site already manages this domain") has nothing to compare against without a site. Ordering, listing and management stay site-key only: pricing is widened, committing is not.

### Search: is this domain free, and what does it cost?

```http
GET /api/site/registrar/search?domain=example.ir&period=1
Authorization: Bearer eshobe_live_...
```

The step before buying. One round trip answers all three questions a purchase screen has — availability, price, and *which* operation is actually possible — so the UI never has to guess:

```jsonc
{
  "ok": true,
  "domain": "example.ir",
  "tld": "ir",
  "period": 1,
  "availability": "registered",
  "availabilityMessage": "…",
  "checkedWithRegistrar": true,
  "operations": ["transfer"],
  "quotes": { "transfer": { "price": 92000, "currency": "IRT", "…": "…" } },
  "resellerEnabled": true
}
```

| `availability` | Meaning | `operations` |
| --- | --- | --- |
| `available` | The registrar explicitly reported no registration for this name. | `register` |
| `registered` | WHOIS returned contacts, so the name is taken. | `transfer` |
| `managedHere` | This same site already has the domain in the platform workflow. | `renew` (only in `providerAccepted`/`active`) |
| `reservedInPlatform` | Another tenant is mid-workflow on this name. No owner, state, or registrar call is exposed. | none |
| `unknown` | Not verified: selling disabled, unconfigured credential, provider outage, or an unrecognised rejection. | `register`, `transfer` |

`checkedWithRegistrar` says whether a WHOIS call actually happened, so a UI can distinguish “checked, and it is taken” from “nobody asked” instead of parsing the message. `renew` is offered only for a domain this platform registered for this site, because the document restricts `RenewDomain` to the reseller account's own domains.

Nothing is written and nothing is reserved by searching. Local rows outrank the registrar: a name another tenant is working on is answered from the database with no provider call at all, so the probe cannot be used to confirm or time another tenant's domain.

Searches are throttled per API key (`DOMAIN_SEARCH_RATE_LIMIT`, default 30 per `DOMAIN_SEARCH_RATE_LIMIT_WINDOW_MS`, default 60s), answering `429` with `retry-after`: the WHOIS call spends the platform's own registrar account, so an unthrottled `?domain=` parameter would be a way for one tenant to exhaust it.

`POST /api/site/registrar/domains` re-runs the same check before it commits: a `register` for a name WHOIS proves is registered, and a `transfer` for a name that is not registered at all, are refused with `409` and the operation list that *would* work. Only a certain answer blocks — an `unknown` probe never becomes an outage of the order path.

### Quote workflow

```http
GET /api/site/registrar/quote?domain=example.ir&operation=register&period=1
Authorization: Bearer eshobe_live_...
```

`operation` is one of `register`, `transfer`, `renew`; `period` is an integer from 1 to 5. The result contains a manual-catalogue quote, currency, source cost, applied margin, and final price, plus the local-only availability state described above. If the suffix is absent or disabled, the CMS refuses the request rather than guessing a price. This route makes no provider call and is not rate limited; `…/search` is the one that checks a name.

### Create and submit a billable request

```http
POST /api/site/registrar/domains
Authorization: Bearer eshobe_live_...
content-type: application/json

{
  "operation": "register",
  "domain": "example.ir",
  "period": 1,
  "nameservers": ["ns1.example.net", "ns2.example.net"],
  "contact": {
    "first_name": "…",
    "last_name": "…",
    "email": "…",
    "phone": "…",
    "address": "…",
    "city": "…",
    "state": "…",
    "postcode": "…",
    "country": "IR"
  },
  "fields": {
    "irnic_holder_handle": "…",
    "irnic_admin_handle": "…",
    "irnic_tech_handle": "…",
    "irnic_bill_handle": "…"
  }
}
```

`contact` and `fields` use the spelling documented by ResellerArea. For a `.ir` request, `irnicHandles` may also contain the documented IRNIC handle fields; the CMS merges it into provider `fields` (explicit `fields` values win). `TransferDomain` also accepts `eppCode`; it is forwarded as `epp_code` in that one provider request and is **never persisted, returned, or audited**. Register/transfer require one to five nameservers. Renewals use only the existing assigned domain, the period, and the price catalogue.

The selected policy is immediate submission: after the CMS creates its local request record it sends the provider command using the platform account. This can consume the platform reseller balance. The local operation still has `paymentState: "pendingIntegration"`; another payment platform must later connect a real payment/settlement state, and neither browser completion nor the registrar's successful command may be treated as payment confirmation.

Read the local safe lifecycle:

```http
GET /api/site/registrar/domains
GET /api/site/registrar/operations
Authorization: Bearer eshobe_live_...
```

A provider rejection becomes `failed`; no raw provider payload, contacts, platform key, or transfer authorization code is saved in the audit record.

### Manage an assigned domain

```http
POST /api/site/registrar/manage
Authorization: Bearer eshobe_live_...
content-type: application/json

{ "id": "<reseller-domain UUID>", "action": "nameservers.update", "nameservers": ["ns1.example.net", "ns2.example.net"] }
```

Only domains for the key's own site in `providerAccepted` or manually confirmed `active` state can be managed. Supported `action` values map directly to documented provider commands:

| CMS action | Provider command | Additional request fields |
| --- | --- | --- |
| `nameservers.get` | `GetDomainNameServers` | — |
| `nameservers.update` | `UpdateDomainNameServers` | `nameservers: string[]` |
| `lock.get` | `GetDomainLockStatus` | — |
| `lock.update` | `UpdateDomainLockStatus` | `lockStatus: boolean` |
| `transfer-code.get` | `RequestDomainEPP` | — |
| `child-nameserver.add` | `AddDomainChildNameServer` | `nameserver`, `ip` |
| `child-nameserver.update` | `UpdateDomainChildNameServer` | `nameserver`, `currentIp`, `newIp` |
| `child-nameserver.remove` | `RemoveDomainChildNameServer` | `nameserver` |
| `irnic-contact.get` | `GetContactInfo` | `irnicHandle` |
| `transfer.validate` | `IsValidTransfer` | `transferType`, and for `OwnerTransfer`, `transferContacts.holder/admin/tech/bill` |
| `whois.get` | `GetDomainWhoisInfo` | — |
| `whois.update` | `UpdateDomainWhoisInfo` | `contacts.registrant/administrative/technical/billing` |

WHOIS contacts and a transfer code are returned only for this site's key and are not included in the safe event log. The API document contains conflicting field spellings in a few tables/examples; the adapter follows its cURL examples: `epp_code`, `transfer_type`, `irnic_handle`, `lock_status`, `current_ip`, `new_ip`, and `administrative`.

## Attaching a registered domain to the website

A registrar request does not give Caddy/TLS permission to serve a hostname. After the nameservers and DNS are verified, use the established site-domain workflow to add it as a pending alias or change the canonical hostname. A platform admin must verify the DNS/TLS mapping before the platform serves the new host. This separation prevents a pending transfer or failed registration from becoming a web-serving hostname.

## Operations and safety

- Collections `reseller-domains`, `reseller-domain-operations`, and `reseller-domain-events` are tenant-scoped through the multi-tenant plugin. The cross-site relationship check in the endpoint is an additional hard boundary.
- `domain-reseller-products` and the `domain-reseller` global are platform-admin only; a site's key sees a derived quote, never wholesale catalogue rows or margins.
- Management calls run only on the server and use `POST` JSON plus `x-api-key`, as prescribed by the provider document. Provider request bodies are not logged and cross-origin redirects are rejected rather than forwarding the API key.
- `DOMAIN_RESELLER_TIMEOUT_MS` limits a provider call (default 10 seconds; allowed range 1–60 seconds). A timeout becomes a failed local request that an operator can investigate safely.

## The site's CDN zone, from the tenant's side

Two read-mostly routes exist alongside the registrar ones, for the same caller and
the same reason — the builder walks an owner through putting their new site behind
ArvanCloud and needs facts it cannot invent:

```http
GET  /api/site/cdn          # this site's zone: provider, status, nameservers, records
POST /api/site/cdn/purge    # empty this site's own edge cache ({ "urls": [...] } optional)
POST /api/site/cdn/zone     # create/adopt the site's own zone on the shared account
POST /api/site/cdn/sync     # ask for a re-check of a tenant-managed zone
```

Both require this site's own key (a platform key is refused: a zone belongs to one
tenant, and only that tenant reads it). `GET` selects a narrow projection rather than
the document, so adding a credential field to `cdn-zones` later cannot make it
observable here; a site with no zone answers `configured: false` rather than 404,
because "is there a zone yet?" is exactly the question being asked.

Creating a zone and writing DNS, TLS or WAF state at the provider stay platform-staff
work behind a superadmin session (`POST /api/cdn/sync`, which refuses every API key
including a platform one). Purge is the one CDN write a tenant gets, and only on an
active zone: it drops cached copies of that site's own pages and touches nothing else.

Neither route is carved out in the `Caddyfile`, exactly like the registrar routes: they
are reached from the builder's server against the control-plane origin, never from a
customer domain, so they fall through to `@control_plane_paths` there and 404.
