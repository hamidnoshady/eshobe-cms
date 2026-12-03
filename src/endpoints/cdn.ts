import type { Endpoint, PayloadRequest } from 'payload'

import { addDataAndFileToRequest } from 'payload'

import { isPlatformAdmin } from '@/access/platformAdmin'
import { isPlatformAdminOrPlatformKey } from '@/access/siteApiKey'
import { isUuid } from '@/lib/ids'
import {
  cdnZoneInput,
  CdnConfigurationError,
  discoverCdnZone,
  formatCdnActions,
  listRemoteZones,
  purgeCdnZone,
  syncCdnZone,
  testCdnConnection,
  writeCdnOperationalState,
} from '@/cdn/service'
import type { CdnProvider, CdnZoneInput } from '@/cdn/types'
import {
  adoptRemoteRecords,
  diffCdnZone,
  formatCdnAdoptionSummary,
  type CdnDiffResult,
} from '@/cdn/diff'
import { providerCapabilities } from '@/cdn/capabilities'
import { planZoneProbes, runZoneProbes, summarizeProbeResults } from '@/cdn/probe'
import { CDN_SECRET_READ_CONTEXT_KEY } from '@/collections/hooks/cdnZoneSecrets'
import { findCdnAccountWithSecret, withCdnCredentials } from '@/cdn/resolve'
import {
  assertZoneBelongsToSite,
  mergeTenantRecords,
  parseTenantRecords,
  resolveOriginTarget,
  templateRecords,
  TenantCdnRefusal,
  type ZoneRecord,
} from '@/cdn/tenant'
import { withDerivedSiteWrite } from '@/lib/derived-site-write'
import { normalizeDomain } from '@/lib/domains'
import { siteForDomainKey } from './updateSiteDomain'

const noStore = { 'cache-control': 'no-store' }
const response = (payload: Record<string, unknown>, status = 200): Response =>
  Response.json(payload, { headers: noStore, status })

const body = async (req: PayloadRequest): Promise<Record<string, unknown>> => {
  await addDataAndFileToRequest(req)
  return (req.data ?? {}) as Record<string, unknown>
}

/**
 * Staff, for the platform-wide CDN operations (`/cdn/status`, `/cdn/sync`, `/cdn/purge`).
 * A `role: "platform"` key counts, so the operator console that drives the rest of this
 * deployment over the API (`src/endpoints/platformControl.ts`) can drive these too. The
 * per-site pair further down is site-key work and is unchanged.
 */
const allowed = async (req: PayloadRequest): Promise<boolean> => {
  const { user } = await req.payload.auth({ headers: req.headers, req })
  return isPlatformAdminOrPlatformKey(req, isPlatformAdmin(user))
}

/** Reads the one field that is write-only everywhere else. A request-context flag
 * is intentionally narrower than `overrideAccess`; the token still cannot leak
 * through an ordinary admin, REST, GraphQL or Local-API read. */
const zoneById = async (req: PayloadRequest, id: string) => {
  req.context[CDN_SECRET_READ_CONTEXT_KEY] = true
  try {
    return await req.payload.findByID({
      id,
      collection: 'cdn-zones',
      depth: 0,
      disableErrors: true,
      overrideAccess: true,
      req,
    })
  } finally {
    delete req.context[CDN_SECRET_READ_CONTEXT_KEY]
  }
}

const zoneId = (data: Record<string, unknown>): string | null =>
  typeof data.id === 'string' && isUuid(data.id) ? data.id : null

const audit = async (
  req: PayloadRequest,
  zone: ReturnType<typeof cdnZoneInput>,
  operation: 'purge' | 'sync',
  ok: boolean,
  summary: string,
): Promise<void> => {
  try {
    await req.payload.create({
      collection: 'cdn-events',
      data: { ok, operation, summary: summary.slice(0, 4000), zone: zone.id },
      depth: 0,
      overrideAccess: true,
      req,
    })
  } catch (error) {
    // Audit storage must not turn a successfully applied provider change into an API failure.
    req.payload.logger.error({
      err: error as Error,
      msg: `could not write CDN ${operation} audit event for ${zone.id}`,
    })
  }
}

const operationalError = async (
  req: PayloadRequest,
  zone: ReturnType<typeof cdnZoneInput>,
  error: unknown,
): Promise<void> => {
  const message = error instanceof Error ? error.message.slice(0, 1000) : 'unknown provider failure'
  try {
    await writeCdnOperationalState(
      req.payload,
      req,
      zone,
      { actions: [], externalIds: {} },
      false,
      message,
    )
  } catch (stateError) {
    req.payload.logger.error({
      err: stateError as Error,
      msg: `could not record CDN sync failure for ${zone.id}`,
    })
  }
}

/**
 * POST /api/cdn/sync { id }
 *
 * An explicit operation, not an afterChange hook: a form save must never change
 * live DNS or WAF state by accident. Platform staff may first save desired state,
 * review it, then call this endpoint from their authenticated superadmin session.
 * API keys of every kind, including platform API keys, never qualify.
 */
export const cdnSync: Endpoint['handler'] = async (req) => {
  if (!(await allowed(req))) return response({ message: 'forbidden', ok: false }, 403)
  const id = zoneId(await body(req))
  if (!id) return response({ message: 'id must be a UUID', ok: false }, 400)

  const raw = await zoneById(req, id)
  if (!raw) return response({ message: 'cdn zone not found', ok: false }, 404)
  const zone = cdnZoneInput(raw)

  try {
    const result = await syncCdnZone(await withCdnCredentials(req, raw))
    const detail = formatCdnActions(result.actions)
    await writeCdnOperationalState(req.payload, req, zone, result, true, detail)
    await audit(req, zone, 'sync', true, detail)
    return response({
      actions: result.actions,
      ok: true,
      status: result.status,
      zone: zone.zoneName,
    })
  } catch (error) {
    await operationalError(req, zone, error)
    await audit(
      req,
      zone,
      'sync',
      false,
      error instanceof Error ? error.message : 'CDN sync failed',
    )
    const message = error instanceof Error ? error.message : 'CDN sync failed'
    req.payload.logger.warn({
      err: error as Error,
      msg: `CDN sync failed for ${zone.provider}:${zone.zoneName}`,
    })
    return response(
      { message, ok: false, zone: zone.zoneName },
      error instanceof CdnConfigurationError ? 409 : 502,
    )
  }
}

