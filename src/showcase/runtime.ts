import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import path from 'node:path'

import type { Payload } from 'payload'

import { blockSlugsForSiteType } from '@/blocks'
import { parseThemeManifest, resolveRuntimeSettings } from '@/lib/deploy/manifest'
import { contractVersion } from '@eshobe/site-runtime'

import {
  activeDatasetFor,
  showcaseDatasetsDir,
  type ShowcaseDatasetData,
  type ShowcaseLocaleValues,
} from './datasets'

type Doc = Record<string, unknown>
type Dataset = ShowcaseDatasetData
type Locale = string

const jsonHeaders = {
  'cache-control': 'public, max-age=30, s-maxage=60, stale-while-revalidate=300',
  'content-type': 'application/json; charset=utf-8',
  'x-robots-tag': 'noindex',
}

const noStore = {
  'cache-control': 'no-store',
  'content-type': 'application/json; charset=utf-8',
  'x-robots-tag': 'noindex',
}

const respond = (body: unknown, status = 200, headers: Record<string, string> = {}): Response =>
  new Response(JSON.stringify(body), { headers: { ...jsonHeaders, ...headers }, status })

const getLocale = (dataset: Dataset, locale: null | string): Locale | null => {
  if (!locale) return dataset.defaultLocale
  return dataset.locales.includes(locale) ? locale : null
}

const mediaDoc = (dataset: Dataset, file: string, locale: Locale): Doc | null => {
  const meta = dataset.media[file]
  if (!meta) return null
  return {
    id: `media-${file}`,
    alt: meta.alt[locale] ?? meta.alt[dataset.defaultLocale] ?? file,
    filename: file,
    height: meta.height ?? null,
    mimeType: meta.mimeType,
    sizes: {},
    updatedAt: null,
    url: `/api/media/file/${file}`,
    width: meta.width ?? null,
  }
}

const docsOf = (dataset: Dataset, collection: string, locale: Locale): Doc[] => {
  const byLocale = dataset.collections[collection]
  if (!byLocale) return []
  return (byLocale[locale] ?? byLocale[dataset.defaultLocale] ?? []) as Doc[]
}

const findDoc = (dataset: Dataset, collection: string, id: string, locale: Locale): Doc | null =>
  docsOf(dataset, collection, locale).find((doc) => String(doc.id ?? '') === id) ?? null

const slugOf = (doc: Doc | null): null | string =>
  doc && typeof doc.slug === 'string' ? doc.slug : null

const titleOf = (doc: Doc | null): null | string =>
  doc && typeof doc.title === 'string'
    ? doc.title
    : doc && typeof doc.name === 'string'
      ? doc.name
      : null

const bindingDoc = (dataset: Dataset, binding: { id: string; type: string }, locale: Locale): Doc | null => {
  if (binding.type === 'media') return mediaDoc(dataset, binding.id, locale)
  const collection =
    binding.type === 'page'
      ? 'pages'
      : binding.type === 'post'
        ? 'posts'
        : binding.type === 'category'
          ? 'categories'
          : binding.type === 'form'
            ? 'forms'
            : null
  if (!collection) return null
  return findDoc(dataset, collection, binding.id, locale)
}

const bindingSummary = (dataset: Dataset, key: string, binding: { id: string; type: string }, locale: Locale) => {
  if (binding.type === 'media') {
    const media = mediaDoc(dataset, binding.id, locale)
    return media
      ? {
          filename: media.filename,
          id: binding.id,
          type: 'media',
          updatedAt: null,
        }
      : null
  }
  const doc = bindingDoc(dataset, binding, locale)
  if (!doc) return null
  return {
    filename: typeof doc.filename === 'string' ? doc.filename : null,
    id: binding.id,
    slug: slugOf(doc),
    title: titleOf(doc),
    type: binding.type,
    updatedAt: typeof doc.updatedAt === 'string' ? doc.updatedAt : null,
  }
}

