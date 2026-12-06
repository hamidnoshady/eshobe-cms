# POS-managed café menu and checkout (ESH-149 / #196, ESH-150 / #197)

> **Building the storefront?** This document is the *sync* contract (what the POS
> pushes, and what it may write back). The theme-side guide — how to render the
> menu, price add-ons, take a dine-in order from a table QR and show the right
> receipt — is [`theme-cafe-menu.md`](../themes/cafe-menu.md).

This extends the existing `products`, `taxonomy-definitions`, `taxonomy-terms`,
`orders` and `productGrid`; it does not use the navigation `menus` collection or
install another commerce plugin. Apply the committed migration before deploying.
On a store page, select **منوی کافه و سبد خرید** in a Product Grid block. The
ordinary Product Grid mode remains the default. The café mode shows published
Biza products and the `cafe_menu_category` taxonomy for the current site, ordered
by `menuOrder` and then stable source ID. The client cart is an in-memory draft;
refreshing or navigating away clears it. It shows estimates only.

## Sync contract

The following control-plane endpoints require a **site** API key. They are not
public Caddy carve-outs; a platform key, anonymous request, or a site ID in the
body does not authorize a different tenant. The site comes from the credential.
Source IDs must be 1–128 characters from `A-Z a-z 0-9 . _ : -`; they must not be
recycled. Products and categories are uniquely indexed by `(site,
menuSourceSystem, menuSourceId)` in PostgreSQL. Repeat the same PUT after a lost
response; the response contains the same CMS `id`. A concurrent first create can
return `409`, in which case retry. Never match by name, SKU or slug. An existing
source identity and its site cannot be changed.

The reserved `cafe_menu_category` taxonomy is also database-unique per site.
The migration backfills its internal identity without changing unrelated taxonomy
keys. If a site already has multiple definitions with that reserved key, resolve
the duplicates before running the migration; it deliberately fails rather than
choosing or deleting one.

`PUT /api/site/cafe-menu/categories/:sourceId`:

```json
{ "name": "قهوه", "description": "نوشیدنی گرم", "menuOrder": 10, "parentSourceId": null, "locale": "fa" }
```

`name` is required on every category write. `parentSourceId` must name another
category on the same site; `null` clears a parent. The dedicated taxonomy is
created if absent. Category names/descriptions are localized; a locale must be
enabled on the site.

`PUT /api/site/cafe-menu/products/:sourceId`:

```json
{
  "title": "لاته",
  "summary": "اسپرسو و شیر",
  "price": 125000,
  "sku": "LATTE",
  "image": "<same-site media UUID>",
  "menuOrder": 20,
  "menuAvailability": "available",
  "published": true,
  "trackInventory": true,
  "inventory": 6,
  "categorySourceIds": ["coffee"],
  "modifierGroups": [
    {
      "sourceId": "milk", "label": "نوع شیر", "minSelections": 1,
      "maxSelections": 1, "active": true, "menuOrder": 1,
      "options": [
        { "sourceId": "regular", "label": "معمولی", "priceDelta": 0, "active": true, "menuOrder": 1 },
        { "sourceId": "oat", "label": "جو", "priceDelta": 20000, "active": true, "menuOrder": 2 }
      ]
    }
  ],
  "locale": "fa"
}
```

`title` and `price` are required for a new product. Omitted fields on an update
are left unchanged. When supplied, `categorySourceIds` replaces the menu-category
links (other taxonomy links are retained), and `modifierGroups` replaces the
complete POS group/option projection. Group IDs must be unique within the product;
option IDs within the group. The sync preserves Payload array row IDs by source ID,
including when the order changes, so a write in one locale retains other locales.
All amounts, including signed `priceDelta`, are integer **minor units of the site
currency**, not strings or floats. An option may be selected at most once per item;
line quantity multiplies its delta. Required means `minSelections > 0`.

`maxSelections` is bounded to `1–999` (`MAX_MENU_SELECTIONS` in
`src/lib/cafe-menu.ts`) and a group may carry at most 100 options. A source system
that offers "no limit" sends `999` — Biza Miz does — and that is accepted as such;
the real ceiling is the group's own option count, which checkout enforces against
the current definition. Never publish a `maxSelections` above 999: the collection
field and the checkout resolver read the same constant, and a value the resolver
rejects makes the buyer's order fail closed rather than guess a price.

`menuAvailability` is `available`, `sold_out`, or `unavailable`, independent of
`_status` and stock tracking. Disable an item by updating this field even if it is
published. A tracked-but-unknown stock value is not treated as unlimited;
`trackInventory: false` does not manufacture a zero quantity. Biza products are
marked `externalInventory`: staff cannot edit their mirrored stock and CMS payment
or refund settlement will not change it. Biza must publish authoritative stock
updates using the site key. Non-POS products retain ordinary CMS stock settlement.