/** POST /api/cdn/purge { id, urls?: string[] }. A missing urls array purges the
 * whole zone, so the API response makes that fact unmistakable and is no-store. */
export const cdnPurge: Endpoint['handler'] = async (req) => {
  if (!(await allowed(req))) return response({ message: 'forbidden', ok: false }, 403)
  const data = await body(req)
  const id = zoneId(data)
  if (!id) return response({ message: 'id must be a UUID', ok: false }, 400)
  const urls =
    Array.isArray(data.urls) && data.urls.every((item) => typeof item === 'string')
      ? data.urls
      : null
  if (data.urls !== undefined && !urls)
    return response({ message: 'urls must be an array of strings', ok: false }, 400)

  const raw = await zoneById(req, id)
  if (!raw) return response({ message: 'cdn zone not found', ok: false }, 404)
  const zone = cdnZoneInput(raw)
  try {
    const result = await purgeCdnZone(await withCdnCredentials(req, raw), urls)
    await req.payload.update({
      id: zone.id,
      collection: 'cdn-zones',
      data: { lastPurgeAt: new Date().toISOString() },
      depth: 0,
      overrideAccess: true,
      req,
    })
    await audit(req, zone, 'purge', true, formatCdnActions(result.actions))
    return response({
      actions: result.actions,
      ok: true,
      scope: urls?.length ? 'urls' : 'everything',
      zone: zone.zoneName,
    })
  } catch (error) {
    await audit(
      req,
      zone,
      'purge',
      false,
      error instanceof Error ? error.message : 'CDN purge failed',
    )
    const message = error instanceof Error ? error.message : 'CDN purge failed'
    req.payload.logger.warn({
      err: error as Error,
      msg: `CDN purge failed for ${zone.provider}:${zone.zoneName}`,
    })
    return response(
      { message, ok: false, zone: zone.zoneName },
      error instanceof CdnConfigurationError ? 409 : 502,
    )
  }
}

/** GET /api/cdn/status — operational projection only. It deliberately reads a
 * narrow selected shape so adding a new credential field cannot accidentally make
 * it observable through this convenience endpoint. */
export const cdnStatus: Endpoint['handler'] = async (req) => {
  if (!(await allowed(req))) return response({ message: 'forbidden', ok: false }, 403)
  const found = await req.payload.find({
    collection: 'cdn-zones',
    depth: 0,
    limit: 100,
    overrideAccess: true,
    pagination: false,
    req,
    select: {
      active: true,
      lastConnectionTestAt: true,
      lastConnectionTestOk: true,
      lastDiscoverAt: true,
      lastPurgeAt: true,
      lastSyncAt: true,
      lastSyncDetail: true,
      lastSyncOk: true,
      originTarget: true,
      provider: true,
      providerStatus: true,
      providerZoneId: true,
      site: true,
      zoneName: true,
    },
  })
  return response({ ok: true, zones: found.docs })
}

/**
 * POST /api/cdn/zones/test-connection { id }
 *
 * Validate a zone's provider credentials with a single read, and record the
 * outcome on the row. Read-only at the provider: it never creates, edits or
 * deletes a zone, record or setting. This is the "is this token still good, and
 * can it see this zone?" check an operator runs before a sync — separate from
 * `POST /api/cdn/sync`, which mutates. Platform staff only; no API key qualifies.
 */
export const cdnZoneTestConnection: Endpoint['handler'] = async (req) => {
  if (!(await allowed(req))) return response({ message: 'forbidden', ok: false }, 403)
  const id = zoneId(await body(req))
  if (!id) return response({ message: 'id must be a UUID', ok: false }, 400)

  const raw = await zoneById(req, id)
  if (!raw) return response({ message: 'cdn zone not found', ok: false }, 404)
  const zone = cdnZoneInput(raw)

  try {
    const result = await testCdnConnection(await withCdnCredentials(req, raw))
    await req.payload.update({
      id: zone.id,
      collection: 'cdn-zones',
      data: {
        lastConnectionTestAt: result.checkedAt,
        lastConnectionTestDetail: result.message.slice(0, 1000),
        lastConnectionTestOk: result.ok,
      },
      depth: 0,
      overrideAccess: true,
      req,
    })
    return response({ ...result, zone: zone.zoneName }, result.ok ? 200 : 502)
  } catch (error) {
    const message = error instanceof Error ? error.message : 'CDN connection test failed'
    req.payload.logger.warn({
      err: error as Error,
      msg: `CDN connection test failed for ${zone.provider}:${zone.zoneName}`,
    })
    return response(
      { message, ok: false, zone: zone.zoneName },
      error instanceof CdnConfigurationError ? 409 : 502,
    )
  }
}

/**
 * POST /api/cdn/zones/discover { id }
 *
 * Read the authoritative remote state of a zone — zone, nameservers, DNS records
 * and settings — without mutating anything. This is the "import existing state"
 * step: the admin sees what is already at the provider (including which records
 * carry the CMS marker) before adopting or reconciling it. Platform staff only.
 */
