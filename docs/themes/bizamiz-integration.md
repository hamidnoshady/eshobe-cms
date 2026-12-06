# Bizamiz integration contract

This page is the ownership map between a **theme**, the **CMS** and the **Bizamiz platform**
(POS, accounting, site builder). It lists only integrations with a released contract and a
fixture in one of the two repositories. A proposed feature is not listed as supported.

Canonical detailed pages:

- [CMS API](./cms-api.md) — theme reads, checkout, media, routing.
- [Café menu](./cafe-menu.md) — theme-side café behavior.
- [../integrations/cafe-menu.md](../integrations/cafe-menu.md) — POS sync/events/state.
- [../operations/platform-control-api.md](../operations/platform-control-api.md) — operator API.
- [../integrations/billing-integration.md](../integrations/billing-integration.md) — plans/entitlements.
- [../integrations/torob-product-api.md](../integrations/torob-product-api.md) — Torob catalogue feed.

---

## 1. Feature and ownership matrix

| Integration | Direction | Status | Contract |
| --- | --- | --- | --- |
| Site/content reads | theme → CMS | released | `GET /api/site`, Payload REST, `contractVersion: 1` |
| Media | theme/browser → CMS | released | `/api/media/file/*`, `GET /api/site` → `media` |
| Checkout + PSP | browser → CMS → PSP | released | `POST /api/checkout`, `/api/checkout/callback`, `GET /api/checkout/receipt` |
| Shipping quote | browser → CMS | released | `/api/checkout/shipping-regions`, `/shipping-quote` |
| Store order accounting | CMS → POS | released | `cms-store-order-contract/v1` (`order.paid`/refund/cancel) |
| Café menu sync | POS → CMS | released | `PUT /api/site/cafe-menu/{categories,products}/:sourceId`, media |
| Café order intake | CMS → POS | released | `order.submitted` event / poll |
| Café state write-back | POS → CMS | released | `PATCH /api/site/cafe-orders/:orderId/state` |
| Provisioning + owner bridge | POS console → CMS | released | `/api/platform/*` (platform key/session) |
| Embedded editing | POS console → CMS → browser | released | `/api/platform/sites/:id/embed-session`, `/api/embed/enter` |
| Theme deployment + artifacts | CMS → Coolify/GHCR | released | manifest, `theme-artifacts`, `site-deployments` |
| Billing / entitlements | POS → CMS | released | `contracts/billing-contract/v1` |
| Torob product feed | CMS → Torob | released | platform Torob routes, `torob-product-api.md` |
| WordPress/WooCommerce import | CMS ← WP/Woo | released | migration center, `wordpress-woocommerce-migration-matrix.md` |
| CRM / Growth | — | **no released contract** | do not claim or stub it in a theme |

Ownership rules:

- **Theme:** rendering, client-side draft state, form collection, accessibility, cache
  receiver. It never prices, discounts, validates stock or marks an order paid.
- **CMS:** tenant resolution, content, product/price/stock/coupon authority, order and
  payment state, receipt signature, menu mirror, theme settings, deployment.
- **POS/platform:** menu source of truth, recipe/ingredient inventory, café fulfilment,
  accounting import, plans/invoices, operator console.
- **PSP:** money movement and server-to-server confirmation. A browser return is never proof.

---

## 2. Authentication and trust boundaries

| Caller | Credential | Reaches | Never |
| --- | --- | --- | --- |
| Visitor/browser | none (Host) | public reads, public checkout/form-submissions on a carved-out path | `/api/platform/*`, drafts, another tenant |
| Theme server | `ESHOBE_API_KEY` (`eshobe_live_…`) | its own site's reads and allowed writes | platform routes, another site, browser bundle |
| Theme revalidation receiver | `ESHOBE_REVALIDATE_SECRET` | verify CMS renderer webhook | CMS writes |
| POS sync worker | site API key | cafe-menu sync, order fetch, state write | another site |
| POS operator console | `role: "platform"` key or platform-admin session | `/api/platform/*` | a site key's authority is narrower, deliberately |
| CMS → POS order event | HMAC-SHA256 raw body, `x-eshobe-signature` | `order-events` ingest | replay as a new order (deliveryId dedupe) |
| CMS → theme revalidation | HMAC-SHA256 raw body, `x-eshobe-signature` | `/api/revalidate` | a timestamped signature (that is v2) |
| CMS platform webhook | HMAC over `<timestamp>.<body>` | subscriber | the renderer contract |
| PSP → CMS | provider server-to-server API | confirm payment | a query/body flag deciding `paid` |

Least privilege:

- A site key is server-only. It is never in HTML, client JS, a log line or a public env.
- A platform key is the deployment's root credential. Do not put it in a theme or a POS
  tenant app.
- `ESHOBE_RECEIPT_SECRET` is a tenant secret (equal to the CMS `PAYLOAD_SECRET`); it is
  write-only in «تنظیمات پوسته» and never returned by an API.
- Theme artifact registration uses `ESHOBE_THEME_ARTIFACT_SECRET` in **CI**, not the runtime.

