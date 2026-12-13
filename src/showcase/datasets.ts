import { createHash } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'

import type { Payload } from 'payload'

import { SHOWCASE_DATASET_REPAIR_CONTEXT_KEY } from '@/collections/ShowcaseDatasets'
import type { ThemeManifest } from '@/lib/deploy/manifest'

/**
 * The versioned showcase datasets.
 *
 * A dataset is a static content bundle checked into the repository
 * (`showcase-datasets/<key>/v<version>/dataset.json` plus `media/`) and seeded into
 * `showcase-datasets` at boot. It is not a tenant: nothing is copied into `sites`,
 * `pages`, `products` or `media`, so two themes in one category read the same
 * revision and a demo can be deleted without touching customer content.
 */

export type ShowcaseLocaleValues<T> = Record<string, T>

export type ShowcaseMediaMeta = {
  alt: ShowcaseLocaleValues<string>
  height?: number
  mimeType: string
  width?: number
}

export type ShowcaseDatasetData = {
  bindings: Record<
    string,
    { id: string; type: 'category' | 'form' | 'media' | 'page' | 'post' }
  >
  branding: {
    displayName: ShowcaseLocaleValues<string>
    logo?: string
    shortName?: ShowcaseLocaleValues<string>
    tagline?: ShowcaseLocaleValues<string>
  }
  collections: Record<string, ShowcaseLocaleValues<Record<string, unknown>[]>>
  currency: string
  defaultLocale: string
  design: Record<string, unknown>
  key: string
  locales: string[]
  media: Record<string, ShowcaseMediaMeta>
  name: ShowcaseLocaleValues<string>
  notes?: string
  siteType: 'business' | 'portfolio' | 'store'
  slug: string
  verifyPaths: string[]
  version: number
}

export type SeedSummary = {
  activated: string[]
  created: string[]
  repaired: string[]
  skipped: number
  versions: { key: string; version: number }[]
}

export const showcaseDatasetsDir = (): string =>
  process.env.SHOWCASE_DATASETS_DIR || path.join(process.cwd(), 'showcase-datasets')

const KEY = /^[a-z][a-z0-9-]{0,60}$/
const LOCALES = new Set(['fa', 'en'])
const SITE_TYPES = new Set(['business', 'portfolio', 'store'])
const SLOT_COLLECTIONS = {
  category: 'categories',
  form: 'forms',
  media: 'media',
  page: 'pages',
  post: 'posts',
} as const

const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '')

export const showcaseChecksum = (data: ShowcaseDatasetData): string =>
  createHash('sha256').update(JSON.stringify(data)).digest('hex')