export const cdnZoneDiscover: Endpoint['handler'] = async (req) => {
  if (!(await allowed(req))) return response({ message: 'forbidden', ok: false }, 403)
  const id = zoneId(await body(req))
  if (!id) return response({ message: 'id must be a UUID', ok: false }, 400)

  const raw = await zoneById(req, id)
  if (!raw) return response({ message: 'cdn zone not found', ok: false }, 404)
  const zone = cdnZoneInput(raw)

  try {
    const result = await discoverCdnZone(await withCdnCredentials(req, raw))
    await req.payload.update({
      id: zone.id,
      collection: 'cdn-zones',
      data: {
        lastDiscoverAt: result.remote.readAt,
        ...(result.remote.providerZoneId ? { providerZoneId: result.remote.providerZoneId } : {}),
        ...(result.remote.status ? { providerStatus: result.remote.status } : {}),
        ...(result.remote.nameservers.length
          ? {
              providerNameservers: result.remote.nameservers.map((hostname) => ({ hostname })),
            }
          : {}),
      },
      depth: 0,
      overrideAccess: true,
      req,
    })
    return response({ actions: result.actions, ok: true, remote: result.remote, zone: zone.zoneName })
  } catch (error) {
    const message = error instanceof Error ? error.message : 'CDN discovery failed'
    req.payload.logger.warn({
      err: error as Error,
      msg: `CDN discovery failed for ${zone.provider}:${zone.zoneName}`,
    })
    return response(
      { message, ok: false, zone: zone.zoneName },
      error instanceof CdnConfigurationError ? 409 : 502,
    )
  }
}

/**
 * POST /api/cdn/zones/diff { id }
 *
 * Dry-run preview: read the authoritative remote state and diff it against the
 * zone's desired state, without mutating anything. This is the "inspect/diff"
 * step of sync — the admin sees exactly which records would be created, which
 * would drift, which are foreign (not touched), and which settings the provider
 * does not support — before running `POST /api/cdn/sync` to apply. Platform
 * staff only; no API key qualifies.
 */
export const cdnZoneDiff: Endpoint['handler'] = async (req) => {
  if (!(await allowed(req))) return response({ message: 'forbidden', ok: false }, 403)
  const id = zoneId(await body(req))
  if (!id) return response({ message: 'id must be a UUID', ok: false }, 400)

  const raw = await zoneById(req, id)
  if (!raw) return response({ message: 'cdn zone not found', ok: false }, 404)
  const zone = cdnZoneInput(raw)

  try {
    const discovered = await discoverCdnZone(await withCdnCredentials(req, raw))
    const result: CdnDiffResult = diffCdnZone(zone, discovered.remote)
    return response({
      actions: discovered.actions,
      capabilities: providerCapabilities(zone.provider),
      diff: result,
      ok: true,
      remote: discovered.remote,
      zone: zone.zoneName,
    })
  } catch (error) {
    const message = error instanceof Error ? error.message : 'CDN diff failed'
    req.payload.logger.warn({
      err: error as Error,
      msg: `CDN diff failed for ${zone.provider}:${zone.zoneName}`,
    })
    return response(
      { message, ok: false, zone: zone.zoneName },
      error instanceof CdnConfigurationError ? 409 : 502,
    )
  }
}

/**
 * POST /api/cdn/zones/health { id, allowPrivateOrigin? }
 *
 * Run the bounded origin/edge probe pipeline and return an origin-vs-public
 * readiness verdict. This is the diagnostic that catches a site answering 200
 * locally while the public CDN path is broken — in particular an origin serving
 * a default Traefik certificate. Platform staff only.
 *
 * The pipeline only probes the zone's own origin target and zone name, never a
 * request-supplied URL. Private origin addresses are refused unless the caller
 * explicitly passes `allowPrivateOrigin: true` (operator opt-in for staging).
 */
export const cdnZoneHealth: Endpoint['handler'] = async (req) => {
  if (!(await allowed(req))) return response({ message: 'forbidden', ok: false }, 403)
  const data = await body(req)
  const id = zoneId(data)
  if (!id) return response({ message: 'id must be a UUID', ok: false }, 400)

  const raw = await zoneById(req, id)
  if (!raw) return response({ message: 'cdn zone not found', ok: false }, 404)
  const zone = cdnZoneInput(raw)

  try {
    const credentialsZone = await withCdnCredentials(req, raw)

    // Resolve the shared account's origin target for the probe planner.
    const accountRef = (raw as unknown as Record<string, unknown>).account as
      | { id?: string }
      | string
      | null
      | undefined
    const accountId = typeof accountRef === 'string' ? accountRef : accountRef?.id
    let accountOrigin: string | null = null
    if (accountId) {
      const account = (await req.payload.findByID({
        collection: 'cdn-accounts',
        depth: 0,
        disableErrors: true,
        id: accountId,
        overrideAccess: true,
        req,
      })) as null | { originTarget?: string | null }
      accountOrigin = account?.originTarget ?? null
    }

    const discovered = await discoverCdnZone(credentialsZone)
    const probes = planZoneProbes(credentialsZone, discovered.remote, accountOrigin)
    const results = await runZoneProbes(probes, {
      allowPrivateOrigin: data.allowPrivateOrigin === true,
    })
    const verdict = summarizeProbeResults(results)

    await req.payload.update({
      id: zone.id,
      collection: 'cdn-zones',
      data: { lastDiscoverAt: discovered.remote.readAt },
      depth: 0,
      overrideAccess: true,
      req,
    })
    return response({ ok: true, probes: results, verdict, zone: zone.zoneName })
  } catch (error) {
    const message = error instanceof Error ? error.message : 'CDN health probe failed'
    req.payload.logger.warn({
      err: error as Error,
      msg: `CDN health probe failed for ${zone.provider}:${zone.zoneName}`,
    })
    return response(
      { message, ok: false, zone: zone.zoneName },
      error instanceof CdnConfigurationError ? 409 : 502,
    )
  }
}