const descriptor = (
  showcase: Doc,
  dataset: Dataset,
  pkg: null | Doc,
  locale: Locale,
  origin: string,
): Doc => {
  const name = dataset.name[locale] ?? dataset.name[dataset.defaultLocale] ?? dataset.key
  const branding = dataset.branding
  const logo = branding.logo ? mediaDoc(dataset, branding.logo, locale) : null
  const designFromPackage =
    pkg?.designDefaults && typeof pkg.designDefaults === 'object'
      ? (pkg.designDefaults as Record<string, unknown>)
      : {}
  const design = { ...dataset.design, ...designFromPackage }
  const parsed = pkg?.manifest ? parseThemeManifest(pkg.manifest, contractVersion) : null
  const manifest = parsed?.ok ? parsed.manifest : null
  const settings = manifest ? resolveRuntimeSettings(manifest, {}) : {}
  const bindings = Object.fromEntries(
    Object.entries(dataset.bindings).map(([key, binding]) => [
      key,
      bindingSummary(dataset, key, binding, locale),
    ]),
  )
  const menus = docsOf(dataset, 'menus', locale).map((menu) => ({
    id: String(menu.id ?? ''),
    location: typeof menu.location === 'string' ? menu.location : null,
    locations: Array.isArray(menu.locations) ? menu.locations : [],
    name: typeof menu.name === 'string' ? menu.name : null,
    slug: typeof menu.slug === 'string' ? menu.slug : null,
    updatedAt: typeof menu.updatedAt === 'string' ? menu.updatedAt : null,
  }))
  const mediaOrigin = origin.replace(/\/+$/, '')
  const displayName = branding.displayName[locale] ?? name

  return {
    availableLocales: dataset.locales,
    // A showcase is a public demo, but `id` is needed by themes that verify
    // ESHOBE_SITE_ID (Coffee Poster refuses a descriptor whose id differs).
    id: `showcase:${String(showcase.id)}`,
    blocks: blockSlugsForSiteType(dataset.siteType),
    branding: {
      displayName,
      displayNameFa: branding.displayName.fa ?? displayName,
      shortName: branding.shortName?.[locale] ?? null,
      tagline: branding.tagline?.[locale] ?? null,
      primaryLogo: logo,
      compactLogo: logo,
      homeLogo: logo,
      lightLogo: logo,
      darkLogo: logo,
      favicon: logo,
      socialImage: logo,
      logo,
      logoCompact: logo,
      defaultOgImage: logo,
    },
    contractVersion,
    defaultLocale: dataset.defaultLocale,
    domain: String(showcase.hostname ?? ''),
    media: { basePath: '/api/media/file', origin: mediaOrigin },
    menus: {
      items: menus,
      locations: [...new Set(menus.flatMap((menu) => menu.locations))],
    },
    name,
    payments: { currency: dataset.currency, methods: [] },
    showcase: true,
    slug: dataset.slug,
    status: 'active',
    store: { currency: dataset.currency, paymentProvider: 'manual' },
    theme: {
      accent: design.accent ?? null,
      background: design.background ?? null,
      foreground: design.foreground ?? null,
      lineHeight: design.lineHeight ?? null,
      primary: design.primary ?? null,
      radius: design.radius ?? null,
    },
    themeRuntime: manifest
      ? {
          bindings,
          package: { key: pkg?.key ?? null },
          settings,
          settingsVersion: 1,
          theme: { key: pkg?.key ?? null },
        }
      : null,
    type: dataset.siteType,
  }
}

// --- read-only query engine -------------------------------------------------

type Where = Record<string, unknown>

const parseBrackets = (key: string): string[] =>
  (key.match(/[^[\]]+/g) ?? []).filter(Boolean)

const assign = (target: Record<string, unknown>, parts: string[], value: unknown): void => {
  const setPath = (container: Record<string, unknown>, path: string[]): void => {
    const [head, ...rest] = path
    if (!head) return
    if (!rest.length) {
      container[head] = value
      return
    }
    const nextIsIndex = /^\d+$/.test(rest[0]!)
    if (nextIsIndex) {
      if (!Array.isArray(container[head])) container[head] = []
    } else if (!container[head] || typeof container[head] !== 'object') {
      container[head] = {}
    }
    setPath(container[head] as Record<string, unknown>, rest)
  }
  setPath(target, parts)
}