/** Validate a dataset before it is written. A broken revision must not become active. */
export const validateShowcaseDataset = (raw: unknown): { errors: string[]; ok: boolean } => {
  const errors: string[] = []
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { errors: ['دادهٔ نمایشی باید یک شیء باشد.'], ok: false }
  }
  const data = raw as Partial<ShowcaseDatasetData>
  if (!KEY.test(String(data.key ?? ''))) errors.push('کلید دادهٔ نمایشی نامعتبر است.')
  if (!Number.isInteger(data.version) || (data.version ?? 0) < 1) errors.push('نسخه باید عدد صحیح مثبت باشد.')
  if (!SITE_TYPES.has(String(data.siteType))) errors.push('نوع سایت دادهٔ نمایشی نامعتبر است.')
  if (!Array.isArray(data.locales) || !data.locales.length) errors.push('زبان‌های دادهٔ نمایشی مشخص نیستند.')
  else {
    for (const locale of data.locales) if (!LOCALES.has(locale)) errors.push(`زبان «${locale}» پشتیبانی نمی‌شود.`)
    if (!data.defaultLocale || !data.locales.includes(data.defaultLocale)) {
      errors.push('زبان پیش‌فرض باید یکی از زبان‌های داده باشد.')
    }
  }
  if (!data.name || !text(data.name.fa) || !text(data.name.en)) errors.push('نام فارسی و انگلیسی لازم است.')
  if (!data.collections || typeof data.collections !== 'object') errors.push('بخش collections لازم است.')
  if (!data.media || typeof data.media !== 'object') errors.push('فهرست رسانه لازم است.')

  const collections = data.collections ?? {}
  for (const [name, byLocale] of Object.entries(collections)) {
    if (!byLocale || typeof byLocale !== 'object') {
      errors.push(`مجموعهٔ «${name}» باید بر اساس زبان باشد.`)
      continue
    }
    for (const locale of data.locales ?? []) {
      if (!Array.isArray(byLocale[locale])) {
        errors.push(`مجموعهٔ «${name}» زبان «${locale}» را ندارد.`)
        continue
      }
      const ids = new Set<string>()
      for (const doc of byLocale[locale]) {
        const id = text(doc?.id)
        if (!id) errors.push(`سندی در «${name}/${locale}» شناسه ندارد.`)
        else if (ids.has(id)) errors.push(`شناسهٔ تکراری «${id}» در «${name}/${locale}».`)
        else ids.add(id)
      }
    }
  }

  const idsFor = (collection: string, locale: string): Set<string> =>
    new Set(
      ((collections[collection]?.[locale] ?? []) as Record<string, unknown>[]).map((doc) =>
        String(doc.id ?? ''),
      ),
    )

  for (const [slot, binding] of Object.entries(data.bindings ?? {})) {
    if (!binding || typeof binding !== 'object') {
      errors.push(`اتصال «${slot}» نامعتبر است.`)
      continue
    }
    const collection = SLOT_COLLECTIONS[binding.type as keyof typeof SLOT_COLLECTIONS]
    if (!collection) {
      errors.push(`نوع اتصال «${slot}» پشتیبانی نمی‌شود.`)
      continue
    }
    if (binding.type === 'media') {
      if (!data.media?.[binding.id]) errors.push(`رسانهٔ اتصال «${slot}» در فهرست رسانه نیست.`)
      continue
    }
    for (const locale of data.locales ?? []) {
      if (!idsFor(collection, locale).has(binding.id)) {
        errors.push(`سند «${binding.id}» برای اتصال «${slot}» در «${collection}/${locale}» پیدا نشد.`)
      }
    }
  }

  for (const file of Object.keys(data.media ?? {})) {
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,120}$/.test(file)) errors.push(`نام فایل رسانهٔ «${file}» نامعتبر است.`)
  }

  return { errors, ok: !errors.length }
}

/** Every reference-like id in a doc must resolve in the same dataset. */
export const validateDatasetRelations = (data: ShowcaseDatasetData): string[] => {
  const errors: string[] = []
  const ids = new Set<string>()
  for (const byLocale of Object.values(data.collections)) {
    for (const docs of Object.values(byLocale)) {
      for (const doc of docs) ids.add(String(doc.id ?? ''))
    }
  }
  const walk = (value: unknown, where: string): void => {
    if (Array.isArray(value)) {
      value.forEach((entry, index) => walk(entry, `${where}[${index}]`))
      return
    }
    if (!value || typeof value !== 'object') return
    const row = value as Record<string, unknown>
    // Payload relationship rows are `{ relationTo, value }`; a bare id is too
    // ambiguous to check (a slug looks the same), so only the explicit shape is.
    if (typeof row.relationTo === 'string' && row.value !== undefined) {
      const target = typeof row.value === 'string' ? row.value : (row.value as Record<string, unknown>)?.id
      if (typeof target === 'string' && target && !ids.has(target)) {
        errors.push(`ارجاع «${target}» در «${where}» پیدا نشد.`)
      }
    }
    for (const [key, child] of Object.entries(row)) walk(child, `${where}.${key}`)
  }
  for (const [collection, byLocale] of Object.entries(data.collections)) {
    for (const [locale, docs] of Object.entries(byLocale)) {
      docs.forEach((doc, index) => walk(doc, `${collection}.${locale}[${index}]`))
    }
  }
  return errors
}