/**
 * POST /api/cdn/zones/adopt { id, providerRecordIds: string[] }
 *
 * Explicitly adopt foreign remote records into CMS management before sync will
 * reconcile them. A remote record is only mutated by sync when the CMS owns it;
 * adoption is the step that records ownership. Records whose remote id is not
 * present, or that would collide, are refused. Platform staff only.
 */
export const cdnZoneAdopt: Endpoint['handler'] = async (req) => {
  if (!(await allowed(req))) return response({ message: 'forbidden', ok: false }, 403)
  const data = await body(req)
  const id = zoneId(data)
  if (!id) return response({ message: 'id must be a UUID', ok: false }, 400)

  const ids =
    Array.isArray(data.providerRecordIds) &&
    data.providerRecordIds.every((item) => typeof item === 'string')
      ? (data.providerRecordIds as string[])
      : null
  if (data.providerRecordIds !== undefined && !ids)
    return response({ message: 'providerRecordIds must be an array of strings', ok: false }, 400)

  const raw = await zoneById(req, id)
  if (!raw) return response({ message: 'cdn zone not found', ok: false }, 404)
  const zone = cdnZoneInput(raw)

  try {
    const credentialsZone = await withCdnCredentials(req, raw)
    const discovered = await discoverCdnZone(credentialsZone)
    const result = adoptRemoteRecords(credentialsZone, discovered.remote, ids ?? [])

    await req.payload.update({
      id: zone.id,
      collection: 'cdn-zones',
      data: { dnsRecords: result.zone.dnsRecords } as never,
      depth: 0,
      overrideAccess: true,
      req,
    })

    // Adoption mutates desired state, so it is audited: what was adopted, what
    // was refused, and whether the operation succeeded overall.
    const summary = formatCdnAdoptionSummary(result)
    try {
      await req.payload.create({
        collection: 'cdn-events',
        data: {
          ok: result.adopted.length > 0,
          operation: 'adopt',
          summary: summary.slice(0, 4000),
          zone: raw.id,
        },
        depth: 0,
        overrideAccess: true,
        req,
      })
    } catch (error) {
      req.payload.logger.error({
        err: error as Error,
        msg: `could not write CDN adoption event for ${zone.zoneName}`,
      })
    }

    return response({
      adopted: result.adopted,
      ok: true,
      refused: result.refused,
      zone: zone.zoneName,
    })
  } catch (error) {
    const message = error instanceof Error ? error.message : 'CDN adoption failed'
    req.payload.logger.warn({
      err: error as Error,
      msg: `CDN adoption failed for ${zone.provider}:${zone.zoneName}`,
    })
    return response(
      { message, ok: false, zone: zone.zoneName },
      error instanceof CdnConfigurationError ? 409 : 502,
    )
  }
}

/**
 * POST /api/cdn/zones/find { account }
 *
 * List the zones the provider account already holds, for the "find existing
 * zone" step of the connection workflow. Read-only: no zone is created or
 * mutated, and no credentials or records are returned — only id/name/status.
 * Platform staff only.
 */
export const cdnZoneFind: Endpoint['handler'] = async (req) => {
  if (!(await allowed(req))) return response({ message: 'forbidden', ok: false }, 403)
  const data = await body(req)
  const accountId = typeof data.account === 'string' ? data.account : null
  if (!accountId) return response({ message: 'account must be a string', ok: false }, 400)

  try {
    const account = await findCdnAccountWithSecret(req, accountId)
    if (!account) return response({ message: 'account not found', ok: false }, 404)
    if (account.enabled === false)
      return response({ message: 'account disabled', ok: false }, 409)

    const provider = String(account.provider) as CdnProvider
    const input = {
      provider,
      zoneName: '',
      credentials: {
        apiToken: (account.credentials as { apiToken?: string } | undefined)?.apiToken as string,
      },
    } as CdnZoneInput
    const zones = await listRemoteZones(input)
    return response({ ok: true, provider, zones })
  } catch (error) {
    const message = error instanceof Error ? error.message : 'CDN zone listing failed'
    req.payload.logger.warn({
      err: error as Error,
      msg: `CDN zone listing failed for account ${accountId}`,
    })
    return response(
      { message, ok: false },
      error instanceof CdnConfigurationError ? 409 : 502,
    )
  }
}

/**
 * POST /api/cdn/zones/connect { account, remoteZoneId, site, zoneName }
 *
 * Connect an existing provider zone to a site: creates the CMS zone record
 * that references the remote zone by its provider id, so the next sync reads
 * (rather than creates) it. The zone name must be a hostname of the named
 * site. `provisionIfMissing` is false — the zone already exists at the
 * provider. Platform staff only.
 */
export const cdnZoneConnect: Endpoint['handler'] = async (req) => {
  if (!(await allowed(req))) return response({ message: 'forbidden', ok: false }, 403)
  const data = await body(req)
  const accountId = typeof data.account === 'string' ? data.account : null
  const remoteZoneId = typeof data.remoteZoneId === 'string' ? data.remoteZoneId : null
  const siteId = typeof data.site === 'string' ? data.site : null
  const candidate = typeof data.zoneName === 'string' ? data.zoneName : ''
  if (!accountId || !remoteZoneId || !siteId)
    return response(
      { message: 'account, remoteZoneId and site are required', ok: false },
      400,
    )

  const account = await findCdnAccountWithSecret(req, accountId)
  if (!account) return response({ message: 'account not found', ok: false }, 404)
  if (account.enabled === false)
    return response({ message: 'account disabled', ok: false }, 409)

  const site = await req.payload.findByID({
    id: siteId,
    collection: 'sites',
    depth: 0,
    overrideAccess: true,
    req,
  })
  if (!site) return response({ message: 'site not found', ok: false }, 404)

  let zoneName: string
  try {
    zoneName = assertZoneBelongsToSite(
      site as never,
      candidate,
      candidate ? await otherSitesHostnames(req, siteId, candidate) : [],
    )
  } catch (error) {
    const refused = refusal(error)
    if (refused) return refused
    throw error
  }

  try {
    await withDerivedSiteWrite(req, () =>
      req.payload.create({
        collection: 'cdn-zones',
        data: {
          account: accountId,
          active: true,
          dnsRecords: [],
          managedBy: 'platform',
          provider: account.provider,
          provisionIfMissing: false,
          providerZoneId: remoteZoneId,
          site: siteId,
          syncRequestedAt: new Date().toISOString(),
          zoneName,
        } as never,
        depth: 0,
        overrideAccess: true,
        req,
      }),
    )
  } catch (error) {
    req.payload.logger.warn({
      err: error as Error,
      msg: `CDN zone connect refused for ${zoneName}`,
    })
    return response({ message: 'این دامنه از قبل در CDN ثبت شده است.', ok: false }, 409)
  }

  return response({ ok: true, provider: account.provider, state: 'queued', zoneName }, 202)
}

