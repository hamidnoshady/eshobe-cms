import type { Payload, PayloadRequest } from 'payload'

import { decryptCdnSecret } from './crypto'
import type {
  CdnAction,
  CdnArvanOriginHttps,
  CdnConnectionTestResult,
  CdnDiscoveryResult,
  CdnDnsRecord,
  CdnPurgeResult,
  CdnProvider,
  CdnRecordType,
  CdnRemoteDnsRecord,
  CdnRemoteZone,
  CdnRuleAction,
  CdnSecurityRule,
  CdnSyncResult,
  CdnZoneInput,
} from './types'

const CLOUDFLARE_API = 'https://api.cloudflare.com/client/v4'
const ARVAN_API = 'https://napi.arvancloud.ir/cdn/4.0'
const TIMEOUT_MS = 15_000
const CMS_MARKER = 'eshobe-cms'

export class CdnConfigurationError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'CdnConfigurationError'
  }
}

export class CdnProviderError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message)
    this.name = 'CdnProviderError'
  }
}

type ObjectValue = Record<string, unknown>

const object = (value: unknown): ObjectValue =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as ObjectValue) : {}

const array = (value: unknown): ObjectValue[] => (Array.isArray(value) ? value.map(object) : [])

const asString = (value: unknown): string | undefined =>
  typeof value === 'string' ? value : undefined

const action = (
  actions: CdnAction[],
  name: string,
  state: CdnAction['state'],
  detail?: string,
): void => {
  actions.push({ ...(detail ? { detail } : {}), name, state })
}

/** Refuse proxying protocols CDNs cannot carry. This is deliberately enforced
 * before any provider request, rather than trusting either API to fail safely. */
const assertProxyable = (record: CdnDnsRecord): void => {
  if (!record.proxied) return
  if (!['A', 'AAAA', 'CNAME'].includes(record.type)) {
    throw new CdnConfigurationError(
      `${record.type} رکورد قابل پراکسی نیست؛ فقط A، AAAA و CNAME HTTP/HTTPS را فعال کنید.`,
    )
  }
}

/** ArvanCloud API keys are issued as `Apikey <key>` and sent verbatim. Accept a bare
 * key or a legacy `API KEY <key>` paste too, but never double-prefix it. */
const arvanAuthorization = (token: string): string => {
  const trimmed = token.trim()
  if (/^apikey\s+/i.test(trimmed)) return trimmed
  if (/^api\s+key\s+/i.test(trimmed)) return `Apikey ${trimmed.replace(/^api\s+key\s+/i, '')}`
  return `Apikey ${trimmed}`
}

const apiErrorText = (body: unknown, fallback: string): string => {
  const payload = object(body)
  const errors = array(payload.errors)
  const first = object(errors[0])
  const explicit = asString(first.message) ?? asString(payload.message) ?? asString(payload.error)
  // Never put an entire upstream body in an exception: it may have reflected a
  // request header. A short provider message is enough for the admin and logger.
  return explicit?.slice(0, 500) || fallback
}

class ProviderHttp {
  constructor(
    private readonly provider: CdnProvider,
    private readonly token: string,
  ) {}

  async request(path: string, init: RequestInit = {}): Promise<ObjectValue> {
    const response = await fetch(
      `${this.provider === 'cloudflare' ? CLOUDFLARE_API : ARVAN_API}${path}`,
      {
        ...init,
        headers: {
          accept: 'application/json',
          authorization:
            this.provider === 'cloudflare' ? `Bearer ${this.token}` : arvanAuthorization(this.token),
          ...(init.body ? { 'content-type': 'application/json' } : {}),
          ...init.headers,
        },
        cache: 'no-store',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      },
    )
    const body: unknown = await response.json().catch(() => null)

    if (!response.ok)
      throw new CdnProviderError(
        apiErrorText(body, `provider responded ${response.status}`),
        response.status,
      )
    if (this.provider === 'cloudflare') {
      const envelope = object(body)
      if (envelope.success === false)
        throw new CdnProviderError(apiErrorText(envelope, 'Cloudflare rejected the request'))
      return object(envelope.result)
    }
    // ArvanCloud wraps every successful body in `{ data, message }`.
    const envelope = object(body)
    return 'data' in envelope ? object(envelope.data) : envelope
  }

  async list(path: string): Promise<ObjectValue[]> {
    const response = await fetch(
      `${this.provider === 'cloudflare' ? CLOUDFLARE_API : ARVAN_API}${path}`,
      {
        headers: {
          accept: 'application/json',
          authorization:
            this.provider === 'cloudflare' ? `Bearer ${this.token}` : arvanAuthorization(this.token),
        },
        cache: 'no-store',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      },
    )
    const body: unknown = await response.json().catch(() => null)
    if (!response.ok)
      throw new CdnProviderError(
        apiErrorText(body, `provider responded ${response.status}`),
        response.status,
      )
    if (this.provider === 'cloudflare') return array(object(body).result)
    const envelope = object(body)
    return array('data' in envelope ? envelope.data : body)
  }
}

const recordName = (zone: CdnZoneInput, name: string): string =>
  name === '@'
    ? zone.zoneName
    : name.endsWith(`.${zone.zoneName}`)
      ? name
      : `${name}.${zone.zoneName}`

const recordKey = (record: CdnDnsRecord): string | null => (record.id ? `dns:${record.id}` : null)
const ruleKey = (rule: CdnSecurityRule): string | null => (rule.id ? `rule:${rule.id}` : null)

