import type { PayloadRequest } from 'payload'

import type { Site } from '@/payload-types'

import { templateRecords, resolveOriginTarget } from '@/cdn/tenant'
import { normalizeDomain } from '@/lib/domains'
import { withDerivedSiteWrite } from '@/lib/derived-site-write'

/** Hostnames the platform serves as shared subdomains. A full DNS zone cannot be
 * delegated for one of these without cutting its siblings off, so CDN is left to
 * the shared zone / support instead of creating a per-site zone. */
const SHARED_SUFFIXES = [
  '.app.bizamiz.ir',
  '.app.eshobe.com',
  '.bizamiz.ir',
  '.eshobe.com',
  '.theme.bizamiz.ir',
  '.theme.eshobe.com',
  '.localhost',
]

const isSharedHostname = (domain: string): boolean =>
  SHARED_SUFFIXES.some((suffix) => domain === suffix.slice(1) || domain.endsWith(suffix))

export type DefaultCdnResult = {
  configured: boolean
  nameservers: string[]
  reason?: string
  zoneName?: string
}

/**
 * Best-effort "CDN on by default" for a newly provisioned site.
 *
 * The platform's shared ArvanCloud account creates (or adopts) a full DNS zone
 * for the site's own domain and queues one sync. A domain that is not a full
 * zone (a platform subdomain) is skipped: delegating `bizamiz.eshobe.com` would
 * take the sibling sites with it. Nothing here fails a successful provisioning;
 * a missing account or origin target is a reason the operator can fix later.
 */
export const ensureDefaultCdnZone = async ({
  payload,
  req,
  site,
}: {
  payload: PayloadRequest['payload']
  req: PayloadRequest
  site: Site
}): Promise<DefaultCdnResult> => {
  const domain = normalizeDomain(String(site.domain ?? ''))
  if (!domain || isSharedHostname(domain)) {
    return {
      configured: false,
      nameservers: [],
      reason: 'shared-subdomain',
    }
  }

  const existing = await payload.find({
    collection: 'cdn-zones',
    depth: 0,
    limit: 1,
    overrideAccess: true,
    pagination: false,
    req,
    select: { zoneName: true },
    where: { site: { equals: site.id } },
  })
  if (existing.docs[0]) {
    return {
      configured: true,
      nameservers: [],
      reason: 'already-configured',
      zoneName: String(existing.docs[0].zoneName ?? domain),
    }
  }

  const accounts = await payload.find({
    collection: 'cdn-accounts',
    depth: 0,
    limit: 5,
    overrideAccess: true,
    pagination: false,
    req,
    select: { originTarget: true, provider: true },
    where: {
      and: [
        { enabled: { equals: true } },
        { provider: { equals: 'arvancloud' } },
        { tenantSelfService: { equals: true } },
      ],
    },
  })
  const account = accounts.docs[0]
  if (!account) {
    return { configured: false, nameservers: [], reason: 'no-arvan-account' }
  }

  let origin: string
  try {
    origin = resolveOriginTarget(null, account.originTarget).originTarget
  } catch {
    return { configured: false, nameservers: [], reason: 'no-origin-target' }
  }

  try {
    await withDerivedSiteWrite(req, () =>
      payload.create({
        collection: 'cdn-zones',
        data: {
          account: account.id,
          active: true,
          dnsRecords: templateRecords(site, domain, origin),
          managedBy: 'platform',
          provider: 'arvancloud',
          provisionIfMissing: true,
          site: site.id,
          syncRequestedAt: new Date().toISOString(),
          zoneName: domain,
        } as never,
        depth: 0,
        overrideAccess: true,
        req,
      }),
    )
  } catch (error) {
    payload.logger.warn({
      err: error as Error,
      msg: `default CDN zone could not be created for ${domain}`,
    })
    return { configured: false, nameservers: [], reason: 'zone-create-failed', zoneName: domain }
  }

  return {
    configured: true,
    // ArvanCloud's public DNS nameservers; the sync fills the zone's actual
    // `ns_keys` once it runs. Returning them now lets the wizard show the
    // registrar instruction without waiting for the job.
    nameservers: ['l.ns.arvancdn.ir', 'w.ns.arvancdn.ir'],
    zoneName: domain,
  }
}