/**
 * POST /api/cdn/accounts/test { provider, apiToken }
 *
 * Validate provider credentials before saving an account — the account wizard's
 * "test" step. Lists the zones the token can see; a bad/expired token throws and
 * returns a 409 with a provider-specific message. Platform staff only.
 */
export const cdnAccountTest: Endpoint['handler'] = async (req) => {
  if (!(await allowed(req))) return response({ message: 'forbidden', ok: false }, 403)
  const data = await body(req)
  const provider = typeof data.provider === 'string' ? data.provider : null
  const apiToken = typeof data.apiToken === 'string' ? data.apiToken : null
  if (!provider || !apiToken)
    return response({ message: 'provider and apiToken are required', ok: false }, 400)
  if (provider !== 'arvancloud' && provider !== 'cloudflare')
    return response({ message: 'provider must be arvancloud or cloudflare', ok: false }, 400)

  try {
    const input = {
      provider: provider as CdnProvider,
      zoneName: '',
      credentials: { apiToken },
    } as CdnZoneInput
    const zones = await listRemoteZones(input)
    return response({ ok: true, provider, zones })
  } catch (error) {
    const message = error instanceof Error ? error.message : 'credential validation failed'
    return response({ message, ok: false }, 409)
  }
}

/**
 * POST /api/cdn/accounts { provider, apiToken, name, originTarget?, tenantSelfService? }
 *
 * Create a platform CDN account. The apiToken is encrypted on save by the
 * collection's beforeChange hook. The provider is validated and locked.
 * Platform staff only.
 */
export const cdnAccountCreate: Endpoint['handler'] = async (req) => {
  if (!(await allowed(req))) return response({ message: 'forbidden', ok: false }, 403)
  const data = await body(req)
  const provider = typeof data.provider === 'string' ? data.provider : null
  const apiToken = typeof data.apiToken === 'string' ? data.apiToken : null
  const name = typeof data.name === 'string' ? data.name : null
  if (!provider || !apiToken || !name)
    return response(
      { message: 'provider, apiToken and name are required', ok: false },
      400,
    )

  try {
    const created = await req.payload.create({
      collection: 'cdn-accounts',
      data: {
        provider,
        credentials: { apiToken },
        enabled: data.enabled !== false,
        name,
        originTarget: typeof data.originTarget === 'string' ? data.originTarget : undefined,
        tenantSelfService: data.tenantSelfService === true,
        ...(provider === 'cloudflare' && typeof data.cloudflareAccountId === 'string'
          ? { cloudflareAccountId: data.cloudflareAccountId }
          : {}),
      } as never,
      depth: 0,
      overrideAccess: true,
      req,
    })
    return response({ ok: true, id: created.id, provider, state: 'created' })
  } catch (error) {
    const message = error instanceof Error ? error.message : 'account creation failed'
    req.payload.logger.warn({
      err: error as Error,
      msg: `CDN account creation failed for ${provider}`,
    })
    return response(
      { message, ok: false },
      error instanceof CdnConfigurationError ? 409 : 502,
    )
  }
}

/* ------------------------------------------------------------------ */
/* Site-scoped — what a tenant may see and do about its own zone        */
/* ------------------------------------------------------------------ */

/**
 * `GET /api/site/cdn` — the operational state of the caller's own zone.
 *
 * Site key only, and read-only by construction. The builder (the POS/accounting
 * platform) walks an owner through putting their site behind ArvanCloud, and
 * that walk needs two facts it cannot invent: is there a zone yet, and which
 * nameservers or records must be set at the registrar. Both are observations,
 * so they are safe to hand a tenant.
 *
 * What is *not* safe, and stays platform-staff work behind a superadmin session
 * (`POST /api/cdn/sync`, which refuses every API key including a platform one):
 * creating a zone, and writing DNS, TLS or WAF state at the provider. This
 * endpoint therefore selects a narrow projection rather than the document —
 * adding a credential field later cannot accidentally make it observable here.
 *
 * A site with no zone is not an error: `configured: false` is the answer the
 * question is asking for.
 */
