# History

Dated plans, wave records and audits. They explain **why** the platform looks the way it
does; they are not current guidance. Where a historical rule is still active, it has been
extracted into a canonical page and the table below points there.

| File | What it records | Current guidance |
| --- | --- | --- |
| [PLAN.md](./PLAN.md) | Original architecture and wave plan (status line is historical) | [../README.md](../README.md), [../themes/](../themes/) |
| [WAVE-4.md](./WAVE-4.md) | Domains, TLS and custom-domain deployment (Caddy era) | [../operations/domains.md](../operations/domains.md) |
| [WAVE-5.md](./WAVE-5.md) | Site provisioning | [../operations/platform-control-api.md](../operations/platform-control-api.md), `src/provisioning/` |
| [WAVE-6.md](./WAVE-6.md) | Object storage, SEO, jobs, backups, hardening | [../operations/deployment.md](../operations/deployment.md), `src/storage/` |
| [WAVE-7.md](./WAVE-7.md) | Store spike and why `@payloadcms/plugin-ecommerce` is not used | [../themes/shop.md](../themes/shop.md), `src/collections/Products.ts` |
| [WAVE-9.md](./WAVE-9.md) | Headless contract and key lifecycle | [../themes/cms-api.md](../themes/cms-api.md) |
| [WAVE-10.md](./WAVE-10.md) | Iranian payment-gateway decisions | [../operations/payment-gateways.md](../operations/payment-gateways.md) |
| [performance-audit-2026-09.md](./performance-audit-2026-09.md) | September 2026 performance audit | current measurements are not maintained here |
| [refactor-conformance-report.md](./refactor-conformance-report.md) | Refactor conformance snapshot | current code/tests |
| [theme-settings-standard-2026-11.md](./theme-settings-standard-2026-11.md) | November 2026 settings/typography standard | [../themes/manifest-and-settings.md](../themes/manifest-and-settings.md) |

Rules for editing history:

- Do **not** rewrite a historical decision to match today's implementation. Add a banner or a
  link to the canonical page instead.
- Relative links were updated when the files moved; an old external URL to a root-level
  `WAVE-*.md` or `PLAN.md` now has no pointer stub because the git history and this table are
  the recovery path. Use the Git history (`git log --follow`) for the original content.
- A plan is not evidence that something shipped. Check the code, the tests and the operations
  page before relying on it.
