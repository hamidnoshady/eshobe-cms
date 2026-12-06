# Retail shop profile

A catalogue-first storefront: products, variants, cart, checkout, payment and (optionally)
shipping. It uses site type `store` and the CMS's native checkout. The CMS is the authority
for product price, stock, coupons and order state; the theme is a renderer and a form.

Reference implementation: [`hamidnoshady/cms-shop-theme1`](https://github.com/hamidnoshady/cms-shop-theme1)
(Next.js App Router, manifest key `cms-shop-theme1`, showcase dataset `retail`).
This repository also contains a **separate WordPress theme distribution** at its root; the
CMS pipeline is the Next.js app (`app/`, `lib/`, `Dockerfile`, `eshobe.theme.json`). Do not
mix the two release trains (see §9).

---

## 1. Scope and features

| Feature | Required | Activation |
| --- | --- | --- |
| Product catalogue + detail | yes | published `products` |
| Category / archive listing | yes | `categories` and product `terms` |
| Product variants (size/colour) | yes | `productType: variable` + `variations[].key` |
| Cart (client draft) and buy-now | yes | `items[]` request to `/api/checkout` |
| Payment discovery | yes | `GET /api/site` → `payments.methods` or `/api/payments/methods` |
| Checkout + gateway callback | yes | `POST /api/checkout` |
| Signed receipt | yes | `ESHOBE_RECEIPT_SECRET` (site theme setting) |
| Shipping destination/method picker | optional | `GET /api/site` → `shipping.enabled` |
| Postrate live rates | optional | shipping method `rateSource: postrate` + tenant key |
| Coupons | optional | `coupons` collection; **single-item checkout only** |
| Wishlist/account | optional | theme-local; no CMS contract |
| Forms/contact | optional | form builder, as in the standard profile |

---

## 2. Versions and first run

See [stack.md](./stack.md#1-version-matrix). The reference declares Node >= 20, Next ^16.5.0,
React ^19.3.1 and a Dockerfile on `node:22-alpine`. The repository carries `bun.lock` but
the Dockerfile and CI install with npm when a `package-lock.json` exists and otherwise fall
back to `npm install`; that is a reproducibility gap, documented as a pilot follow-up rather
than copied into a new theme.

```bash
git clone https://github.com/hamidnoshady/cms-shop-theme1.git my-shop
cd my-shop
npm ci                                   # or npm install in the current reference
npm test                                 # includes the manifest contract test
cp .env.example .env
npm run dev                              # http://localhost:3000
```

With `ESHOBE_CMS_URL` empty the reference serves a built-in mock of the Payload API, which
is useful for layout work and **not** evidence of integration. Point it at a staging CMS and
set `ESHOBE_API_KEY` (server-only) to exercise real reads and writes.

`DOCKER_BUILD=1` switches `next.config.ts` to `output: 'standalone'`; the image copies
`public/` and `.next/static` into the standalone tree.

---

## 3. Routes

| Route | Purpose |
| --- | --- |
| `/` | Storefront home from the bound `homePage` |
| `/shop` | Catalogue / archive |
| `/products/<slug>` | Product detail, variant picker, buy-now |
| `/cart` | Client cart, quantities, coupon, shipping picker |
| `/checkout` | Address + method + buyer details |
| `/checkout/<orderId>?r=<sig>` | Signed receipt |
| `/account`, `/wishlist` | Optional theme-local surfaces |
| `/about`, `/contact` | Bound pages and form |
| `/api/health`, `/api/revalidate` | Local health and invalidation |
| `/api/checkout/*` | Same-origin proxy to the CMS (when `proxiesApi: true`) |

The theme proxies the reserved CMS paths; it does not reimplement them. In a same-domain
deployment the browser calls `/api/checkout` on the shop's own origin, and the proxy forwards
to `ESHOBE_CMS_URL` preserving `Host`. Reads may use `fetch`; **visitor writes must use
`node:http`** because `fetch` drops a `Host` header (see [cafe-menu.md](./cafe-menu.md) §5.1).

---

## 4. Catalogue and product contracts

### 4.1 Listing

```http
GET /api/products?where[_status][equals]=published&limit=24&sort=-createdAt&locale=fa&depth=1
GET /api/products?where[slug][equals]=clay-vase&locale=en&depth=1&limit=1
GET /api/categories?where[slug][equals]=home&locale=fa&depth=1
```

Render by `productType` (absent means `simple`):

- `simple` — buy `product.id` at `product.price`.
- `variable` — show attributes (`attributes[].key` → `variations[].attributeValues`), each
  variation's own price, image and stock; submit `variations[].key` as `variation`. Never
  submit the array index or the label.
- `grouped` — render `groupedProducts` as individual products; the group is not purchasable.
- `external` — render `buttonText` linking to `externalUrl`; checkout refuses it.

Prices are integer minor units of the **site's** currency (`store.currency`). Always use
`formatPrice(minor, currency, locale)`; never hardcode Toman or Rial. `compareAtPrice` is a
display value, not a discount calculation.

Stock display follows the CMS decision: a tracked product with no inventory figure is
unavailable, `inventory === 0` is sold out, and `trackInventory: false` is not “infinite” —
it is simply not counted. Availability is re-checked at checkout; display is not authority.

### 4.2 Cart and buy-now

Both are the same request shape. Buy-now sends one line; the cart sends `items[]` (1–50):

```http
POST /api/checkout
Host: shop.example
Content-Type: application/json

{
  "items": [
    { "product": "<uuid>", "quantity": 2, "variation": "red-large" }
  ],
  "retailCheckoutId": "cart-7f1c2b9e-...",
  "couponCode": "WELCOME10",
  "name": "علی رضایی",
  "phone": "09121234567",
  "email": "ali@example.com",
  "note": "لطفاً قبل ارسال تماس بگیرید",
  "locale": "fa"
}
```

- The legacy single-product form `{ product, quantity, variation, couponCode, ... }` remains
  supported. It is the **only** form that accepts a coupon; a multi-item cart with a coupon
  is refused (`coupons are not supported for multi-item cart checkout`).
- `items` is bounded to 50 lines; quantity is a positive integer within `MAX_ORDER_QUANTITY`.
- Client prices are ignored. The server recalculates every line from the published product
  and its variant.
- `retailCheckoutId` (8–128 chars, `A-Za-z0-9._:-`) is required for shipping-enabled
  checkout and optional otherwise. Generate it once per cart composition and reuse it on a
  retry; a repeated key returns the existing order and never starts a second payment.
- Do **not** add a `company` honeypot field to a visible form. A non-empty `company` gets a
  fake `200` and no order. Treat a `200` without a receipt/confirmation URL as a failure.

### 4.3 Payment discovery

`GET /api/site` returns the site-wide enabled methods (`payments.methods`) without an amount
filter. For a basket-specific window ask:

```http
GET /api/payments/methods?amount=<minor>&locale=fa
```

The checkout re-checks the gateway window against the actual total. A method shown in the
picker can still be refused at checkout if the amount moved; render the refusal, do not
retry the same method blindly.

### 4.4 Checkout responses and retry

| Status | Meaning | Theme action |
| --- | --- | --- |
| 200 + `redirectUrl` | Gateway page ready | Redirect the browser |
| 200 + `confirmationUrl`, no redirect | Bank/manual or PSP not configured | Go to the receipt; it says what happens next |
| 200 + `pending: true` | Order created, PSP unavailable | Show the receipt and the pending message |
| 400 | Validation (bad product, buyer, coupon, shipping fields) | Show the message next to the field |
| 409 + `available` | Insufficient stock | Update the line and let the buyer adjust |
| 409 duplicate | Same phone/product within the duplicate window | Explain; do not create another order |
| 409 `shipping_quote_*` | Quote changed/expired/method unavailable | Show the new methods and total, require confirmation |
| 429 | Rate limited | Respect `retry-after` |

Idempotency rules:

- Café orders use `checkoutRequestId`; retail orders use `retailCheckoutId`. They are
  different keys and both are mode markers.
- The same key + same basket/address/method is a retry and returns the same order.
- The same key + a different basket is a conflict; never silently create a second order.
- A gateway callback is idempotent: an already-paid order is not settled twice.
- A payment becomes `paid` only from a server-to-server provider confirmation, never from a
  query string or a webhook body.

---

## 5. Shipping

### 5.1 Capability and regions

`GET /api/site` carries:

```json
{ "shipping": { "contractVersion": 1, "enabled": true, "methods": 2 } }
```

When `enabled` is false, the pre-shipping contract applies and shipping fields are ignored.
When true, checkout requires a destination, a method and a quote reference.

```http
GET /api/checkout/shipping-regions
```

Returns 31 provinces and 1,395 cities with stable ids. Use the ids, never free text, and keep
a city inside its province.

### 5.2 Quote

```http
POST /api/checkout/shipping-quote
Content-Type: application/json

{
  "items": [{ "product": "<uuid>", "quantity": 2, "variation": "red-large" }],
  "provinceId": "te",
  "cityId": "te-10",
  "couponCode": "WELCOME10",
  "locale": "fa"
}
```

The quote is read-only: no order, no stock, no coupon use, no PSP call. `cityId` is optional
for an estimate; a city-specific method is not quoted until a city is chosen, and checkout
requires the city. Each method carries `shippingFee`, `packagingFee`, `total`, free-shipping
facts and a short-lived `quoteReference` (30 minutes) bound to site, currency, cart,
destination, subtotal/discount and that method's amounts.

Quote outcomes: `400 missing_province|missing_city|invalid_city_province_pair|coupon_invalid|coupon_multi_item_unsupported`,
`409 insufficient_stock`, `429 rate_limited`, `503 shipping_not_configured`, and a valid
request with no eligible method returns `200 code: "no_eligible_method"` with `methods: []`.

### 5.3 Postrate live rates (optional)

A method with `rateSource: "postrate"` asks Postrate for the official Post rate using the
shop's domain-bound key (stored in the CMS, never in `/api/site` or the browser). Supported
city codes: `tehran`, `isfahan`, `mashhad`, `shiraz`, `tabriz`, `karaj`, `rasht`, `ahvaz`.
Weight comes from product/variation `weightGrams`; declared value is the discounted
merchandise subtotal in Toman. The quote method carries a `carrier` snapshot
(`service`, `zone`, `weightGrams`, `cartonSize`, `baseTariff`, `insuranceFee`, `vatTax`,
`totalPayableToman`). Unsupported destination/currency or carrier failure is a quote error,
not a reason to create an order.

### 5.4 Final checkout

Add to `POST /api/checkout`:

```json
{
  "items": [{ "product": "<uuid>", "quantity": 2, "variation": "red-large" }],
  "retailCheckoutId": "cart-7f1c2b9e-...",
  "shippingMethodId": "<uuid>",
  "shippingQuote": "<quoteReference of that method>",
  "shippingAddress": {
    "firstName": "علی",
    "lastName": "رضایی",
    "address1": "خیابان ولیعصر، پلاک ۱۲، واحد ۳",
    "cityId": "te-10",
    "provinceId": "te",
    "postcode": "1234567890"
  }
}
```

The server recalculates the basket from the catalogue and the amounts from the method row,
then compares the signed quote. Any change is `409` with `shipping_quote_changed`,
`shipping_quote_expired` or `shipping_method_unavailable` plus fresh `methods`. Show the new
total and require a new confirmation; never submit the old reference.

The order stores `shippingAddress`, `shippingLines[0]` (method, title, totals, packaging,
free-shipping facts), `fees[]` packaging and `shippingTotal`. The identity is:
`subtotal - discountTotal + shippingTotal + taxTotal + sum(fees.total) = total`.
Later method edits change future quotes only; receipts read the snapshot.

### 5.5 Receipt

```http
GET /api/checkout/receipt?order=<uuid>&r=<signature>
```

The `r` value comes from `confirmationUrl`; without it the answer is 404. The snapshot
includes buyer, all lines, subtotal/discount/shipping/tax/fees/total, the address and the
café fulfilment axes when present. It excludes gateway data and internal fields. The theme
must also serve `/checkout/<orderId>?r=…` with the same verification:
`HMAC-SHA256(PAYLOAD_SECRET, "eshobe-order-receipt:v1:<siteId>:<orderId>")`, or the
`ESHOBE_RECEIPT_SECRET` copy set in «تنظیمات پوسته».

---

## 6. Who owns each decision

| Decision | Owner | Evidence |
| --- | --- | --- |
| Product price, variant identity, availability | CMS catalogue | checkout recalculates from published rows |
| Coupon eligibility/discount | CMS | `resolveCheckoutCoupon`, capped at subtotal |
| Tax/packaging/shipping amount | CMS method row + quote | signed quote reference |
| Cart composition | client (draft) | sent as `items[]`, price ignored |
| Payment provider + amount window | CMS gateway config | adapter + order currency snapshot |
| Order/payment state | CMS | callback confirms server-to-server |
| Stock settlement | CMS | `settleStock` on the `paid` boundary |
| Customer data | CMS order | theme renders only |
| POS accounting import | Bizamiz platform | `order.paid` contract (§7) |

---

## 7. Bizamiz order ingestion

The retail shop does **not** call the POS. The CMS emits a platform event; the POS ingests
it. Two supported consumption paths:

1. **Push:** Bizamiz `POST /api/cms/order-events` on the tenant deployment with
   `x-eshobe-signature: sha256=<HMAC-SHA256 of the raw body>`, secret
   `ESHOBE_CMS_WEBHOOK_SECRET` (the CMS `PAYLOAD_SECRET`). Body is an `order-paid-notice`
   with `siteId`, `deliveryId`, `event: "order.paid"` and the full order (status `paid`).
2. **Poll:** `GET /api/platform/events` returns the `order.paid` slice; the platform fetches
   the order by `data.orderId` with the site API key.

Idempotency is `(connection, deliveryId)`; a retry must return the existing import, not a
second accounting row. `order.paid` is emitted when a store order crosses into `paid`; it is
not emitted for counter-paid café orders (the POS owned that money). Refunds are **not** in
v1.

Imported WooCommerce order history is a different thing: it is content created by the
migration engine with provenance (`source.system !== 'eshobe'`), it has no live payment or
settlement, and it cannot be treated as an operational order. Never reconcile the two by
reference alone; match on the source system and source id.

Billing ownership: the Bizamiz platform is the commercial authority (plans, invoices,
subscriptions). Store order money is owned by the CMS order + PSP; the platform receives an
accounting notice, not a second charge. See
[`../integrations/billing-integration.md`](../integrations/billing-integration.md).

---

## 8. Failures and empty states

| Situation | Expected |
| --- | --- |
| Empty catalogue | “No products yet” state, filters still usable |
| Product not found / other tenant | 404, never a nearby product |
| Variant unavailable | Disable the combination, show the reason |
| Out of stock race | 409 with `available`; update the line |
| Coupon invalid or multi-item | Inline error; do not create an order |
| Gateway unavailable | Pending order + receipt; no fake success |
| Quote expired | Fresh methods + new total + explicit confirm |
| Shipping disabled | No picker; checkout works with the pre-shipping contract |
| Receipt without `r` | 404, not partial order data |
| CMS unreachable | Last good catalogue cache; checkout fails honestly |
| Imported historical order opened as live | Read-only historical view, no pay/refund actions |

---

## 9. Two release trains in the shop repository

`cms-shop-theme1` contains:

- **Native CMS image pipeline:** the Next.js app, `eshobe.theme.json`, `Dockerfile`,
  `ci-ghcr.yml` (manifest → typecheck → tests → standalone build → Docker smoke → GHCR →
  artifact registration). This is the deployable theme.
- **WordPress theme distribution:** root PHP templates, `blocks/`, `bin/build-release.sh`,
  `release.yml` (version from `style.css`, ZIP release on merge) and `asset-check.yml`.

A change to the CMS manifest/image must not bump the WordPress `Version:` header or trigger a
ZIP release with unrelated content. A change to the WordPress theme must not re-point the
GHCR image. Review the workflow triggers before editing; both run on `main`.

---

## 10. Tests and definition of done

- Manifest + dataset: `store`, `fa`/`en`, `showcase.dataset: retail`, slots bound.
- Catalogue: simple, variable with an inactive variant, grouped, external, empty, sold out.
- Cart: add/remove/quantity, 50-line bound, coupon accepted only for single-item.
- Checkout: success with redirect, success without gateway, 400/409/429 paths, duplicate key.
- Shipping: disabled, no city, eligible methods, free-shipping threshold, expired quote,
  method deactivated between quote and checkout, Postrate unsupported city.
- Receipt: valid signature, invalid/absent signature, all lines and totals, currency unit.
- Payment: a test gateway/fixture completes once; a retry does not double-settle.
- Persistence: one order for a repeated `retailCheckoutId`; one accounting import for a
  repeated `deliveryId`.
- RTL/LTR, 375/768/1440, keyboard checkout, reduced motion.
- Docker smoke: `/`, an asset, `/api/health`, `/api/site` contract.

Done when the above pass on the exact image digest, the preview was verified with real
catalogue data, and production promotes the **same digest** (see
[docker-and-ci.md](./docker-and-ci.md)).