---

## 3. Money, stock and settlement

- Money is integer minor units of the **site's** currency. An order snapshots its currency;
  a later currency change does not rewrite pending orders.
- The CMS recalculates every line, discount, shipping and fee. A submitted price is ignored.
- Stock settlement happens in the CMS on the `paid` boundary. A café order decrements no CMS
  stock; POS-managed products are `externalInventory` and are skipped individually.
- A refund/cancel after `paid` emits `order.refunded`/`order.cancelled`; the POS voids the
  imported sale through a closed-order amendment (no re-import).
- Billing (plans, invoices, wallets) is the platform's; the CMS enforces a cached entitlement
  projection and reports usage. A CMS write cannot grant a paid feature.

---

## 4. Events and polling

### Store order → accounting

- Event: `order.paid` (and `order.refunded`/`order.cancelled` after a paid order).
- Push: `POST /api/cms/order-events`, HMAC over the **raw body**, `x-eshobe-signature`.
- Body: `{ siteId, deliveryId, event: "order.paid", order: { …full order, status: "paid" } }`.
- Poll: `GET /api/platform/events?since=&limit=` on the CMS, cursor, then fetch the order by
  `data.orderId` with the site key.
- Dedupe: `(connection, deliveryId)`; a replay returns the existing import.
- v1 does not cover refunds in the push contract; the platform handles them separately.

**Do not point a stock CMS webhook subscription at `/api/cms/order-events`.** CMS webhooks
sign `<timestamp>.<body>` and send the platform-event JSON, while the POS ingest expects the
`cms-store-order-contract/v1` body signed over the raw body only. Use the poll path or a
bridge that translates both.

### Café order → kitchen

- Event: `order.submitted`, once per created order, `pending` or paid.
- Payload: `{ orderId, reference, eventVersion: 1, serviceMode, tableToken, fulfillment,
  paymentProvider, paymentStatus, total, currency }`.
- The POS fetches the full order with its site key; only identity/state travel.
- Dedupe: event `id` (`order:submitted:<orderId>:<createdAt>`) or `data.orderId`.
- `order.paid` for a counter settlement is **suppressed**; the POS's own write-back must not
  echo back as a payment.

### State write-back

`PATCH /api/site/cafe-orders/:orderId/state` with `kind: fulfillment | counter_payment | payment`.
Fulfilment transitions are ordered; rejection/cancellation/service are terminal. A counter
payment must equal the stored total in minor units. Online payment state is written only from
a verified provider confirmation.

### Platform webhooks

Subscriptions on the CMS `webhooks` collection deliver `{ event, id, data, … }` with
`x-eshobe-timestamp` and an HMAC over `<timestamp>.<body>`. Replay resends the stored bytes.
A webhook naming a site hears only that site's events. The renderer webhook is the one
exception: raw body only (see [cms-api.md](./cms-api.md) and the revalidation section).

---

## 5. Compatibility fixtures

Change a wire shape only with a fixture on both sides:

| Contract | CMS fixture | POS fixture |
| --- | --- | --- |
| Store order platform event | `tests/fixtures/store-order-contract/order-paid-platform-event.json` | `contracts/cms-store-order-contract/v1/fixtures/order-paid-platform-event.json` |
| Store order push notice | same directory (`order-paid-notice`) | `contracts/cms-store-order-contract/v1/fixtures/order-paid-notice.json` |
| Café order submitted | `tests/fixtures/store-order-contract/order-submitted-platform-event.json` | café intake tests |
| Review renderer | `tests/int/store-order-contract.int.spec.ts` | platform contract tests |

The CMS's `tests/int/store-order-contract.int.spec.ts`, `cafe-order-rules.int.spec.ts`,
`renderer-webhook.int.spec.ts` and `headless.int.spec.ts` pin the producer side; the POS's
contract tests pin the consumer. A one-sided change is a breaking change.

---

## 6. Sandbox and staging verification

- Use a staging site with a test product/menu item and a sandbox gateway. No production money.
- Verify the **event**, not only the UI: the POS inbox has one order, one import, the right
  reference and amount; a replay does not duplicate.
- Verify a counter-payment café order creates an order with `paymentProvider: counter` and
  no `order.paid`.
- Verify a state write is idempotent (`already_applied`) and a stale/conflicting write is
  refused (`409 state_conflict`).
- Verify a failed receiver does not fail the CMS write (best-effort) and that a poll cursor
  recovers the missed event.
- Record the site id, order id, event delivery id, dataset revision and image digest.

---

## 7. Optional integrations — only where released

- **Torob**: catalogue feed via the platform Torob routes; no checkout/order contract.
- **WooCommerce migration**: one-way import into the CMS with provenance and a redirect map.
  Imported orders are historical records, not live operations.
- **CRM/Growth**: no released contract in this repository. Do not add theme calls or claim
  support; open a contract issue first.
- **Payments**: ZarinPal is implemented in both CMS and POS; Digipay/SnappPay/TorobPay are
  CMS storefront gateways. A theme only discovers methods; it never holds PSP credentials.
