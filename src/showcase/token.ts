import { createHmac, timingSafeEqual } from 'node:crypto'

/**
 * The bearer token a showcase theme presents to the CMS.
 *
 * It is **not** a tenant key: it has no `api-keys` row, no site, no write access and
 * no billing. The proxy verifies it with a signature over `(showcaseId, datasetKey)`
 * and rewrites `/api/*` to the read-only showcase runtime. The runtime then checks
 * that the showcase still exists, is not archived and still points at that dataset —
 * so deleting a showcase invalidates the token without a key-revocation table.
 */
export const SHOWCASE_TOKEN_PREFIX = 'eshobe_showcase_'

const TOKEN_RE = /^eshobe_showcase_([0-9a-f-]{36})_([a-z][a-z0-9-]{0,60})_([A-Za-z0-9_-]{8,64})$/i

const secret = (): string => process.env.PAYLOAD_SECRET ?? ''

const signature = (showcaseId: string, datasetKey: string): string =>
  createHmac('sha256', secret())
    .update(`bizamiz-showcase:v1:${showcaseId}:${datasetKey}`)
    .digest('base64url')
    .slice(0, 32)

export const showcaseToken = (showcaseId: string, datasetKey: string): string =>
  `${SHOWCASE_TOKEN_PREFIX}${showcaseId}_${datasetKey}_${signature(showcaseId, datasetKey)}`

export type ParsedShowcaseToken = { datasetKey: string; showcaseId: string }

export const parseShowcaseToken = (value: null | string | undefined): null | ParsedShowcaseToken => {
  if (!value?.startsWith(SHOWCASE_TOKEN_PREFIX) || !secret()) return null
  const match = TOKEN_RE.exec(value)
  if (!match) return null
  const showcaseId = match[1]!.toLowerCase()
  const datasetKey = match[2]!
  const supplied = match[3]!
  const expected = signature(showcaseId, datasetKey)
  const a = Buffer.from(expected)
  const b = Buffer.from(supplied)
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null
  return { datasetKey, showcaseId }
}

export const bearerToken = (headers: Headers): null | string => {
  const raw = headers.get('authorization') ?? ''
  const match = /^Bearer\s+(.+)$/i.exec(raw.trim())
  return match?.[1]?.trim() ?? null
}