const parseWhere = (params: URLSearchParams): Where => {
  const where: Where = {}
  for (const [key, value] of params.entries()) {
    if (!key.startsWith('where[')) continue
    assign(where, parseBrackets(key).slice(1), value)
  }
  return where
}

const valueOf = (doc: Doc, field: string): unknown => {
  if (field === 'id') return doc.id
  const parts = field.split('.')
  let cursor: unknown = doc
  for (const part of parts) {
    if (!cursor || typeof cursor !== 'object') return undefined
    cursor = (cursor as Record<string, unknown>)[part]
  }
  return cursor
}

const asText = (value: unknown): string =>
  value === null || value === undefined
    ? ''
    : typeof value === 'object'
      ? JSON.stringify(value)
      : String(value)

const whereClauses = (value: unknown): Where[] => {
  if (Array.isArray(value)) {
    return value.filter((row): row is Where => Boolean(row) && typeof row === 'object' && !Array.isArray(row))
  }
  if (value && typeof value === 'object') {
    return Object.values(value as Record<string, unknown>).filter(
      (row): row is Where => Boolean(row) && typeof row === 'object' && !Array.isArray(row),
    )
  }
  return []
}

const matchesWhere = (doc: Doc, where: Where): boolean => {
  for (const [field, raw] of Object.entries(where)) {
    if (raw === undefined || raw === null) continue
    if (field === 'and') {
      const rows = whereClauses(raw)
      if (rows.length && !rows.every((row) => matchesWhere(doc, row))) return false
      continue
    }
    if (field === 'or') {
      const rows = whereClauses(raw)
      if (rows.length && !rows.some((row) => matchesWhere(doc, row))) return false
      continue
    }
    if (field === 'site' || field === 'siteId' || field === 'tenant') continue
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue
    const condition = raw as Record<string, unknown>
    const actual = valueOf(doc, field)
    for (const [op, expected] of Object.entries(condition)) {
      if (op === 'equals' && asText(actual) !== asText(expected)) return false
      if (op === 'not_equals' && asText(actual) === asText(expected)) return false
      if (op === 'in') {
        const values = String(expected ?? '').split(',').map((value) => value.trim()).filter(Boolean)
        if (!values.includes(asText(actual))) return false
      }
      if (op === 'not_in') {
        const values = String(expected ?? '').split(',').map((value) => value.trim()).filter(Boolean)
        if (values.includes(asText(actual))) return false
      }
      if (op === 'like' && !asText(actual).toLowerCase().includes(asText(expected).toLowerCase())) return false
      if (op === 'contains' && !asText(actual).includes(asText(expected))) return false
      if (op === 'exists') {
        const wanted = expected === true || expected === 'true'
        if (wanted !== (actual !== undefined && actual !== null && actual !== '')) return false
      }
    }
  }
  return true
}

const sortDocs = (docs: Doc[], sort: null | string): Doc[] => {
  if (!sort) return docs
  const rows = sort.split(',').map((entry) => entry.trim()).filter(Boolean)
  return [...docs].sort((left, right) => {
    for (const row of rows) {
      const descending = row.startsWith('-')
      const field = descending ? row.slice(1) : row
      const a = asText(valueOf(left, field))
      const b = asText(valueOf(right, field))
      const result = a.localeCompare(b, 'en', { numeric: true })
      if (result) return descending ? -result : result
    }
    return 0
  })
}

const findResult = (docs: Doc[], params: URLSearchParams): Doc => {
  const pagination = params.get('pagination') !== 'false'
  const requestedLimit = Number(params.get('limit') ?? 10)
  const limit = pagination
    ? Math.max(1, Math.min(200, Number.isFinite(requestedLimit) ? requestedLimit : 10))
    : Math.max(1, Math.min(500, Number.isFinite(requestedLimit) ? requestedLimit : 500))
  const page = Math.max(1, Number(params.get('page') ?? 1) || 1)
  const totalDocs = docs.length
  const totalPages = Math.max(1, Math.ceil(totalDocs / limit))
  const start = (page - 1) * limit
  return {
    docs: docs.slice(start, start + limit),
    hasNextPage: start + limit < totalDocs,
    hasPrevPage: page > 1,
    limit,
    nextPage: start + limit < totalDocs ? page + 1 : null,
    page,
    pagingCounter: start + 1,
    prevPage: page > 1 ? page - 1 : null,
    totalDocs,
    totalPages,
  }
}

