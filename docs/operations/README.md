# Operations

Operator and privileged-administration documentation. These pages assume server access and
the platform/host credentials described in the host runbook; they are not theme-author docs.

| Page | Covers |
| --- | --- |
| [deployment.md](./deployment.md) | CMS production deployment on srv1/Coolify, pre-deploy dump, health/smoke, rollback |
| [theme-deployments.md](./theme-deployments.md) | Theme package → binding → preview/production lane, env injection, secrets |
| [theme-artifacts.md](./theme-artifacts.md) | Immutable GHCR images, artifact registration, digest pin, rollback |
| [theme-showcases.md](./theme-showcases.md) | Showcase rows, candidate slot, cutover, failure handling |
| [domains.md](./domains.md) | Tenant domains, DNS, TLS, CDN, aliases |
| [domain-reseller.md](./domain-reseller.md) | IRPower/reseller search, registration, transfer |
| [payment-gateways.md](./payment-gateways.md) | Gateway credentials, self-test, callbacks, sandbox/live |
| [platform-control-api.md](./platform-control-api.md) | `/api/platform/*` routes, auth, snapshot/events, limitations |
| [mcp.md](./mcp.md) | Inbound MCP server, keys, capabilities, clients |
| [local-coolify.md](./local-coolify.md) | Local Coolify/theme loop for development |

The theme-author versions of deployment/artifacts/showcases are in `../themes/`. When a
change alters both the operator behavior and the author contract, update both and keep the
author page canonical for the wire shape.