const cloudflareRecord = (zone: CdnZoneInput, record: CdnDnsRecord): ObjectValue => ({
  comment: `${CMS_MARKER}:${zone.id}:${record.id ?? record.name}`,
  content: record.content,
  name: recordName(zone, record.name),
  ...(record.priority !== null && record.priority !== undefined
    ? { priority: record.priority }
    : {}),
  // TTL must be automatic for proxied records. Cloudflare applies the same rule,
  // but encoding it here avoids an avoidable failed sync.
  proxied: Boolean(record.proxied),
  ttl: record.proxied ? 1 : (record.ttl ?? 1),
  type: record.type,
})

/**
 * Map the provider-neutral desired edge↔origin TLS mode onto ArvanCloud's
 * per-record `upstream_https` field.
 *
 * ArvanCloud exposes **no** zone-level `ssl.mode`: its `/ssl` endpoint carries
 * `https_redirect`, `tls_version` (edge) and HSTS only. The origin side of TLS is
 * realised per DNS record via `upstream_https`. So `ssl.mode` becomes real here —
 * and nowhere else. `strict` certificate *validation* is not a field the
 * documented ArvanCloud API exposes, so it is applied as `upstream_https: "on"`
 * and reported as not fully verifiable rather than silently claimed.
 */
export const arvanUpstreamHttps = (zone: CdnZoneInput): CdnArvanOriginHttps => {
  const explicit = zone.arvan?.originHttps
  if (explicit === 'on' || explicit === 'off' || explicit === 'default') return explicit
  switch (zone.ssl?.mode) {
    case 'flexible':
      // Flexible: edge HTTPS, plain HTTP to origin.
      return 'off'
    case 'full':
    case 'strict':
      // Full/strict: HTTPS to origin. ArvanCloud cannot enforce strict
      // validation, so `strict` is indistinguishable from `full` here.
      return 'on'
    default:
      return 'default'
  }
}

/** `true` when the desired `strict` mode can actually be verified by ArvanCloud.
 * It cannot, so the sync reports this rather than pretending a strict handshake. */
export const arvanStrictVerifiable = (zone: CdnZoneInput): boolean => zone.ssl?.mode !== 'strict'

const arvanRecord = (zone: CdnZoneInput, record: CdnDnsRecord): ObjectValue => {
  const shared = {
    cloud: Boolean(record.proxied),
    ip_filter_mode: { count: 'single', geo_filter: 'none', order: 'none' },
    name: record.name,
    ttl: record.ttl ?? 120,
    type: record.type,
    upstream_https: arvanUpstreamHttps(zone),
  }
  if (record.type === 'A' || record.type === 'AAAA') {
    return {
      ...shared,
      value: [
        {
          country: '',
          ip: record.content,
          // An explicit origin port only travels when the operator set one; a
          // null port means "provider default", not "port 0".
          port: zone.arvan?.originPort ?? null,
          weight: null,
        },
      ],
    }
  }
  if (record.type === 'CNAME')
    return {
      ...shared,
      value: {
        host: record.content,
        host_header: zone.arvan?.originHostHeader ?? 'source',
        port: -1,
      },
    }
  if (record.type === 'MX')
    return { ...shared, value: { host: record.content, priority: String(record.priority ?? 10) } }
  if (record.type === 'TXT') return { ...shared, value: { text: record.content } }
  // CAA's provider format is a structured object and can differ between API
  // revisions. Sending the single RFC value is the documented conservative form.
  return { ...shared, value: { value: record.content } }
}

const nameservers = (value: ObjectValue): string[] => {
  const raw = value.name_servers ?? value.nameservers ?? value.ns ?? value.ns_keys
  return Array.isArray(raw) ? raw.filter((item): item is string => typeof item === 'string') : []
}

interface ResolvedZone {
  id?: string
  nameservers: string[]
  status?: string
}

const cloudflareZone = async (
  http: ProviderHttp,
  zone: CdnZoneInput,
  allowCreate: boolean,
): Promise<ResolvedZone> => {
  if (zone.providerZoneId) {
    const found = await http.request(`/zones/${encodeURIComponent(zone.providerZoneId)}`)
    return {
      id: asString(found.id) ?? zone.providerZoneId,
      nameservers: nameservers(found),
      status: asString(found.status),
    }
  }

  const matches = await http.list(`/zones?name=${encodeURIComponent(zone.zoneName)}&per_page=50`)
  const existing = matches.find(
    (candidate) => asString(candidate.name)?.toLowerCase() === zone.zoneName.toLowerCase(),
  )
  if (existing)
    return {
      id: asString(existing.id),
      nameservers: nameservers(existing),
      status: asString(existing.status),
    }

  if (!allowCreate)
    throw new CdnConfigurationError(
      'zone در Cloudflare یافت نشد. ابتدا آن را بسازید یا «ساخت خودکار» و «اعمال تنظیمات» را فعال کنید.',
    )
  if (!zone.cloudflareAccountId?.trim())
    throw new CdnConfigurationError('برای ساخت zone جدید Cloudflare، Account ID لازم است.')

  const created = await http.request('/zones', {
    body: JSON.stringify({
      account: { id: zone.cloudflareAccountId.trim() },
      jump_start: false,
      name: zone.zoneName,
      type: 'full',
    }),
    method: 'POST',
  })
  return {
    id: asString(created.id),
    nameservers: nameservers(created),
    status: asString(created.status),
  }
}