export const siteCdnStatus: Endpoint['handler'] = async (req) => {
  const site = await siteForDomainKey(req)
  if (!site) {
    return response({ message: 'این عملیات فقط با کلید API همان سایت ممکن است.', ok: false }, 403)
  }

  const found = await req.payload.find({
    collection: 'cdn-zones',
    depth: 0,
    limit: 10,
    overrideAccess: true,
    pagination: false,
    req,
    select: {
      active: true,
      dnsRecords: true,
      lastPurgeAt: true,
      lastSyncAt: true,
      lastSyncDetail: true,
      lastSyncOk: true,
      managedBy: true,
      provider: true,
      providerNameservers: true,
      providerStatus: true,
      site: true,
      syncRequestedAt: true,
      zoneName: true,
    },
    where: { site: { equals: site.id } },
  })

  const zone = primaryZone(found.docs, String(site.domain))
  if (!zone) {
    return response({
      active: false,
      configured: false,
      lastPurgeAt: null,
      lastSyncAt: null,
      lastSyncDetail: null,
      lastSyncOk: null,
      managedBy: null,
      nameservers: [],
      ok: true,
      provider: null,
      providerStatus: null,
      records: [],
      selfService: await selfServiceProviders(req),
      syncPending: false,
      zoneName: null,
    })
  }

  const nameservers = (zone.providerNameservers ?? [])
    .map((entry) => (typeof entry?.hostname === 'string' ? entry.hostname : ''))
    .filter(Boolean)

  // Only the shape of a record — never a provider id, never a credential. A
  // tenant's own row also carries its row `id`, which is what `PUT
  // /api/site/cdn/records` matches on to update rather than duplicate it.
  const managedBy = zone.managedBy === 'tenant' ? 'tenant' : 'platform'
  const records = (zone.dnsRecords ?? []).map((record) => {
    const editable = managedBy === 'tenant' && record.source === 'tenant'
    return {
      content: String(record.content ?? ''),
      editable,
      ...(editable
        ? { id: record.id ?? null, priority: record.priority ?? null, ttl: record.ttl ?? null }
        : {}),
      name: String(record.name ?? ''),
      proxied: record.proxied ?? null,
      type: String(record.type ?? ''),
    }
  })

  return response({
    active: zone.active === true,
    configured: true,
    lastPurgeAt: zone.lastPurgeAt ?? null,
    lastSyncAt: zone.lastSyncAt ?? null,
    lastSyncDetail: zone.lastSyncDetail ?? null,
    lastSyncOk: zone.lastSyncOk ?? null,
    managedBy,
    nameservers,
    ok: true,
    provider: zone.provider ?? null,
    providerStatus: zone.providerStatus ?? null,
    records,
    syncPending: Boolean(zone.syncRequestedAt),
    zoneName: zone.zoneName ?? null,
  })
}

/**
 * `POST /api/site/cdn/purge` — empty this site's own edge cache.
 *
 * The one CDN *write* a tenant gets, and it is deliberately the one that
 * cannot hurt anybody: a purge drops cached copies of the site's own pages and
 * nothing else. Publishing already purges through the CMS's own hooks; this is
 * the "it is still showing the old price" button, and refusing it would push
 * owners to ask staff to run a platform-wide purge instead — a worse outcome
 * for the same operation.
 */
export const siteCdnPurge: Endpoint['handler'] = async (req) => {
  const site = await siteForDomainKey(req)
  if (!site) {
    return response({ message: 'این عملیات فقط با کلید API همان سایت ممکن است.', ok: false }, 403)
  }

  const data = await body(req)
  const urls =
    Array.isArray(data.urls) && data.urls.every((item) => typeof item === 'string')
      ? (data.urls as string[])
      : null
  if (data.urls !== undefined && !urls) {
    return response({ message: 'urls must be an array of strings', ok: false }, 400)
  }

  req.context[CDN_SECRET_READ_CONTEXT_KEY] = true
  let raw
  try {
    const found = await req.payload.find({
      collection: 'cdn-zones',
      depth: 0,
      limit: 10,
      overrideAccess: true,
      pagination: false,
      req,
      where: { site: { equals: site.id } },
    })
    raw = primaryZone(found.docs, String(site.domain))
  } finally {
    delete req.context[CDN_SECRET_READ_CONTEXT_KEY]
  }

  if (!raw) return response({ message: 'برای این سایت CDN تنظیم نشده است.', ok: false }, 404)
  // A zone the platform has not switched on manages nothing at the provider
  // yet; purging it would be a call that silently does nothing.
  if (raw.active !== true) {
    return response({ message: 'CDN این سایت هنوز فعال نشده است.', ok: false }, 409)
  }

  const zone = cdnZoneInput(raw)
  try {
    const result = await purgeCdnZone(await withCdnCredentials(req, raw), urls)
    await req.payload.update({
      id: zone.id,
      collection: 'cdn-zones',
      data: { lastPurgeAt: new Date().toISOString() },
      depth: 0,
      overrideAccess: true,
      req,
    })
    await audit(req, zone, 'purge', true, formatCdnActions(result.actions))
    return response({ ok: true, scope: urls?.length ? 'urls' : 'everything', zone: zone.zoneName })
  } catch (error) {
    await audit(
      req,
      zone,
      'purge',
      false,
      error instanceof Error ? error.message : 'CDN purge failed',
    )
    req.payload.logger.warn({
      err: error as Error,
      msg: `CDN purge failed for ${zone.provider}:${zone.zoneName}`,
    })
    // The tenant is told it failed, not *how*: a purge error can name the
    // provider account behind the site.
    return response({ message: 'پاک‌سازی کش انجام نشد.', ok: false }, 502)
  }
}

/* ------------------------------------------------------------------ */
/* Tenant self-service on the platform's shared CDN account             */
/* ------------------------------------------------------------------ */

const forbiddenForSite = () =>
  response({ message: 'این عملیات فقط با کلید API همان سایت ممکن است.', ok: false }, 403)

const refusal = (error: unknown): null | Response =>
  error instanceof TenantCdnRefusal
    ? response({ message: error.message, ok: false }, error.status)
    : null

/** Which providers a tenant may self-serve on. Provider names only — the account
 * row, its id and its token never leave this module. */
const selfServiceProviders = async (req: PayloadRequest): Promise<string[]> => {
  const found = await req.payload.find({
    collection: 'cdn-accounts',
    depth: 0,
    limit: 10,
    overrideAccess: true,
    pagination: false,
    req,
    select: { provider: true },
    where: { and: [{ tenantSelfService: { equals: true } }, { enabled: { equals: true } }] },
  })
  return [...new Set(found.docs.map((doc) => String(doc.provider)))].sort()
}