export const datasetMatchesManifest = (
  data: ShowcaseDatasetData,
  manifest: ThemeManifest,
): { errors: string[]; ok: boolean } => {
  const errors: string[] = []
  if (!manifest.siteTypes.includes(data.siteType)) {
    errors.push(
      `نوع سایت دادهٔ نمایشی «${data.siteType}» در siteTypes پوسته نیست (${manifest.siteTypes.join('، ')}).`,
    )
  }
  for (const locale of manifest.locales) {
    if (!data.locales.includes(locale)) {
      errors.push(`دادهٔ نمایشی زبان «${locale}» را ندارد اما پوسته آن را اعلام می‌کند.`)
    }
  }
  for (const slot of manifest.contentSlots) {
    if (slot.required && !data.bindings[slot.key]) {
      errors.push(`جایگاه محتوای الزامی «${slot.key}» در دادهٔ نمایشی اتصال ندارد.`)
    }
    const binding = data.bindings[slot.key]
    if (binding && binding.type !== slot.type) {
      errors.push(`نوع اتصال «${slot.key}» باید «${slot.type}» باشد، نه «${binding.type}».`)
    }
  }
  return { errors, ok: !errors.length }
}

export const loadDatasetFile = async (key: string, version: number): Promise<null | ShowcaseDatasetData> => {
  if (!KEY.test(key) || !Number.isInteger(version) || version < 1) return null
  try {
    const raw = JSON.parse(
      await readFile(path.join(showcaseDatasetsDir(), key, `v${version}`, 'dataset.json'), 'utf8'),
    ) as unknown
    const result = validateShowcaseDataset(raw)
    if (!result.ok) return null
    return raw as ShowcaseDatasetData
  } catch {
    return null
  }
}

const listDatasetFiles = async (): Promise<{ key: string; version: number }[]> => {
  const found: { key: string; version: number }[] = []
  let keys: string[] = []
  try {
    keys = await readdir(showcaseDatasetsDir())
  } catch {
    return []
  }
  for (const key of keys) {
    if (!KEY.test(key)) continue
    let versions: string[] = []
    try {
      versions = await readdir(path.join(showcaseDatasetsDir(), key))
    } catch {
      continue
    }
    for (const dir of versions) {
      const match = /^v(\d+)$/.exec(dir)
      if (match) found.push({ key, version: Number(match[1]) })
    }
  }
  return found
}

/** The row fields a dataset file owns. Shared by create and the same-version repair. */
const rowFieldsFor = (
  key: string,
  entry: { checksum: string; data: ShowcaseDatasetData; version: number },
): Record<string, unknown> => ({
  checksum: entry.checksum,
  currency: entry.data.currency,
  data: entry.data as unknown as Record<string, unknown>,
  defaultLocale: entry.data.defaultLocale,
  immutableKey: `${key}@v${entry.version}`,
  key,
  locales: entry.data.locales,
  mediaManifest: entry.data.media,
  notes: entry.data.notes ?? null,
  siteType: entry.data.siteType,
  verifyPaths: entry.data.verifyPaths,
  version: entry.version,
})

/**
 * Idempotent seed. Writes a row only when its `(key, version)` does not exist, and
 * activates the highest version unless it is already active. A partial run is
 * repaired by running it again: checksums make a half-created row detectable.
 *
 * The checksum is a change detector, not the identity: a row whose tracked file
 * changed under the same version (which the earlier deployments did before the
 * immutable-revision rule was enforced) is repaired in place with a warning. A
 * *different* version is still a new row, and a legitimate content change still
 * needs one — the repair only keeps a drifted row aligned with the file the repo
 * ships instead of blocking every future seed behind a dead-end error.
 */
