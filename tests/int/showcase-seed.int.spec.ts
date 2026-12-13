// @vitest-environment node
//
// A DB-only spec (no session, so jose is not involved); node is still the right
// environment because `getPayload()` talks to Postgres.

import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { Payload } from 'payload'

import { getPayload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import config from '@/payload.config'
import { seedShowcaseDatasets, showcaseChecksum } from '@/showcase/datasets'

/**
 * Issue #263 — a row seeded from an older revision of a tracked dataset used to make
 * every later boot log "bump the version" and skip the row forever. The seed now
 * repairs the drifted row under its existing version (with a warning); a different
 * version is still a new row, and a manual in-place edit is still refused.
 */
const KEY = 'issue-263-repair'

const dataset = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  key: KEY,
  version: 1,
  siteType: 'business',
  locales: ['fa', 'en'],
  defaultLocale: 'fa',
  currency: 'IRT',
  name: { fa: 'آزمون', en: 'Test' },
  slug: 'issue-263',
  branding: { displayName: { fa: 'آزمون', en: 'Test' } },
  design: {},
  bindings: {},
  verifyPaths: ['/'],
  collections: { pages: { fa: [], en: [] } },
  media: {},
  notes: 'fixture',
  ...overrides,
})

let payload: Payload
let root: string
let previousDir: string | undefined

const writeVersion = async (value: Record<string, unknown>): Promise<void> => {
  const dir = join(root, String(value.key), `v${Number(value.version)}`)
  await mkdir(join(dir, 'media'), { recursive: true })
  await writeFile(join(dir, 'dataset.json'), `${JSON.stringify(value, null, 2)}\n`)
}

const rowFields = (
  value: Record<string, unknown>,
  checksum: string,
): Record<string, unknown> => ({
  checksum,
  currency: value.currency,
  data: value,
  defaultLocale: value.defaultLocale,
  immutableKey: `${value.key}@v${Number(value.version)}`,
  key: value.key,
  locales: value.locales,
  mediaManifest: value.media,
  notes: value.notes,
  siteType: value.siteType,
  verifyPaths: value.verifyPaths,
  version: value.version,
})

const rowFor = async (immutableKey: string): Promise<Record<string, unknown> | undefined> => {
  const { docs } = await payload.find({
    collection: 'showcase-datasets',
    depth: 0,
    overrideAccess: true,
    pagination: false,
    where: { immutableKey: { equals: immutableKey } },
  })
  return docs[0] as unknown as Record<string, unknown> | undefined
}

beforeAll(async () => {
  previousDir = process.env.SHOWCASE_DATASETS_DIR
  root = await mkdtemp(join(tmpdir(), 'showcase-263-'))
  process.env.SHOWCASE_DATASETS_DIR = root
  payload = await getPayload({ config: await config })
})

afterAll(async () => {
  if (previousDir === undefined) delete process.env.SHOWCASE_DATASETS_DIR
  else process.env.SHOWCASE_DATASETS_DIR = previousDir
  await rm(root, { recursive: true, force: true })
  if (!payload) return
  const { docs } = await payload.find({
    collection: 'showcase-datasets',
    depth: 0,
    overrideAccess: true,
    pagination: false,
    where: { key: { equals: KEY } },
  })
  for (const doc of docs as unknown as { id: string }[]) {
    await payload.delete({ collection: 'showcase-datasets', id: doc.id, overrideAccess: true })
  }
})

describe('the showcase seed', () => {
  it('repairs a same-version row instead of refusing every later seed', async () => {
    const tracked = dataset()
    await writeVersion(tracked)
    const stale = dataset({ name: { fa: 'نسخهٔ قدیمی', en: 'Old revision' } })
    await payload.create({
      collection: 'showcase-datasets',
      data: { ...rowFields(stale, showcaseChecksum(stale as never)), status: 'active' } as never,
      depth: 0,
      overrideAccess: true,
    })

    const summary = await seedShowcaseDatasets(payload)

    expect(summary.repaired).toContain(`${KEY}@v1`)
    expect(summary.created).not.toContain(`${KEY}@v1`)
    const row = await rowFor(`${KEY}@v1`)
    expect(row?.checksum).toBe(showcaseChecksum(tracked as never))
    expect((row?.data as { name: { fa: string } }).name.fa).toBe('آزمون')
    expect(row?.status).toBe('active')
    const count = await payload.count({
      collection: 'showcase-datasets',
      overrideAccess: true,
      where: { immutableKey: { equals: `${KEY}@v1` } },
    })
    expect(count.totalDocs).toBe(1)

    // The repair is idempotent: a second boot finds nothing to do.
    expect((await seedShowcaseDatasets(payload)).repaired).not.toContain(`${KEY}@v1`)
  })

  it('still refuses a manual in-place edit of a revision', async () => {
    const row = await rowFor(`${KEY}@v1`)
    await expect(
      payload.update({
        collection: 'showcase-datasets',
        data: { data: { ...(row?.data as object), notes: 'edited by hand' } },
        id: String(row?.id),
        overrideAccess: true,
      }),
    ).rejects.toThrow('تغییرناپذیر')
  })

  it('publishes a new version as a new row, leaving v1 as it was', async () => {
    const v2 = dataset({ version: 2, notes: 'second revision' })
    await writeVersion(v2)

    const summary = await seedShowcaseDatasets(payload)

    expect(summary.created).toContain(`${KEY}@v2`)
    expect(summary.activated).toContain(`${KEY}@v2`)
    expect((await rowFor(`${KEY}@v1`))?.status).toBe('retired')
    expect((await rowFor(`${KEY}@v2`))?.checksum).toBe(showcaseChecksum(v2 as never))
  })
})
