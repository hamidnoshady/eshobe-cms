import { getPayload } from 'payload'

import config from '@payload-config'
import {
  loadShowcaseForToken,
  showcaseEtag,
  showcaseMediaFile,
  showcaseRuntime,
} from '@/showcase/runtime'
import { bearerToken, parseShowcaseToken } from '@/showcase/token'

/**
 * The read-only showcase runtime.
 *
 * A deployed demo talks to this path with its `eshobe_showcase_…` bearer token. The
 * CMS proxy rewrites `/api/*` here when that token is present, so the theme keeps
 * using the normal Theme API paths (`/api/site`, `/api/products`, `/api/media/file/*`)
 * without knowing it is on a showcase. Nothing in this route reads a tenant
 * collection: content comes from the versioned dataset row, which is why a demo can
 * exist with zero `sites` records.
 */
export const dynamic = 'force-dynamic'

const headersFor = (dataset: { key: string; version: number }, etag: string): Record<string, string> => ({
  etag,
  'x-content-type-options': 'nosniff',
  'x-eshobe-dataset': dataset.key,
  'x-eshobe-dataset-revision': String(dataset.version),
  'x-eshobe-showcase': '1',
  'x-robots-tag': 'noindex',
})

const notFound = (): Response =>
  Response.json(
    { error: 'showcase-not-found' },
    { headers: { 'cache-control': 'no-store', 'x-robots-tag': 'noindex' }, status: 404 },
  )

const unauthorized = (): Response =>
  Response.json(
    { error: 'showcase-token-required' },
    { headers: { 'cache-control': 'no-store', 'x-robots-tag': 'noindex' }, status: 401 },
  )

export async function GET(
  request: Request,
  context: { params: Promise<{ dataset: string; path?: string[]; showcase: string }> },
): Promise<Response> {
  const { dataset: datasetKey, path: segments = [], showcase: showcaseId } = await context.params
  const token = parseShowcaseToken(bearerToken(request.headers))
  if (!token || token.showcaseId !== showcaseId.toLowerCase() || token.datasetKey !== datasetKey) {
    return unauthorized()
  }

  const payload = await getPayload({ config })
  const loaded = await loadShowcaseForToken(payload, token)
  if (!loaded) return notFound()

  const { dataset, showcase } = loaded
  const path = segments.join('/')
  const url = new URL(request.url)
  const origin = (process.env.DEPLOY_CMS_URL || process.env.NEXT_PUBLIC_SERVER_URL || url.origin).replace(/\/+$/, '')
  const etag = showcaseEtag(dataset, path, url.searchParams)

  if (request.headers.get('if-none-match') === etag) {
    return new Response(null, { headers: { ...headersFor(dataset, etag), 'cache-control': 'public, max-age=30' }, status: 304 })
  }

  if (path.startsWith('api/media/file/')) {
    const filename = decodeURIComponent(path.slice('api/media/file/'.length).split('/').pop() ?? '')
    const file = await showcaseMediaFile(dataset, filename)
    if (!file) return notFound()
    const headers: Record<string, string> = {
      ...headersFor(dataset, etag),
      'cache-control': 'public, max-age=300, stale-while-revalidate=86400',
      'content-length': String(file.body.length),
      'content-type': file.meta.mimeType,
    }
    if (file.meta.mimeType === 'image/svg+xml') {
      headers['content-security-policy'] = "default-src 'none'; style-src 'unsafe-inline'; sandbox"
    }
    return new Response(new Uint8Array(file.body), { headers, status: 200 })
  }

  const response = await showcaseRuntime({
    dataset,
    locale: url.searchParams.get('locale'),
    origin,
    params: url.searchParams,
    path,
    payload,
    showcase,
  })
  for (const [key, value] of Object.entries(headersFor(dataset, etag))) {
    if (!response.headers.has(key)) response.headers.set(key, value)
  }
  return response
}

export async function HEAD(
  request: Request,
  context: { params: Promise<{ dataset: string; path?: string[]; showcase: string }> },
): Promise<Response> {
  const response = await GET(request, context)
  return new Response(null, { headers: response.headers, status: response.status })
}

const readOnly = (): Response =>
  Response.json(
    {
      error: 'showcase-read-only',
      message: 'این نسخه نمایشی است؛ نوشتن، پرداخت، رزرو و ارسال فرم در آن غیرفعال است.',
    },
    { headers: { 'cache-control': 'no-store', 'x-robots-tag': 'noindex' }, status: 403 },
  )

export const POST = readOnly
export const PUT = readOnly
export const PATCH = readOnly
export const DELETE = readOnly
