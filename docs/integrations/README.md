# Integrations

Cross-service contracts. Each page states who calls whom, the method/path, the tenant or site
identity, the credential or signature bytes, the version, field ownership, retry/deduplication
and the sandbox scenario.

| Page | Counterpart | Contract |
| --- | --- | --- |
| [cafe-menu.md](./cafe-menu.md) | Biza Miz POS | Menu sync (`PUT /api/site/cafe-menu/…`), café checkout fields, `order.submitted`/`order.paid`, state write-back |
| [billing-integration.md](./billing-integration.md) | Bizamiz platform | Plans, entitlement projection, usage reporting (`billing-contract/v1`) |
| [torob-product-api.md](./torob-product-api.md) | Torob | Catalogue feed, credentials, field mapping |

The theme-facing side of these contracts (what a storefront may call and what it must not)
is in `../themes/bizamiz-integration.md`.

For the store-order accounting contract specifically, the versioned fixtures live in the
POS repository at `contracts/cms-store-order-contract/v1/` and in this repository at
`tests/fixtures/store-order-contract/`. A one-sided change is a breaking change.