New products default to drafts. On this site-key route, `published: true` publishes
a POS-managed product selected in Biza Miz. `published: false` withdraws it and
sets its availability to `unavailable`, preserving its CMS ID and order history.
Omitting the flag preserves publication state. Generic collection writes still
reject site-key publication. Image IDs must be from the same site.
The POS outbox must re-read current desired data on retries and serialize writes
for an item: these endpoints provide stable identity, not source-version ordering.

Send product images with `POST /api/site/cafe-menu/media/:sourceId`, using
multipart `file` and a JSON `_payload` with optional `alt`. Use the same source
ID for retries of identical bytes and a fresh ID when the image changes.

## Cart checkout contract (ESH-148 / #195)

`POST /api/checkout` retains the legacy `{product, quantity, ...buyer}` form. A
cart sends `items` (1–50 lines), `name`, `phone`, optional `email`, `note`,
`locale`, `gateway`, and the hidden `company` honeypot:

```json
{
  "name": "خریدار", "phone": "09123456789",
  "items": [
    { "product": "<CMS product UUID>", "quantity": 2,
      "modifiers": [{ "groupId": "milk", "optionIds": ["oat"] }] },
    { "product": "<another CMS product UUID>", "quantity": 1, "modifiers": [] }
  ]
}
```

A line may also include a stable `variation` key for a genuinely variable
product. Checkout resolves the tenant from `Host`, re-reads each published
product, checks availability and aggregate stock, validates every modifier against
its current active definition, and calculates all prices on the server. Unknown,
duplicate, inactive, or out-of-bounds selections fail. Submitted prices and totals
are ignored. Lines snapshot product/variation/modifier names, IDs, signed deltas,
quantities and external stock ownership; the old first-line fields remain a mirror.
Coupons continue to work on the legacy single-product request, but are explicitly
rejected for cart requests until a multi-line coupon allocation is designed.

## Café checkout: dine-in, takeaway and pay at the counter (ESH-150 / #197)

The cart contract above is the base. A café order adds four optional fields, and
sending any one of them puts the request on the café path:

```json
{
  "name": "میزبان", "phone": "09123456789",
  "checkoutRequestId": "9f2c1a4e77b04d0f8c31ab77e0d5",
  "serviceMode": "dine_in",
  "tableToken": "<opaque Biza token from the QR link, verbatim>",
  "paymentChoice": "counter",
  "items": [{ "product": "<CMS product UUID>", "quantity": 1,
              "modifiers": [{ "groupId": "milk", "optionIds": ["oat"] }] }]
}
```

**Service mode.** `dine_in` requires `tableToken`; `takeaway` must not carry one.
Delivery and reservation modes are not offered and are rejected rather than
coerced. The token is opaque to this CMS: it is length/charset-checked, stored
verbatim and handed to Biza, which resolves it against its own business,
location and table records. The CMS never stores a table id, never derives one
from the token, and never answers a request that asks whether a token is valid —
that answer would let anyone probe another tenant's tables. `?t=<token>` on a
site page reaches the menu block as a prop and only decides whether dine-in is
selectable; the endpoint re-validates the value regardless.

**Payment choice.** `counter` creates a normal pending/unpaid order with the
`counter` payment provider, makes no gateway call at all and returns the signed
receipt URL immediately. `online` keeps the existing gateway path unchanged, and
a paid status is only ever set from a verified provider confirmation. A query
string, a client flag or a webhook body cannot mark an order paid.

**Idempotency.** `checkoutRequestId` is a client-generated opaque string (8–128
characters) and is **required** on the café path: without it the endpoint cannot tell a
lost response from a second order, so a café request that omits it is refused (HTTP 400)
rather than guessed at. The merchant storefront always sends one. `(site, checkoutRequestId)` is unique, and the order stores a
`cartFingerprint` of the basket it was created from. The same id with the same
fingerprint is a retry and returns the existing order (HTTP 200, `"retry": true`,
same `orderId`); the same id with a different basket is HTTP 409 and no order is
created; a new id is a new order, so two colleagues at one table ordering from
one phone number are both served. A unique-constraint collision between two
concurrent requests is resolved by re-reading the winner. Retrying a *lost
response* therefore cannot create a second CMS order, which is what makes the
outbound event safe to replay.

The cart is subject to the ordinary site rate limit; a submitted order is not.

### Events

`order.submitted` fires once, on create, for every café order — `pending` or paid
— over the existing signed webhook fan-out and on the poll feed (id
`order:submitted:<orderId>:<createdAt>`). Payload:

```json
{
  "orderId": "<CMS order id>", "reference": "CMS-1042", "eventVersion": 1,
  "serviceMode": "dine_in", "tableToken": "<verbatim>",
  "fulfillment": "awaiting_approval", "paymentProvider": "counter",
  "paymentStatus": "pending", "total": 950, "currency": "IRT"
}
```

