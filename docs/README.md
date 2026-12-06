# Bizamiz CMS documentation

Start here. This index is the map of the documentation tree; each section owns one kind of
document and links to its canonical page.

---

## I want to…

| Goal | Read |
| --- | --- |
| Build or update a theme (standard, retail, café) | [themes/README.md](./themes/README.md) |
| Look up the CMS API a theme calls | [themes/cms-api.md](./themes/cms-api.md) |
| Write or validate `eshobe.theme.json` / theme settings | [themes/manifest-and-settings.md](./themes/manifest-and-settings.md) |
| Publish a theme image and promote it | [themes/docker-and-ci.md](./themes/docker-and-ci.md) · [operations/theme-artifacts.md](./operations/theme-artifacts.md) |
| Deploy or roll back the CMS itself | [operations/deployment.md](./operations/deployment.md) |
| Operate domains, DNS, CDN or the reseller | [operations/domains.md](./operations/domains.md) · [operations/domain-reseller.md](./operations/domain-reseller.md) |
| Configure payments / MCP / platform API | [operations/payment-gateways.md](./operations/payment-gateways.md) · [operations/mcp.md](./operations/mcp.md) · [operations/platform-control-api.md](./operations/platform-control-api.md) |
| Integrate the POS, accounting or billing | [integrations/](./integrations/) |
| Migrate WordPress/WooCommerce content | [migrations/wordpress-woocommerce-migration-matrix.md](./migrations/wordpress-woocommerce-migration-matrix.md) |
| Understand why a decision was made | [history/](./history/) |

---

## Tree

```text
docs/
├── README.md                     ← this index
├── themes/                       theme development standard (canonical author docs)
│   ├── README.md                 profile decision table, quickstarts, release checklist
│   ├── standard.md               business/portfolio profile
│   ├── shop.md                   retail profile
│   ├── cafe-menu.md              café profile
│   ├── stack.md                  versions, frameworks, starter tree, commands
│   ├── manifest-and-settings.md  manifest schema, env, settings, slots, showcase declaration
│   ├── cms-api.md                frontend read/write contracts
│   ├── bizamiz-integration.md    ownership, auth, events, fixtures
│   ├── docker-and-ci.md          Dockerfile/Actions/GHCR/artifact baseline
│   └── showcases.md              automatic demo contract
├── operations/                   operator and privileged administration docs
│   ├── deployment.md             srv1/Coolify CMS deployment, backup, rollback
│   ├── theme-deployments.md      theme package → binding → lane lifecycle
│   ├── theme-artifacts.md        immutable images and registration
│   ├── theme-showcases.md        showcase rows, cutover, rollback
│   ├── domains.md                tenant domains, DNS, CDN
│   ├── domain-reseller.md        IRPower/reseller integration
│   ├── payment-gateways.md       gateway credentials, self-test, callbacks
│   ├── platform-control-api.md   /api/platform/* contract
│   ├── mcp.md                    inbound MCP server
│   └── local-coolify.md          local Coolify dev loop
├── integrations/                 cross-service contracts (POS, billing, Torob)
│   ├── cafe-menu.md              POS sync, orders, events, state write-back
│   ├── billing-integration.md    plans/entitlements/usage
│   └── torob-product-api.md      Torob catalogue feed
├── migrations/                   import/migration references
│   └── wordpress-woocommerce-migration-matrix.md
└── history/                      dated plans, wave notes, audits (not current guidance)
    ├── README.md
    ├── PLAN.md
    ├── WAVE-4.md … WAVE-10.md
    ├── performance-audit-2026-09.md
    ├── refactor-conformance-report.md
    └── theme-settings-standard-2026-11.md
```

---

## Canonical ownership

A topic has exactly one page. When two pages disagree, the one listed here wins, and the
other is a bug to fix.

| Topic | Canonical page |
| --- | --- |
| Theme profile requirements | `themes/{standard,shop,cafe-menu}.md` |
| Manifest fields, env sources, settings schema | `themes/manifest-and-settings.md` |
| CMS REST/descriptor/blocks/checkout/SEO contract | `themes/cms-api.md` |
| POS/accounting/billing wire contracts | `integrations/` (+ `themes/bizamiz-integration.md` for the matrix) |
| Theme delivery, artifacts, promotion | `themes/docker-and-ci.md` + `operations/theme-artifacts.md` |
| Theme deploy lanes/bindings/secrets | `operations/theme-deployments.md` |
| Showcase demo contract | `themes/showcases.md` (author) + `operations/theme-showcases.md` (operator) |
| CMS deployment/rollback/backup | `operations/deployment.md` |
| Domains/CDN/reseller | `operations/domains.md`, `operations/domain-reseller.md` |
| Gateway credentials/callbacks | `operations/payment-gateways.md` |
| MCP server | `operations/mcp.md` |
| Platform API | `operations/platform-control-api.md` |

Plans, wave notes and dated audits are **history**. They record how a decision was reached;
they do not define current behavior. If a historical page contains a rule that is still
active, the rule has been extracted into a canonical page above and the historical page
links to it.

---

## Conventions

- **Paths in this repository are relative.** External links to a moved page are kept alive by
  a small pointer file at the old path (for example `docs/THEME_API.md`), never by a duplicate
  body.
- **Code is the final authority.** The manifest parser, endpoints and tests decide; a page
  that disagrees is updated in the same change that alters the code.
- **Commands are copy-pasteable.** If a command needs a variable, the page defines it first.
- **Secrets are never examples.** Use placeholders (`<site-key>`, `<digest>`), never a real
  key, token, password or tenant domain credential.
- **Persian-first** user-facing copy; English for developer documentation unless a page is
  explicitly operator-facing.
- **Documentation changes run the same CI as code.** A docs-only PR still needs the aggregate
  `ci-success` check; there is no bypass.