/** A site may have more than one DNS zone (a primary and a legacy alias). The
 * tenant card and purge must mean the primary one, not whichever row the database
 * returned first. */
const primaryZone = <T extends { zoneName?: unknown }>(docs: T[], domain: string): T | undefined =>
  docs.find((doc) => String(doc.zoneName ?? '').toLowerCase() === domain.toLowerCase()) ?? docs[0]

/** The caller's own zone, located by the key's site and nothing else — no request
 * ever names a zone id, so there is no id to swap for another tenant's. */
const ownZone = async (req: PayloadRequest, siteId: string, siteDomain: string) => {
  const found = await req.payload.find({
    collection: 'cdn-zones',
    depth: 0,
    limit: 10,
    overrideAccess: true,
    pagination: false,
    req,
    select: {
      dnsRecords: true,
      lastSyncAt: true,
      managedBy: true,
      pendingRecordDeletes: true,
      syncRequestedAt: true,
      zoneName: true,
    },
    where: { site: { equals: siteId } },
  })
  return primaryZone(found.docs, siteDomain) ?? null
}

const notSelfServed = () =>
  response(
    { message: 'CDN این سایت توسط پشتیبانی مدیریت می‌شود و از اینجا قابل تغییر نیست.', ok: false },
    409,
  )

/** Hostnames of every *other* site that could fall inside `zoneName`. `contains`
 * over-selects (`acme.ir` matches `notacme.ir`); `assertZoneBelongsToSite` does the
 * exact suffix test. */
const otherSitesHostnames = async (
  req: PayloadRequest,
  siteId: string,
  zoneName: string,
): Promise<string[]> => {
  const found = await req.payload.find({
    collection: 'sites',
    depth: 0,
    limit: 100,
    overrideAccess: true,
    pagination: false,
    req,
    select: { domain: true, domains: true },
    where: {
      and: [
        { id: { not_equals: siteId } },
        {
          or: [{ domain: { contains: zoneName } }, { 'domains.hostname': { contains: zoneName } }],
        },
      ],
    },
  })
  return found.docs.flatMap((doc) => [
    String(doc.domain ?? ''),
    ...((doc.domains ?? []) as Array<{ hostname?: null | string }>).map((row) =>
      String(row?.hostname ?? ''),
    ),
  ])
}

/**
 * `POST /api/site/cdn/zone { zoneName, provider? }` — put one of this site's own
 * hostnames behind the platform's shared CDN account.
 *
 * Site key only. The zone name must be a hostname of this site (or its immediate
 * parent) and no other site may hold a hostname inside it. The records written are
 * the platform's template — this site's hostnames, proxied, pointing at the
 * operator's origin — and TLS/cache/WAF take the collection's safe defaults. The
 * provider work happens in the `cdnZoneSync` task, so this answers `202` at once;
 * `GET /api/site/cdn` shows the nameservers to set at the registrar once it ran.
 */
export const siteCdnCreateZone: Endpoint['handler'] = async (req) => {
  const site = await siteForDomainKey(req)
  if (!site) return forbiddenForSite()

  const data = await body(req)
  const requested = typeof data.provider === 'string' ? data.provider : null
  const accounts = await req.payload.find({
    collection: 'cdn-accounts',
    depth: 0,
    limit: 10,
    overrideAccess: true,
    pagination: false,
    req,
    select: { originTarget: true, provider: true },
    where: { and: [{ tenantSelfService: { equals: true } }, { enabled: { equals: true } }] },
  })
  const candidates = accounts.docs.filter((doc) => !requested || doc.provider === requested)
  if (!candidates.length)
    return response(
      { message: 'افزودن دامنه به CDN برای این ارائه‌دهنده فعال نیست.', ok: false },
      409,
    )
  if (candidates.length > 1)
    return response({ message: 'ارائه‌دهنده (provider) را مشخص کنید.', ok: false }, 400)
  const account = candidates[0]!

  if (await ownZone(req, String(site.id), String(site.domain)))
    return response({ message: 'این سایت از قبل یک zone CDN دارد.', ok: false }, 409)

  let zoneName: string
  let dnsRecords: ZoneRecord[]
  try {
    const candidate = typeof data.zoneName === 'string' ? normalizeDomain(data.zoneName) : ''
    zoneName = assertZoneBelongsToSite(
      site,
      candidate,
      candidate ? await otherSitesHostnames(req, String(site.id), candidate) : [],
    )
    // A tenant never chooses its origin; the shared account's target is resolved
    // (and validated) here. A per-zone override is operator-only and is set on the
    // row directly, never from tenant input.
    dnsRecords = templateRecords(site, zoneName, resolveOriginTarget(null, account.originTarget).originTarget)
  } catch (error) {
    const refused = refusal(error)
    if (refused) return refused
    throw error
  }

  try {
    await withDerivedSiteWrite(req, () =>
      req.payload.create({
        collection: 'cdn-zones',
        data: {
          account: account.id,
          active: true,
          dnsRecords,
          managedBy: 'tenant',
          provider: account.provider,
          provisionIfMissing: true,
          site: site.id,
          syncRequestedAt: new Date().toISOString(),
          zoneName,
        } as never,
        depth: 0,
        overrideAccess: true,
        req,
      }),
    )
  } catch (error) {
    // Unique zone name / provider-zone key: the domain is already some site's zone.
    // Which site is not the caller's business.
    req.payload.logger.warn({
      err: error as Error,
      msg: `tenant CDN zone create refused for ${zoneName}`,
    })
    return response({ message: 'این دامنه از قبل در CDN ثبت شده است.', ok: false }, 409)
  }

  return response({ ok: true, provider: account.provider, state: 'queued', zoneName }, 202)
}