const arvanZone = async (
  http: ProviderHttp,
  zone: CdnZoneInput,
  allowCreate: boolean,
): Promise<ResolvedZone> => {
  try {
    const found = await http.request(`/domains/${encodeURIComponent(zone.zoneName)}`)
    return { nameservers: nameservers(found), status: asString(found.status) }
  } catch (error) {
    if (!(error instanceof CdnProviderError) || error.status !== 404) throw error
  }
  if (!allowCreate)
    throw new CdnConfigurationError(
      'دامنه در ArvanCloud یافت نشد. ابتدا آن را بسازید یا «ساخت خودکار» و «اعمال تنظیمات» را فعال کنید.',
    )

  const created = await http.request('/domains/dns-service', {
    body: JSON.stringify({
      domain: zone.zoneName,
      domain_type: zone.arvanDomainMode ?? 'full',
      ...(zone.arvanDomainMode === 'partial' && zone.arvanPlanLevel
        ? { plan_level: zone.arvanPlanLevel }
        : {}),
    }),
    method: 'POST',
  })
  return { nameservers: nameservers(created), status: asString(created.status) }
}

const syncCloudflareRecords = async (
  http: ProviderHttp,
  zone: CdnZoneInput,
  zoneId: string,
  externalIds: Record<string, string>,
  actions: CdnAction[],
): Promise<void> => {
  for (const record of zone.dnsRecords ?? []) {
    assertProxyable(record)
    const payload = cloudflareRecord(zone, record)
    const key = recordKey(record)
    const existingId = record.providerRecordId || (key ? externalIds[key] : undefined)
    if (existingId) {
      const updated = await http.request(
        `/zones/${zoneId}/dns_records/${encodeURIComponent(existingId)}`,
        { body: JSON.stringify(payload), method: 'PUT' },
      )
      if (key && asString(updated.id)) externalIds[key] = asString(updated.id)!
      action(actions, `dns:${record.name}`, 'applied', 'updated')
      continue
    }

    const matches = await http.list(
      `/zones/${zoneId}/dns_records?comment=${encodeURIComponent(String(payload.comment))}`,
    )
    const known = matches[0]
    if (known?.id) {
      const updated = await http.request(
        `/zones/${zoneId}/dns_records/${encodeURIComponent(String(known.id))}`,
        { body: JSON.stringify(payload), method: 'PUT' },
      )
      if (key && asString(updated.id)) externalIds[key] = asString(updated.id)!
      action(actions, `dns:${record.name}`, 'applied', 'reconciled')
    } else {
      const created = await http.request(`/zones/${zoneId}/dns_records`, {
        body: JSON.stringify(payload),
        method: 'POST',
      })
      if (key && asString(created.id)) externalIds[key] = asString(created.id)!
      action(actions, `dns:${record.name}`, 'applied', 'created')
    }
  }
}

const syncArvanRecords = async (
  http: ProviderHttp,
  zone: CdnZoneInput,
  externalIds: Record<string, string>,
  actions: CdnAction[],
): Promise<void> => {
  const current = await http.list(`/domains/${encodeURIComponent(zone.zoneName)}/dns-records`)
  for (const record of zone.dnsRecords ?? []) {
    assertProxyable(record)
    const payload = arvanRecord(zone, record)
    const key = recordKey(record)
    let existingId = record.providerRecordId || (key ? externalIds[key] : undefined)
    // An exact existing record is consciously adopted on its first CMS sync; a
    // merely same-name record is not touched, avoiding accidental takeover.
    if (!existingId) {
      const exact = current.find(
        (candidate) =>
          asString(candidate.type)?.toLowerCase() === record.type.toLowerCase() &&
          asString(candidate.name)?.toLowerCase() === record.name.toLowerCase() &&
          JSON.stringify(candidate.value).includes(record.content),
      )
      existingId = asString(exact?.id)
    }

    let saved: ObjectValue
    if (existingId) {
      saved = await http.request(
        `/domains/${encodeURIComponent(zone.zoneName)}/dns-records/${encodeURIComponent(existingId)}`,
        { body: JSON.stringify(payload), method: 'PUT' },
      )
      action(actions, `dns:${record.name}`, 'applied', 'updated')
    } else {
      saved = await http.request(`/domains/${encodeURIComponent(zone.zoneName)}/dns-records`, {
        body: JSON.stringify(payload),
        method: 'POST',
      })
      action(actions, `dns:${record.name}`, 'applied', 'created')
    }
    const id = asString(saved.id) ?? existingId
    if (key && id) externalIds[key] = id
    // Arvan's API has a dedicated cloud state endpoint. Apply both true and false:
    // otherwise changing a managed record from proxied to DNS-only would leave its
    // prior edge state enabled.
    if (id) {
      await http.request(
        `/domains/${encodeURIComponent(zone.zoneName)}/dns-records/${encodeURIComponent(id)}/cloud`,
        { body: JSON.stringify({ cloud: Boolean(record.proxied) }), method: 'PUT' },
      )
    }
  }
}

const cfSetting = async (
  http: ProviderHttp,
  zoneId: string,
  id: string,
  value: unknown,
): Promise<void> => {
  await http.request(`/zones/${zoneId}/settings/${id}`, {
    body: JSON.stringify({ value }),
    method: 'PATCH',
  })
}