Only identity and state travel: Biza fetches the full document through its
site-scoped API key, so there is exactly one authoritative copy of the line
snapshots. `order.paid`, refund and cancellation events keep their existing
meaning and their existing CMS order id, so a POS can converge them onto one
order.

`order.paid` is **suppressed** for café orders when the CMS did not take the
money: `payment.provider === 'counter'` settlements and status writes that
arrived with a site API key (the POS writing back what it already knows) emit
nothing. Without that guard the POS's own counter-settlement write would bounce
back to it as a payment it never took. A verified online payment, and an
operator marking an ordinary store transfer paid in the admin, still emit.

### Stock ownership

The POS owns recipe and ingredient inventory. Any order that carries a café
service mode decrements no CMS product stock when it is paid — including lines
for CMS-owned products, because the ticket is fulfilled by the POS end to end.
Products the menu sync creates are also marked `externalInventory`, so they are
skipped individually even on an ordinary store order. Ordinary store products on
an ordinary store order, and coupon usage, behave exactly as before.

### Receipt and POS state updates

The existing signed checkout receipt shows service, staff approval, kitchen progress
and payment separately. A paid order can still await approval or be rejected. A
paid, rejected order shows that the café is handling the refund until the normal
refund flow confirms it.

Biza writes committed changes with its site bearer key on the CMS control plane:
`PATCH /api/site/cafe-orders/:orderId/state`. The key determines the site.

| Update | JSON body |
| --- | --- |
| Kitchen or approval | `{"kind":"fulfillment","fulfillment":"accepted"}` |
| Dine-in table label with a state change | `{"kind":"fulfillment","fulfillment":"accepted","tableLabel":"میز ۸"}` |
| Counter settlement confirmed by Accounting (legacy form) | `{"kind":"counter_payment","accountingReference":"<receipt reference>","amount":950}` |
| Payment axis: counter settlement or confirmed refund | `{"kind":"payment","payment":{"state":"paid","amount":950,"currency":"IRT","reference":"<POS payment id>","occurredAt":"2026-11-17T13:00:00.000Z"}}` |

Send fulfillment changes in order. An order starts at `awaiting_approval` and can
be accepted or rejected. Accepted orders advance through `preparing`, `ready`
and `served`. Cancellation is available before service. Rejection, cancellation
and service are terminal. Only a dine-in order can take a display label, and only
the first label is kept. The signed receipt displays that label and never renders
the QR token.

A counter payment must match the stored order total in its currency's minor units.
The endpoint can mark an unpaid counter order paid and store the accounting
reference. Online payment and refunds use the existing payment flow. Counter
settlements emit no `order.paid` on either the webhook or the poll feed.

### The payment axis (eshobe-cms#221)

`kind: 'payment'` is the unified shape for both payment facts the POS witnesses:
`state: 'paid'` when the money was taken, `state: 'refunded'` when a confirmed
**full** refund came back. It records a state the POS already holds; it is not a
gateway event. This path emits no `order.paid`/`order.refunded` on either the
webhook fan-out or the poll feed, runs no stock settlement, and cannot touch the
buyer, lines, totals, site or gateway — `restrictApiKeyOrderWrite.ts` still
refuses generic keyed order writes. `counter_payment` remains valid and is the
same fact as `payment.state: 'paid'`; new POS deliveries send the unified form.

`amount` is integer minor units of `currency`, and both must equal the order's
own snapshot. A wrong amount **or** a currency that is not the order's returns
`409` with `error: "amount_mismatch"` and leaves the order untouched, which is
what keeps a partial refund from flipping it to refunded. `paid` applies only
from `pending`; `refunded` only from `paid`, and it also records a refund fact
(amount, reference, timestamp) in the order's refunds. Deliveries are idempotent
on `(order, state, reference)`: an identical replay returns `already_applied`, and
a `paid` arriving after the order was refunded, cancelled or already settled
returns `200 ignored_stale` and changes nothing. Invalid
state/amount/currency/reference/`occurredAt` returns `400` with
`error: "invalid_payment_update"`.

The response is `200 applied` or `200 already_applied` for an identical retry of
the current state or settlement, plus `200 ignored_stale` for a payment-axis
delivery that is behind the order's state. A missing, foreign or ordinary store
order returns `404`, a transition or settlement conflict returns `409`, and
invalid input returns `400`. Payment-axis refusals also carry the documented
`error` field alongside `result`. Generic keyed café order updates are refused.
Ordinary store keys retain their existing status-only writes.

Biza's companions: POS state delivery in biza-miz #1306, table QR tokens in #1305,
submitted-order intake in #1304, and menu projection in #1303.