/**
 * `PUT /api/site/cdn/records { records: [...] }` — replace this site's *own* DNS
 * records in its self-served zone. The full desired list: a row omitted is
 * deleted at the provider on the next sync (only if the CMS created it). Every
 * row is DNS-only; platform rows are untouched and cannot be shadowed.
 */
export const siteCdnPutRecords: Endpoint['handler'] = async (req) => {
  const site = await siteForDomainKey(req)
  if (!site) return forbiddenForSite()
  const zone = await ownZone(req, String(site.id), String(site.domain))
  if (!zone) return response({ message: 'برای این سایت CDN تنظیم نشده است.', ok: false }, 404)
  if (zone.managedBy !== 'tenant') return notSelfServed()

  const data = await body(req)
  const stored = (zone.dnsRecords ?? []) as ZoneRecord[]
  let merged
  try {
    const tenant = parseTenantRecords(
      data.records,
      String(zone.zoneName),
      stored.filter((record) => record.source !== 'tenant'),
    )
    merged = mergeTenantRecords(stored, tenant)
  } catch (error) {
    const refused = refusal(error)
    if (refused) return refused
    throw error
  }

  const pending = [
    ...((zone.pendingRecordDeletes ?? []) as Array<{ providerRecordId?: null | string }>)
      .map((row) => row.providerRecordId)
      .filter((id): id is string => typeof id === 'string' && Boolean(id)),
    ...merged.removedProviderRecordIds,
  ]
  await req.payload.update({
    id: zone.id,
    collection: 'cdn-zones',
    data: {
      dnsRecords: merged.dnsRecords,
      pendingRecordDeletes: [...new Set(pending)].map((providerRecordId) => ({ providerRecordId })),
      syncRequestedAt: new Date().toISOString(),
    } as never,
    depth: 0,
    overrideAccess: true,
    req,
  })
  return response({ ok: true, records: merged.dnsRecords.length, state: 'queued' }, 202)
}

/** A re-check costs several provider calls, so one per minute per zone. */
const RESYNC_INTERVAL_MS = 60_000

/** `POST /api/site/cdn/sync` — ask for a re-check of a self-served zone (has the
 * registrar picked up the nameservers yet?). Queued, idempotent, rate-limited. */
export const siteCdnRequestSync: Endpoint['handler'] = async (req) => {
  const site = await siteForDomainKey(req)
  if (!site) return forbiddenForSite()
  const zone = await ownZone(req, String(site.id), String(site.domain))
  if (!zone) return response({ message: 'برای این سایت CDN تنظیم نشده است.', ok: false }, 404)
  if (zone.managedBy !== 'tenant') return notSelfServed()
  if (zone.syncRequestedAt) return response({ ok: true, state: 'queued' }, 202)
  const last = zone.lastSyncAt ? Date.parse(String(zone.lastSyncAt)) : 0
  if (Date.now() - last < RESYNC_INTERVAL_MS)
    return response({ message: 'کمی بعد دوباره تلاش کنید.', ok: false }, 429)

  await req.payload.update({
    id: zone.id,
    collection: 'cdn-zones',
    data: { syncRequestedAt: new Date().toISOString() } as never,
    depth: 0,
    overrideAccess: true,
    req,
  })
  return response({ ok: true, state: 'queued' }, 202)
}

/**
 * `DELETE /api/site/cdn/zone` — detach this site's self-served zone. Deliberately
 * changes nothing at the provider: the domain's nameservers still point there, and
 * deleting the remote zone would take the site offline. The operator cleans up the
 * account side; the tenant moves its nameservers back first.
 */
export const siteCdnDeleteZone: Endpoint['handler'] = async (req) => {
  const site = await siteForDomainKey(req)
  if (!site) return forbiddenForSite()
  const zone = await ownZone(req, String(site.id), String(site.domain))
  if (!zone) return response({ message: 'برای این سایت CDN تنظیم نشده است.', ok: false }, 404)
  if (zone.managedBy !== 'tenant') return notSelfServed()

  await req.payload.delete({
    id: zone.id,
    collection: 'cdn-zones',
    depth: 0,
    overrideAccess: true,
    req,
  })
  return response({ ok: true, removed: zone.zoneName })
}

export const cdnEndpoints: Endpoint[] = [
  { handler: cdnStatus, method: 'get', path: '/cdn/status' },
  { handler: cdnSync, method: 'post', path: '/cdn/sync' },
  { handler: cdnPurge, method: 'post', path: '/cdn/purge' },
  { handler: cdnZoneTestConnection, method: 'post', path: '/cdn/zones/test-connection' },
  { handler: cdnZoneDiscover, method: 'post', path: '/cdn/zones/discover' },
  { handler: cdnZoneDiff, method: 'post', path: '/cdn/zones/diff' },
  { handler: cdnZoneHealth, method: 'post', path: '/cdn/zones/health' },
  { handler: cdnZoneAdopt, method: 'post', path: '/cdn/zones/adopt' },
  { handler: cdnZoneFind, method: 'post', path: '/cdn/zones/find' },
  { handler: cdnZoneConnect, method: 'post', path: '/cdn/zones/connect' },
  { handler: cdnAccountTest, method: 'post', path: '/cdn/accounts/test' },
  { handler: cdnAccountCreate, method: 'post', path: '/cdn/accounts' },
  { handler: siteCdnStatus, method: 'get', path: '/site/cdn' },
  { handler: siteCdnPurge, method: 'post', path: '/site/cdn/purge' },
  { handler: siteCdnCreateZone, method: 'post', path: '/site/cdn/zone' },
  { handler: siteCdnDeleteZone, method: 'delete', path: '/site/cdn/zone' },
  { handler: siteCdnPutRecords, method: 'put', path: '/site/cdn/records' },
  { handler: siteCdnRequestSync, method: 'post', path: '/site/cdn/sync' },
]