const syncCloudflareSettings = async (
  http: ProviderHttp,
  zone: CdnZoneInput,
  zoneId: string,
  actions: CdnAction[],
): Promise<void> => {
  const ssl = zone.ssl ?? {}
  await Promise.all([
    ssl.mode ? cfSetting(http, zoneId, 'ssl', ssl.mode) : Promise.resolve(),
    ssl.minimumTls ? cfSetting(http, zoneId, 'min_tls_version', ssl.minimumTls) : Promise.resolve(),
    ssl.tls13 !== undefined && ssl.tls13 !== null
      ? cfSetting(http, zoneId, 'tls_1_3', ssl.tls13 ? 'on' : 'off')
      : Promise.resolve(),
    ssl.alwaysUseHttps !== undefined && ssl.alwaysUseHttps !== null
      ? cfSetting(http, zoneId, 'always_use_https', ssl.alwaysUseHttps ? 'on' : 'off')
      : Promise.resolve(),
    zone.security?.securityLevel
      ? cfSetting(http, zoneId, 'security_level', zone.security.securityLevel)
      : Promise.resolve(),
    zone.cache?.browserTtl !== undefined && zone.cache?.browserTtl !== null
      ? cfSetting(http, zoneId, 'browser_cache_ttl', zone.cache.browserTtl)
      : Promise.resolve(),
  ])
  action(actions, 'tls-and-zone-settings', 'applied')
  // Include `enabled: false` too, so turning HSTS off in the CMS reconciles a
  // previously CMS-enabled header instead of leaving it stuck on at the edge.
  if (zone.hsts?.enabled !== undefined && zone.hsts?.enabled !== null) {
    await cfSetting(http, zoneId, 'security_header', {
      enabled: Boolean(zone.hsts.enabled),
      include_subdomains: Boolean(zone.hsts.includeSubdomains),
      max_age: zone.hsts.maxAge ?? 15552000,
      preload: Boolean(zone.hsts.preload),
    })
    action(actions, 'hsts', 'applied')
  }
}

/** ArvanCloud's `tls_version` expects `"TLSv1.2"` (or `""` for default); the
 * CMS stores the neutral `"1.2"`. Sending the neutral value would be silently
 * rejected or misread, so normalise it here. */
const arvanTlsVersion = (minimumTls?: string | null): string | undefined =>
  minimumTls ? (minimumTls.startsWith('TLSv') ? minimumTls : `TLSv${minimumTls}`) : undefined

/** ArvanCloud's TTL fields are labels ("default", "2h", "1d"). The CMS stores
 * seconds, so translate rather than sending a number the API ignores. */
const arvanTtl = (seconds: number | null | undefined): string => {
  const value = Number(seconds)
  if (!Number.isFinite(value) || value <= 0) return 'default'
  if (value % 86400 === 0) return `${value / 86400}d`
  if (value % 3600 === 0) return `${value / 3600}h`
  return `${Math.round(value)}s`
}

const arvanHstsAge = (seconds: number | null | undefined): string => {
  const value = Number(seconds ?? 15552000)
  if (!Number.isFinite(value) || value <= 0) return '0'
  if (value >= 31536000) return '1y'
  if (value >= 15552000) return '6mo'
  if (value >= 2592000) return '1mo'
  if (value >= 604800) return '1w'
  return '1d'
}

const syncArvanSettings = async (
  http: ProviderHttp,
  zone: CdnZoneInput,
  actions: CdnAction[],
): Promise<void> => {
  const domain = encodeURIComponent(zone.zoneName)
  const ssl = zone.ssl ?? {}
  await http.request(`/domains/${domain}/ssl`, {
    body: JSON.stringify({
      ...(ssl.alwaysUseHttps !== undefined ? { https_redirect: ssl.alwaysUseHttps } : {}),
      ...(arvanTlsVersion(ssl.minimumTls) ? { tls_version: arvanTlsVersion(ssl.minimumTls) } : {}),
      ...(zone.hsts?.enabled !== undefined
        ? {
            hsts_subdomain: Boolean(zone.hsts.includeSubdomains),
            hsts_max_age: arvanHstsAge(zone.hsts.maxAge),
            hsts_preload: Boolean(zone.hsts.preload),
            hsts_status: zone.hsts.enabled,
          }
        : {}),
    }),
    method: 'PATCH',
  })
  action(actions, 'tls-and-hsts', 'applied')

  // The desired `ssl.mode` is realised per record as `upstream_https` (see
  // `arvanRecord`). Record it explicitly so the admin can see the mapping was
  // applied — and that `strict` cannot be verified by ArvanCloud — instead of
  // the mode disappearing into a zone-level field that does not exist.
  const upstream = arvanUpstreamHttps(zone)
  const strictNote = zone.ssl?.mode === 'strict' && !arvanStrictVerifiable(zone)
    ? ' · صریح بررسی نمی‌شود'
    : ''
  action(actions, 'origin-tls-mode', 'applied', `upstream_https=${upstream}${strictNote}`)

  const cache = zone.cache ?? {}
  await http.request(`/domains/${domain}/caching`, {
    body: JSON.stringify({
      ...(cache.browserTtl !== undefined && cache.browserTtl !== null
        ? { cache_browser: arvanTtl(cache.browserTtl) }
        : {}),
      ...(cache.developmentMode !== undefined
        ? { cache_developer_mode: cache.developmentMode }
        : {}),
      ...(cache.alwaysOnline !== undefined
        ? { cache_consistent_uptime: cache.alwaysOnline }
        : {}),
      ...(cache.edgeTtl !== undefined && cache.edgeTtl !== null
        ? { cache_page_200: arvanTtl(cache.edgeTtl) }
        : {}),
      ...(cache.ignoreSetCookie !== undefined && zone.capabilities?.advancedCache
        ? { cache_ignore_sc: Boolean(cache.ignoreSetCookie) }
        : {}),
    }),
    method: 'PATCH',
  })
  action(actions, 'cache-settings', 'applied')

  // These two endpoints are plan-dependent; a 404 means the feature is not
  // enabled on this account/zone, not that the whole sync failed.
  for (const [path, payload, name] of [
    ['waf', { mode: zone.security?.wafMode }, 'waf-mode'],
    ['ddos', { mode: zone.security?.ddosMode }, 'ddos-mode'],
  ] as const) {
    if (!payload.mode) continue
    try {
      await http.request(`/domains/${domain}/${path}`, {
        body: JSON.stringify(payload),
        method: 'PATCH',
      })
      action(actions, name, 'applied')
    } catch (error) {
      if (error instanceof CdnProviderError && error.status === 404) {
        action(actions, name, 'blocked', 'provider does not expose this endpoint')
        continue
      }
      throw error
    }
  }
}

