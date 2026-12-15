import type { Endpoint } from 'payload'

import { isValidDomain, normalizeDomain, ownerOfHost } from '@/lib/domains'

/**
 * Caddy's on-demand TLS ask contract: it sends GET ?domain=example.com and
 * authorises issuance only when this endpoint returns HTTP 200. Every other
 * response (including 404) is a refusal and is intentionally cache-free.
 *
 * A tenant can own one primary hostname and several verified aliases such as
 * `www.example.com` or `shop.example.com`. All of them have to be authorised
 * here before Caddy asks the CA for a certificate; an unverified alias never
 * burns the CA rate limit merely because somebody pointed DNS at this server.
 */
export const domainCheck: Endpoint = {
  path: '/domain-check',
  method: 'get',
  handler: async (req) => {
    const domain = normalizeDomain(String(req.query.domain || ''))
    const controlHost = normalizeDomain(
      new URL(process.env.NEXT_PUBLIC_SERVER_URL || 'http://localhost:3000').hostname,
    )

    // Never authorise malformed hosts or the control plane itself.
    if (
      !domain ||
      domain === controlHost ||
      !isValidDomain(domain) ||
      domain.endsWith('.localhost')
    ) {
      return Response.json(
        { authorised: false },
        { status: 404, headers: { 'cache-control': 'no-store' } },
      )
    }

    const { docs } = await req.payload.find({
      collection: 'sites',
      depth: 0,
      // `siteHostMatch` below validates the exact matching alias row, which guards
      // against a relational join matching this hostname on one row and `verified`
      // on another. The query only narrows candidates; it is not the authorisation.
      limit: 10,
      pagination: false,
      overrideAccess: true,
      where: {
        and: [
          { status: { equals: 'active' } },
          {
            or: [{ domain: { equals: domain } }, { 'domains.hostname': { equals: domain } }],
          },
        ],
      },
    })

    /**
     * The hostnames a live `direct`-mode deployment has taken over. One query,
     * narrowed to this hostname — never a scan of every deployment on the fleet, for
     * the reason `docs/operations/platform-control-api.md` §4 gives about unbounded reads on a
     * path a stranger can trigger.
     */
    const directModeHosts = new Set<string>()

    if (docs.some((site) => site.renderedBy === 'deployment')) {
      const { docs: deployments } = await req.payload.find({
        collection: 'site-deployments',
        depth: 0,
        limit: 5,
        overrideAccess: true,
        pagination: false,
        where: {
          and: [
            { domain: { equals: domain } },
            { domainMode: { equals: 'direct' } },
            { status: { equals: 'live' } },
          ],
        },
      })
      for (const row of deployments) {
        if (row.domain) directModeHosts.add(String(row.domain))
      }
    }

    const owner = ownerOfHost(
      docs as unknown as {
        domain: string
        domainVerified?: boolean | null
        renderedBy?: unknown
        domains?: { hostname?: null | string; verified?: boolean | null }[] | null
        id?: unknown
      }[],
      domain,
    )
    const authorised =
      Boolean(owner?.match.verified) &&
      !(owner?.site.renderedBy === 'deployment' && directModeHosts.has(domain))

    /**
     * A matching row is not enough: an ambiguous hostname owned by more than one
     * active site `ownerOfHost` refuses (null), and an unverified alias never matched.
     *
     * A site whose traffic has left this edge (`renderedBy: 'deployment'` with a live
     * direct deployment holding the hostname) must not burn a certificate here; in
     * direct mode Coolify/Traefik terminates TLS for the app's domains instead.
     */

    return authorised
      ? Response.json(
          { authorised: true },
          { status: 200, headers: { 'cache-control': 'no-store' } },
        )
      : Response.json(
          { authorised: false },
          { status: 404, headers: { 'cache-control': 'no-store' } },
        )
  },
}