const collectionFor = (segments: string[]): null | string => {
  const first = segments[0]
  if (!first) return null
  if (first === 'cafe-menu-categories') return first
  if (/^[a-z][a-z0-9-]{0,60}$/i.test(first)) return first
  return null
}

const searchDocs = (dataset: Dataset, locale: Locale): Doc[] => {
  const hits: Doc[] = []
  for (const collection of ['pages', 'posts', 'products']) {
    for (const doc of docsOf(dataset, collection, locale)) {
      const title = titleOf(doc)
      const slug = slugOf(doc)
      if (!title || !slug) continue
      hits.push({
        doc: { relationTo: collection, value: String(doc.id ?? '') },
        id: `search-${collection}-${String(doc.id ?? '')}`,
        meta: (doc.meta as Doc | undefined) ?? { description: doc.summary ?? null },
        slug,
        title,
      })
    }
  }
  return hits
}

export type ShowcaseRuntimeInput = {
  dataset: Dataset
  locale: null | string
  origin: string
  params: URLSearchParams
  path: string
  payload: Payload
  showcase: Doc
}

export const showcaseRuntime = async (input: ShowcaseRuntimeInput): Promise<Response> => {
  const { dataset, origin, params, path: rawPath, showcase } = input
  const locale = getLocale(dataset, input.locale)

  if (!locale) return respond({ error: 'unknown-locale' }, 404, noStore)

  if (params.getAll('draft').some((value) => value !== 'false')) {
    return respond({ error: 'unsupported-parameter' }, 400, noStore)
  }

  for (const forbidden of ['overrideAccess', 'site', 'siteId', 'tenant']) {
    if (params.has(forbidden)) return respond({ error: 'unsupported-parameter' }, 400, noStore)
  }

  if (rawPath === 'api/site') {
    const pkg =
      typeof showcase.themePackage === 'object' && showcase.themePackage
        ? (showcase.themePackage as Doc)
        : null
    return respond(descriptor(showcase, dataset, pkg, locale, origin), 200, {
      'x-eshobe-dataset': dataset.key,
      'x-eshobe-dataset-revision': String(dataset.version),
    })
  }

  if (rawPath.startsWith('api/slot/')) {
    const slot = rawPath.slice('api/slot/'.length).split('/')[0] ?? ''
    const binding = dataset.bindings[slot]
    if (!binding) return respond({ bound: false, doc: null }, 404, noStore)
    const doc = bindingDoc(dataset, binding, locale)
    return respond({ bound: true, doc }, 200, {
      'x-eshobe-dataset-revision': String(dataset.version),
    })
  }

  if (rawPath === 'api/payments/methods') return respond({ methods: [] })

  if (
    rawPath === 'api/checkout' ||
    rawPath.startsWith('api/checkout/') ||
    rawPath.startsWith('api/orders') ||
    rawPath.startsWith('api/receipt') ||
    rawPath.startsWith('api/form-submissions') ||
    rawPath.startsWith('api/customers') ||
    rawPath.startsWith('api/users')
  ) {
    return respond(
      { error: 'showcase-read-only', message: 'این نسخه نمایشی است؛ ثبت سفارش، پرداخت و فرم غیرفعال است.' },
      403,
      noStore,
    )
  }

  if (rawPath === 'api/search') {
    const docs = searchDocs(dataset, locale)
    const query = params.get('where[title][like]') ?? params.get('q') ?? ''
    const filtered = query
      ? docs.filter((doc) => String(doc.title).toLowerCase().includes(query.toLowerCase()))
      : docs
    return respond(findResult(filtered, params))
  }

  if (rawPath === 'api/redirects') return respond(findResult([], params))

  const segments = rawPath.replace(/^api\/?/, '').split('/').filter(Boolean)
  const collection = collectionFor(segments)
  if (!collection) return respond({ error: 'not-found' }, 404, noStore)

  if (collection === 'media' && segments[1] === 'file') {
    return respond({ error: 'media-path' }, 404, noStore)
  }

  if (collection === 'media') {
    const id = segments[1] ?? ''
    if (id) {
      const file = id.replace(/^media-/, '')
      const doc = mediaDoc(dataset, file, locale)
      return doc ? respond(doc) : respond({ error: 'not-found' }, 404, noStore)
    }
    const docs = Object.keys(dataset.media)
      .map((file) => mediaDoc(dataset, file, locale))
      .filter((doc): doc is Doc => Boolean(doc))
    return respond(findResult(docs, params))
  }

  if (collection === 'store' || collection === 'theme') {
    const docs = docsOf(dataset, collection, locale)
    return respond(findResult(docs, params))
  }

  if (['pages', 'posts', 'products', 'categories', 'taxonomy-terms', 'taxonomy-definitions', 'menus', 'header', 'footer', 'forms', 'cafe-menu-categories', 'content-entries', 'content-type-definitions', 'content-relations', 'entry-term-relations'].includes(collection)) {
    const docs = docsOf(dataset, collection, locale)
    const id = segments[1]
    if (id) {
      const doc = docs.find((row) => String(row.id ?? '') === id)
      return doc ? respond(doc) : respond({ error: 'not-found' }, 404, noStore)
    }
    const where = parseWhere(params)
    const filtered = where && Object.keys(where).length ? docs.filter((doc) => matchesWhere(doc, where)) : docs
    const sorted = sortDocs(filtered, params.get('sort'))
    return respond(findResult(sorted, params), 200, {
      'x-eshobe-dataset': dataset.key,
      'x-eshobe-dataset-revision': String(dataset.version),
    })
  }

  // Collections a theme may probe but a showcase does not populate. An empty page is
  // the honest answer and keeps a theme's optional section from 404ing.
  return respond(findResult([], params))
}