const rulesetFor = async (
  http: ProviderHttp,
  zoneId: string,
  phase: string,
  name: string,
): Promise<string> => {
  const found = await http.list(`/zones/${zoneId}/rulesets`)
  const existing = found.find(
    (ruleset) => asString(ruleset.phase) === phase && asString(ruleset.kind) === 'zone',
  )
  const existingId = asString(existing?.id)
  if (existingId) return existingId
  const created = await http.request(`/zones/${zoneId}/rulesets`, {
    body: JSON.stringify({ kind: 'zone', name, phase }),
    method: 'POST',
  })
  const id = asString(created.id)
  if (!id) throw new CdnProviderError('Cloudflare did not return a ruleset id')
  return id
}

const cloudflareAction = (input: CdnRuleAction): string => {
  if (input === 'challenge') return 'managed_challenge'
  if (input === 'skip') return 'skip'
  return input
}

const syncCloudflareRules = async (
  http: ProviderHttp,
  zone: CdnZoneInput,
  zoneId: string,
  externalIds: Record<string, string>,
  actions: CdnAction[],
): Promise<void> => {
  if (!(zone.securityRules?.length || zone.cache?.mode)) return
  if (zone.securityRules?.length && !zone.capabilities?.wafCustomRules) {
    action(actions, 'security-rules', 'blocked', 'entitlement wafCustomRules is not confirmed')
  } else if (zone.securityRules?.length) {
    const ruleset = await rulesetFor(
      http,
      zoneId,
      'http_request_firewall_custom',
      `${CMS_MARKER} managed firewall`,
    )
    for (const rule of zone.securityRules) {
      const key = ruleKey(rule)
      const payload = {
        action: cloudflareAction(rule.action),
        description: `${CMS_MARKER}:${zone.id}:${rule.id ?? rule.expression}`.slice(0, 500),
        enabled: rule.enabled !== false,
        expression: rule.expression,
        ...(rule.action === 'skip'
          ? { action_parameters: { phases: ['http_ratelimit', 'http_request_firewall_managed'] } }
          : {}),
      }
      const known = rule.providerRuleId || (key ? externalIds[key] : undefined)
      const saved = known
        ? await http.request(
            `/zones/${zoneId}/rulesets/${ruleset}/rules/${encodeURIComponent(known)}`,
            { body: JSON.stringify(payload), method: 'PATCH' },
          )
        : await http.request(`/zones/${zoneId}/rulesets/${ruleset}/rules`, {
            body: JSON.stringify(payload),
            method: 'POST',
          })
      if (key && asString(saved.id)) externalIds[key] = asString(saved.id)!
      action(actions, `security:${rule.description ?? rule.id ?? 'rule'}`, 'applied')
    }
  }

  if (zone.cache?.mode === 'static-assets') {
    const ruleset = await rulesetFor(
      http,
      zoneId,
      'http_request_cache_settings',
      `${CMS_MARKER} managed cache`,
    )
    const expression = '(http.request.uri.path matches "^/(?:_next/static|media)/")'
    const marker = `${CMS_MARKER}:${zone.id}:static-assets`
    const rules = await http.list(`/zones/${zoneId}/rulesets/${ruleset}/rules`)
    const existing = rules.find((rule) => asString(rule.description) === marker)
    const payload = {
      action: 'set_cache_settings',
      action_parameters: {
        cache: true,
        edge_ttl: { default: zone.cache.edgeTtl ?? 86400, mode: 'override_origin' },
      },
      description: marker,
      enabled: true,
      expression,
    }
    const existingId = asString(existing?.id)
    if (existingId)
      await http.request(
        `/zones/${zoneId}/rulesets/${ruleset}/rules/${encodeURIComponent(existingId)}`,
        { body: JSON.stringify(payload), method: 'PATCH' },
      )
    else
      await http.request(`/zones/${zoneId}/rulesets/${ruleset}/rules`, {
        body: JSON.stringify(payload),
        method: 'POST',
      })
    action(actions, 'static-asset-cache-rule', 'applied')
  } else {
    // Do not leave an old cache override alive after the administrator returns
    // to origin-controlled caching. Discover an existing CMS rule only; never
    // create a cache ruleset merely to disable it.
    const rulesets = await http.list(`/zones/${zoneId}/rulesets`)
    const cacheRuleset = rulesets.find(
      (ruleset) =>
        asString(ruleset.phase) === 'http_request_cache_settings' &&
        asString(ruleset.kind) === 'zone',
    )
    const cacheRulesetId = asString(cacheRuleset?.id)
    if (cacheRulesetId) {
      const marker = `${CMS_MARKER}:${zone.id}:static-assets`
      const rules = await http.list(`/zones/${zoneId}/rulesets/${cacheRulesetId}/rules`)
      const existing = rules.find((rule) => asString(rule.description) === marker)
      const existingId = asString(existing?.id)
      if (existingId) {
        await http.request(
          `/zones/${zoneId}/rulesets/${cacheRulesetId}/rules/${encodeURIComponent(existingId)}`,
          { body: JSON.stringify({ enabled: false }), method: 'PATCH' },
        )
        action(actions, 'static-asset-cache-rule', 'applied', 'disabled')
      }
    }
  }
}

