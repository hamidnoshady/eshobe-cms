import type { Site } from '@/payload-types'

/**
 * A DNS host, not a URL. The platform intentionally stores the hostname only so
 * the value can be compared to the HTTP Host header and passed safely to Caddy's
 * TLS authorisation endpoint.
 *
 * `.localhost` is allowed for the multi-domain development setup. Production
 * hosts still require a normal DNS suffix.
 */
const HOSTNAME_PATTERN =
  /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:[a-z]{2,63}|localhost)$/

export const domainValidationMessage =
  'دامنه باید یک میزبان معتبر باشد: بدون پروتکل، پورت، مسیر یا فاصله.'

/**
 * Canonical form used everywhere a host becomes a database key. A trailing dot
 * is valid DNS syntax but is not a distinct website, so it never reaches the
 * database as a second spelling of the same hostname.
 */
export const normalizeDomain = (value: string): string =>
  value.trim().toLowerCase().replace(/\.$/, '')

export const isValidDomain = (value: string): boolean =>
  HOSTNAME_PATTERN.test(normalizeDomain(value))

/** `Host` has a port during local development; persisted domains never do. */
export const hostFromHeader = (value: null | string | undefined): string =>
  normalizeDomain((value ?? '').split(':')[0] ?? '')

/** Shape deliberately structural: it is also usable before generated Payload types update. */
export type DomainAlias = {
  hostname?: null | string
  id?: null | string
  verified?: boolean | null
}

type DomainSite = Pick<Site, 'domain'> & { domains?: DomainAlias[] | null }

/**
 * Finds the exact alias row for one hostname. The row must be verified before it
 * can resolve a tenant — a pending hostname is only a DNS/TLS setup request,
 * never a way to attach an arbitrary Host request to a site.
 */
export const domainAliasForHost = (site: DomainSite, host: string): DomainAlias | null => {
  const normalized = hostFromHeader(host)

  return (
    site.domains?.find(
      (alias) =>
        typeof alias?.hostname === 'string' && normalizeDomain(alias.hostname) === normalized,
    ) ?? null
  )
}

export type SiteHostMatch = {
  /** The canonical hostname is the only URL the application emits. */
  canonical: boolean
  hostname: string
  verified: boolean
}

/**
 * Whether a site owns a hostname and, for aliases, whether it is allowed to
 * serve it. The primary host preserves the existing dev behaviour: it can
 * render before the operator has marked it TLS-ready. Caddy's production TLS
 * endpoint still requires `domainVerified` for that primary host.
 */
export const siteHostMatch = (
  site: DomainSite & { domainVerified?: boolean | null },
  host: string,
): SiteHostMatch | null => {
  const normalized = hostFromHeader(host)

  if (!normalized) return null

  if (normalizeDomain(site.domain) === normalized) {
    return { canonical: true, hostname: normalized, verified: Boolean(site.domainVerified) }
  }

  const alias = domainAliasForHost(site, normalized)
  if (!alias?.verified) return null

  return { canonical: false, hostname: normalized, verified: true }
}

export type HostOwner<T> = { match: SiteHostMatch; site: T }

/**
 * Resolve one hostname to exactly one owning site.
 *
 * A hostname is owned by at most one site (global uniqueness), so more than one
 * match is corrupt or legacy data, not a tie to break: fail closed by returning
 * `null` rather than serving whichever row Postgres happened to return first.
 * A single site with both its primary and alias spelling of the host resolves to
 * the canonical match.
 */
export const ownerOfHost = <T extends DomainSite & { domainVerified?: boolean | null }>(
  sites: T[],
  host: string,
): HostOwner<T> | null => {
  const normalized = hostFromHeader(host)
  if (!normalized) return null

  const matches: HostOwner<T>[] = []
  for (const site of sites) {
    const match = siteHostMatch(site, normalized)
    if (match) matches.push({ match, site })
  }

  if (!matches.length) return null

  const distinct = new Set(
    matches.map(({ site }) => {
      const id = (site as { id?: unknown }).id
      return id !== undefined && id !== null ? `id:${String(id)}` : site
    }),
  )
  if (distinct.size !== 1) return null

  return matches.find(({ match }) => match.canonical) ?? matches[0]!
}

/**
 * Canonical persisted alias hostnames a site is allowed to serve: normalized,
 * valid, individually verified, deduplicated, and never the primary's spelling.
 * Sorted so the Coolify domain list it feeds is deterministic.
 */
export const verifiedAliasHostnames = (site: DomainSite): string[] => {
  const primary = normalizeDomain(String(site.domain ?? ''))
  const seen = new Set<string>()
  const hosts: string[] = []

  for (const alias of site.domains ?? []) {
    if (alias?.verified !== true || typeof alias.hostname !== 'string') continue
    const host = normalizeDomain(alias.hostname)
    if (!host || host === primary || !isValidDomain(host) || seen.has(host)) continue
    seen.add(host)
    hosts.push(host)
  }

  return hosts.sort()
}

/** All persisted hosts for friendly validation and collision diagnostics. */
export const siteHostnames = (site: DomainSite): string[] => [
  normalizeDomain(site.domain),
  ...(site.domains ?? [])
    .map(({ hostname }) => (typeof hostname === 'string' ? normalizeDomain(hostname) : ''))
    .filter(Boolean),
]