export const seedShowcaseDatasets = async (payload: Payload): Promise<SeedSummary> => {
  const summary: SeedSummary = { activated: [], created: [], repaired: [], skipped: 0, versions: [] }
  const files = await listDatasetFiles()
  const byKey = new Map<string, { data: ShowcaseDatasetData; checksum: string; version: number }[]>()

  for (const file of files) {
    const data = await loadDatasetFile(file.key, file.version)
    if (!data) continue
    const relationErrors = validateDatasetRelations(data)
    if (relationErrors.length) {
      payload.logger.error(
        `showcase dataset ${file.key}@v${file.version} has broken relations: ${relationErrors.join('; ')}`,
      )
      continue
    }
    const entries = byKey.get(file.key) ?? []
    entries.push({ checksum: showcaseChecksum(data), data, version: file.version })
    byKey.set(file.key, entries)
  }

  for (const [key, entries] of byKey) {
    entries.sort((a, b) => a.version - b.version)
    for (const entry of entries) {
      const immutableKey = `${key}@v${entry.version}`
      const existing = await payload.find({
        collection: 'showcase-datasets',
        depth: 0,
        limit: 1,
        overrideAccess: true,
        pagination: false,
        where: { immutableKey: { equals: immutableKey } },
      })
      const row = existing.docs[0] as unknown as Record<string, unknown> | undefined
      if (row) {
        if (String(row.checksum ?? '') !== entry.checksum) {
          // Reported, never silent: the row is rewritten to the tracked revision under
          // its existing version, so a deployment that changed a published dataset in
          // place does not block every later seed. Publishing a genuinely new revision
          // still means a new version directory.
          payload.logger.warn(
            `showcase dataset ${immutableKey} changed under the same version; storing the tracked revision. Bump the version to publish a new revision.`,
          )
          await payload.update({
            collection: 'showcase-datasets',
            context: { [SHOWCASE_DATASET_REPAIR_CONTEXT_KEY]: true },
            data: rowFieldsFor(key, entry) as never,
            depth: 0,
            id: String(row.id),
            overrideAccess: true,
          })
          summary.repaired.push(immutableKey)
          continue
        }
        summary.skipped += 1
        continue
      }
      await payload.create({
        collection: 'showcase-datasets',
        data: { ...rowFieldsFor(key, entry), status: 'draft' } as never,
        depth: 0,
        overrideAccess: true,
      })
      summary.created.push(immutableKey)
    }

    const latest = entries[entries.length - 1]
    if (!latest) continue
    const active = await payload.find({
      collection: 'showcase-datasets',
      depth: 0,
      limit: 1,
      overrideAccess: true,
      pagination: false,
      where: { and: [{ key: { equals: key } }, { status: { equals: 'active' } }] },
    })
    const activeRow = active.docs[0] as unknown as Record<string, unknown> | undefined
    const latestRow = await payload.find({
      collection: 'showcase-datasets',
      depth: 0,
      limit: 1,
      overrideAccess: true,
      pagination: false,
      where: { immutableKey: { equals: `${key}@v${latest.version}` } },
    })
    const target = latestRow.docs[0] as unknown as Record<string, unknown> | undefined
    if (!target) continue
    if (String(activeRow?.id ?? '') !== String(target.id)) {
      await payload.update({
        collection: 'showcase-datasets',
        data: { status: 'active' },
        depth: 0,
        id: String(target.id),
        overrideAccess: true,
      })
      summary.activated.push(`${key}@v${latest.version}`)
    }
    summary.versions.push({ key, version: latest.version })
  }

  return summary
}

export const activeDatasetFor = async (
  payload: Payload,
  key: string,
): Promise<null | { doc: Record<string, unknown>; data: ShowcaseDatasetData }> => {
  if (!KEY.test(key)) return null
  const found = await payload.find({
    collection: 'showcase-datasets',
    depth: 0,
    limit: 1,
    overrideAccess: true,
    pagination: false,
    sort: '-version',
    where: { and: [{ key: { equals: key } }, { status: { equals: 'active' } }] },
  })
  const doc = found.docs[0] as unknown as Record<string, unknown> | undefined
  if (!doc) return null
  const data = doc.data as unknown as ShowcaseDatasetData | undefined
  if (!data || data.key !== key) return null
  const check = validateShowcaseDataset(data)
  if (!check.ok) return null
  return { data, doc }
}