const arvanAction = (actionName: CdnRuleAction): string =>
  ({ block: 'deny', challenge: 'challenge', log: 'allow', skip: 'bypass' })[actionName]

const syncArvanRules = async (
  http: ProviderHttp,
  zone: CdnZoneInput,
  externalIds: Record<string, string>,
  actions: CdnAction[],
): Promise<void> => {
  if (!zone.securityRules?.length) return
  if (!zone.capabilities?.wafCustomRules) {
    action(actions, 'security-rules', 'blocked', 'entitlement wafCustomRules is not confirmed')
    return
  }
  const domain = encodeURIComponent(zone.zoneName)
  for (const rule of zone.securityRules) {
    const key = ruleKey(rule)
    const known = rule.providerRuleId || (key ? externalIds[key] : undefined)
    const path =
      rule.kind === 'waf' ? `/domains/${domain}/waf/rules` : `/domains/${domain}/firewall/rules`
    const payload =
      rule.kind === 'waf'
        ? {
            action: rule.action === 'skip' ? 'bypass' : 'protect',
            description: rule.description ?? `${CMS_MARKER} managed WAF`,
            id: known ?? null,
            sources: [],
            url_pattern: rule.expression,
          }
        : {
            action: arvanAction(rule.action),
            filter_expr: rule.expression,
            is_enabled: rule.enabled !== false,
            name: rule.description ?? `${CMS_MARKER} managed firewall`,
            note: `${CMS_MARKER}:${zone.id}`,
          }
    const saved = known
      ? await http.request(`${path}/${encodeURIComponent(known)}`, {
          body: JSON.stringify(payload),
          method: 'PATCH',
        })
      : await http.request(path, { body: JSON.stringify(payload), method: 'POST' })
    if (key && asString(saved.id)) externalIds[key] = asString(saved.id)!
    action(actions, `security:${rule.description ?? rule.id ?? 'rule'}`, 'applied')
  }
}

/** Reconcile the desired state owned by CMS. It never deletes existing remote
 * records or rules: remote state outside CMS ownership may be customer-managed. */
export const syncCdnZone = async (zone: CdnZoneInput): Promise<CdnSyncResult> => {
  const token = decryptCdnSecret(zone.credentials?.apiToken)
  if (!token)
    throw new CdnConfigurationError(
      'API token قابل استفاده نیست. آن را دوباره وارد کنید و کلید رمزنگاری CDN را بررسی کنید.',
    )

  const http = new ProviderHttp(zone.provider, token)
  const actions: CdnAction[] = []
  const externalIds: Record<string, string> = {}
  const allowCreate = Boolean(zone.active && zone.provisionIfMissing)
  const resolved =
    zone.provider === 'cloudflare'
      ? await cloudflareZone(http, zone, allowCreate)
      : await arvanZone(http, zone, allowCreate)

  action(actions, 'provider-zone', 'applied', resolved.status ?? 'found')
  if (!zone.active) {
    action(actions, 'desired-state', 'skipped', 'zone is not active')
    return {
      actions,
      externalIds,
      nameservers: resolved.nameservers,
      providerZoneId: resolved.id,
      status: resolved.status,
    }
  }

  if (zone.provider === 'cloudflare') {
    if (!resolved.id) throw new CdnProviderError('Cloudflare zone has no id')
    await syncCloudflareRecords(http, zone, resolved.id, externalIds, actions)
    await syncCloudflareSettings(http, zone, resolved.id, actions)
    await syncCloudflareRules(http, zone, resolved.id, externalIds, actions)
  } else {
    await syncArvanRecords(http, zone, externalIds, actions)
    await syncArvanSettings(http, zone, actions)
    await syncArvanRules(http, zone, externalIds, actions)
    if (zone.cache?.ignoreSetCookie && !zone.capabilities?.advancedCache)
      action(
        actions,
        'cache-ignore-set-cookie',
        'blocked',
        'entitlement advancedCache is not confirmed',
      )
  }
  return {
    actions,
    externalIds,
    nameservers: resolved.nameservers,
    providerZoneId: resolved.id,
    status: resolved.status,
  }
}

export const purgeCdnZone = async (
  zone: CdnZoneInput,
  urls: string[] | null,
): Promise<CdnPurgeResult> => {
  const token = decryptCdnSecret(zone.credentials?.apiToken)
  if (!token) throw new CdnConfigurationError('API token قابل استفاده نیست.')
  const http = new ProviderHttp(zone.provider, token)
  const actions: CdnAction[] = []
  if (urls?.length) {
    for (const url of urls) {
      try {
        new URL(url)
      } catch {
        throw new CdnConfigurationError(`نشانی purge نامعتبر است: ${url}`)
      }
    }
  }

  if (zone.provider === 'cloudflare') {
    const resolved = await cloudflareZone(http, zone, false)
    if (!resolved.id) throw new CdnProviderError('Cloudflare zone has no id')
    await http.request(`/zones/${resolved.id}/purge_cache`, {
      body: JSON.stringify(urls?.length ? { files: urls } : { purge_everything: true }),
      method: 'POST',
    })
  } else {
    await http.request(`/domains/${encodeURIComponent(zone.zoneName)}/caching/purge`, {
      body: JSON.stringify(
        urls?.length ? { purge: 'individual', purge_urls: urls } : { purge: 'all' },
      ),
      method: 'POST',
    })
  }
  action(actions, urls?.length ? 'purge-urls' : 'purge-all', 'applied')
  return { actions }
}