export const showcaseMediaFile = async (
  dataset: Dataset,
  filename: string,
): Promise<null | { body: Buffer; meta: { height?: number; mimeType: string; width?: number } }> => {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,120}$/.test(filename)) return null
  const meta = dataset.media[filename]
  if (!meta) return null
  try {
    const body = await readFile(
      path.join(showcaseDatasetsDir(), dataset.key, `v${dataset.version}`, 'media', filename),
    )
    return { body, meta }
  } catch {
    return null
  }
}

export const loadShowcaseForToken = async (
  payload: Payload,
  token: { datasetKey: string; showcaseId: string },
): Promise<null | { dataset: Dataset; datasetDoc: Doc; showcase: Doc }> => {
  const showcase = (await payload.findByID({
    collection: 'theme-showcases',
    depth: 1,
    disableErrors: true,
    id: token.showcaseId,
    overrideAccess: true,
  })) as unknown as null | Doc
  if (!showcase || showcase.status === 'archived') return null
  if (String(showcase.datasetKey ?? '') !== token.datasetKey) return null
  const active = await activeDatasetFor(payload, token.datasetKey)
  if (!active) return null
  return { dataset: active.data, datasetDoc: active.doc, showcase }
}

export const loadShowcaseDataset = async (
  payload: Payload,
  datasetKey: string,
): Promise<null | { dataset: Dataset; datasetDoc: Doc }> => {
  const active = await activeDatasetFor(payload, datasetKey)
  return active ? { dataset: active.data, datasetDoc: active.doc } : null
}

export const showcaseEtag = (dataset: Dataset, path: string, params: URLSearchParams): string => {
  const hash = createHash('sha256')
    .update(`${dataset.key}@v${dataset.version}`)
    .update(path)
    .update([...params.entries()].sort().map(([key, value]) => `${key}=${value}`).join('&'))
    .digest('hex')
    .slice(0, 32)
  return `"${hash}"`
}

/** Re-exported for the route handler: a localized label with a deterministic fallback. */
export const showcaseText = (values: ShowcaseLocaleValues<string>, locale: Locale, fallback: string): string =>
  values[locale] ?? values[fallback] ?? Object.values(values)[0] ?? ''