/**
 * Delete exactly the remote records named by id. Sync never deletes on its own;
 * this is called only for records a tenant removed from its own zone, whose ids
 * the CMS itself recorded when it created them. A record already gone (404) is
 * the outcome being asked for, not a failure.
 */
export const deleteCdnRecords = async (
  zone: CdnZoneInput,
  providerRecordIds: string[],
): Promise<CdnAction[]> => {
  const actions: CdnAction[] = []
  if (!providerRecordIds.length) return actions
  const token = decryptCdnSecret(zone.credentials?.apiToken)
  if (!token) throw new CdnConfigurationError('API token قابل استفاده نیست.')
  const http = new ProviderHttp(zone.provider, token)

  const base =
    zone.provider === 'cloudflare'
      ? await (async () => {
          const resolved = await cloudflareZone(http, zone, false)
          if (!resolved.id) throw new CdnProviderError('Cloudflare zone has no id')
          return `/zones/${resolved.id}/dns_records`
        })()
      : `/domains/${encodeURIComponent(zone.zoneName)}/dns-records`

  for (const id of providerRecordIds) {
    try {
      await http.request(`${base}/${encodeURIComponent(id)}`, { method: 'DELETE' })
      action(actions, `dns-delete:${id}`, 'applied')
    } catch (error) {
      if (!(error instanceof CdnProviderError) || error.status !== 404) throw error
      action(actions, `dns-delete:${id}`, 'skipped', 'already absent')
    }
  }
  return actions
}

/**
 * Read-only discovery of the authoritative remote state for one zone.
 *
 * This is the "import existing state" step: it never creates, updates or deletes
 * anything at the provider. It reads the zone, its DNS records and its settings,
 * and normalises them so the admin can see what is already there — including
 * which records carry the `eshobe-cms` marker (CMS-owned) versus foreign ones —
 * before adopting or reconciling anything. A zone that does not exist at the
 * provider throws `CdnConfigurationError`, which the endpoint surfaces as a
 * clear "zone not found" rather than silently returning an empty state.
 */
export const discoverCdnZone = async (zone: CdnZoneInput): Promise<CdnDiscoveryResult> => {
  const token = decryptCdnSecret(zone.credentials?.apiToken)
  if (!token)
    throw new CdnConfigurationError('API token قابل استفاده نیست. آن را دوباره وارد کنید.')
  const http = new ProviderHttp(zone.provider, token)
  const actions: CdnAction[] = []
  const readAt = new Date().toISOString()
  const allowedTypes: CdnRecordType[] = ['A', 'AAAA', 'CNAME', 'TXT', 'MX', 'CAA']

  if (zone.provider === 'cloudflare') {
    const resolved = await cloudflareZone(http, zone, false)
    if (!resolved.id) throw new CdnProviderError('Cloudflare zone has no id')
    const records = await http.list(`/zones/${resolved.id}/dns_records?per_page=200`)
    const dnsRecords: CdnRemoteDnsRecord[] = records.map((row) => {
      const type = asString(row.type)
      return {
        content: String(row.content ?? ''),
        name: String(row.name ?? ''),
        proxied: row.proxied === true,
        providerRecordId: asString(row.id) ?? null,
        ttl: row.ttl === 1 ? null : (typeof row.ttl === 'number' ? row.ttl : null),
        type: (allowedTypes.includes(type as CdnRecordType) ? type : 'TXT') as CdnRecordType,
      }
    })
    action(actions, 'discover:zone', 'applied')
    action(actions, 'discover:dns-records', 'applied', String(dnsRecords.length))
    return {
      actions,
      remote: {
        dnsRecords,
        nameservers: resolved.nameservers,
        providerZoneId: resolved.id,
        readAt,
        settings: {},
        status: resolved.status ?? null,
        zoneName: zone.zoneName,
      },
    }
  }

  const resolved = await arvanZone(http, zone, false)
  const records = await http.list(`/domains/${encodeURIComponent(zone.zoneName)}/dns-records`)
  const dnsRecords: CdnRemoteDnsRecord[] = records.map((row) => {
    const type = asString(row.type)
    let content = ''
    if (type === 'A' || type === 'AAAA') content = asString(array(row.value)[0]?.ip) ?? ''
    else if (type === 'CNAME' || type === 'MX') content = asString(object(row.value).host) ?? ''
    else if (type === 'TXT') content = asString(object(row.value).text) ?? ''
    else if (type === 'CAA') content = asString(object(row.value).value) ?? ''
    return {
      content,
      name: asString(row.name) ?? '',
      proxied: row.cloud === true,
      providerRecordId: asString(row.id) ?? null,
      ttl: typeof row.ttl === 'number' ? row.ttl : null,
      type: (allowedTypes.includes(type as CdnRecordType) ? type : 'TXT') as CdnRecordType,
    }
  })
  // Read back the SSL and caching settings ArvanCloud exposes, so the admin sees
  // the effective remote state rather than only desired state.
  const ssl = await http.request(`/domains/${encodeURIComponent(zone.zoneName)}/ssl`)
  const caching = await http.request(`/domains/${encodeURIComponent(zone.zoneName)}/caching`)
  action(actions, 'discover:zone', 'applied')
  action(actions, 'discover:dns-records', 'applied', String(dnsRecords.length))
  return {
    actions,
    remote: {
      dnsRecords,
      nameservers: resolved.nameservers,
      providerZoneId: resolved.id ?? null,
      readAt,
      settings: {
        hsts: { enabled: ssl.hsts_status === true },
        // ArvanCloud exposes no zone-level `ssl.mode`; `null` means "not exposed".
        mode: null,
        minimumTls: asString(ssl.tls_version)?.replace(/^TLSv/i, '') ?? null,
        securityLevel: null,
        wafMode: asString(ssl.waf_mode) ?? asString(caching.waf_mode) ?? null,
      },
      status: resolved.status ?? null,
      zoneName: zone.zoneName,
    },
  }
}

/**
 * List the zones the provider account already holds, for the "find existing
 * zone" step of the connection workflow. Read-only: no zone is created or
 * mutated. Only id/name/status are returned — never credentials or records.
 */
export const listRemoteZones = async (zone: CdnZoneInput): Promise<CdnRemoteZone[]> => {
  const token = decryptCdnSecret(zone.credentials?.apiToken)
  if (!token) throw new CdnConfigurationError('API token قابل استفاده نیست.')
  const http = new ProviderHttp(zone.provider, token)

  if (zone.provider === 'cloudflare') {
    const found = await http.request('/zones')
    return array(found)
      .filter((row) => asString(row.name))
      .map((row) => ({
        id: asString(row.id) ?? '',
        status: asString(row.status) ?? null,
        zoneName: String(asString(row.name)),
      }))
      .sort((a, b) => a.zoneName.localeCompare(b.zoneName))
  }

  // ArvanCloud: GET /domains returns every domain on the account.
  const domains = await http.list('/domains')
  return domains
    .filter((row) => asString(row.name))
    .map((row) => ({
      id: asString(row.id) ?? '',
      status: asString(row.status) ?? null,
      zoneName: String(asString(row.name)),
    }))
    .sort((a, b) => a.zoneName.localeCompare(b.zoneName))
}

/**
 * Validate a zone's provider credentials with a single read, without mutating
 * anything. Distinguishes the three outcomes an operator actually needs to act
 * on: a bad/expired token, a token that authenticates but cannot see the zone,
 * and a zone that simply is not there yet. Throws only for an unusable local
 * token or an unexpected provider failure.
 */
export const testCdnConnection = async (
  zone: CdnZoneInput,
): Promise<CdnConnectionTestResult> => {
  const token = decryptCdnSecret(zone.credentials?.apiToken)
  if (!token) throw new CdnConfigurationError('API token قابل استفاده نیست.')
  const http = new ProviderHttp(zone.provider, token)
  const checkedAt = new Date().toISOString()
  try {
    const resolved =
      zone.provider === 'cloudflare'
        ? await cloudflareZone(http, zone, false)
        : await arvanZone(http, zone, false)
    return {
      checkedAt,
      ok: true,
      message: `اتصال برقرار است؛ zone «${zone.zoneName}» یافت شد.`,
      providerZoneId: resolved.id ?? null,
      zoneName: zone.zoneName,
    }
  } catch (error) {
    if (error instanceof CdnProviderError) {
      const refused = error.status === 401 || error.status === 403
      return {
        checkedAt,
        ok: false,
        message: refused
          ? `توکن توسط ارائه‌دهنده رد شد (status ${error.status}).`
          : error.message,
        zoneName: zone.zoneName,
      }
    }
    if (error instanceof CdnConfigurationError) {
      // The token authenticated (no provider error) but the zone is not there.
      return { checkedAt, ok: false, message: error.message, zoneName: zone.zoneName }
    }
    throw error
  }
}

/** Used only by staff-only endpoint code, immediately before a provider call. */
export const cdnZoneInput = (value: unknown): CdnZoneInput => value as CdnZoneInput

export const updateManagedExternalIds = (
  zone: CdnZoneInput,
  externalIds: Record<string, string>,
): ObjectValue => ({
  dnsRecords: (zone.dnsRecords ?? []).map((record) => ({
    ...record,
    ...(recordKey(record) && externalIds[recordKey(record)!]
      ? { providerRecordId: externalIds[recordKey(record)!] }
      : {}),
  })),
  securityRules: (zone.securityRules ?? []).map((rule) => ({
    ...rule,
    ...(ruleKey(rule) && externalIds[ruleKey(rule)!]
      ? { providerRuleId: externalIds[ruleKey(rule)!] }
      : {}),
  })),
})

export const formatCdnActions = (actions: CdnAction[]): string =>
  actions
    .map((entry) => `[${entry.state}] ${entry.name}${entry.detail ? ` — ${entry.detail}` : ''}`)
    .join('\n')

export const writeCdnOperationalState = async (
  payload: Payload,
  req: PayloadRequest,
  zone: CdnZoneInput,
  result: CdnSyncResult,
  ok: boolean,
  detail: string,
): Promise<void> => {
  await payload.update({
    id: zone.id,
    collection: 'cdn-zones',
    data: {
      ...updateManagedExternalIds(zone, result.externalIds),
      lastSyncAt: new Date().toISOString(),
      lastSyncDetail: detail,
      lastSyncOk: ok,
      ...(result.providerZoneId ? { providerZoneId: result.providerZoneId } : {}),
      ...(result.status ? { providerStatus: result.status } : {}),
      ...(result.nameservers
        ? { providerNameservers: result.nameservers.map((hostname) => ({ hostname })) }
        : {}),
    },
    depth: 0,
    overrideAccess: true,
    req,
  })
}
