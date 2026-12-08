// @vitest-environment node
//
// Config-level guards for the superadmin entry points that were broken in the
// live audit:
//
//  - the four one-row-per-site support tables must stay native, unique and
//    indexable (not `isGlobal`, which replaces the list with a first-site
//    redirect and, for a read-only collection, an access-denied create form);
//  - the MCP key list must keep the plugin's own-keys-only access rule while
//    gaining the columns/notice that make an empty list intelligible;
//  - custom collection views must resolve their own browser metadata, because
//    Payload 3.90's metadata resolver does not.
import { describe, expect, it } from 'vitest'

import { customCollectionViewMetadata } from '@/admin/customCollectionViewMetadata'
import configPromise from '@/payload.config'

const SCOPED_COLLECTIONS = [
  'central-entitlement-projections',
  'billing-storage-accounts',
  'site-entitlements',
  'site-theme-settings',
] as const

describe('one-row-per-site support collections are native indexes', () => {
  it.each(SCOPED_COLLECTIONS)('%s has exactly one required unique site field', async (slug) => {
    const config = await configPromise
    const collection = config.collections.find((candidate) => candidate.slug === slug)
    expect(collection, slug).toBeTruthy()

    const siteFields = collection!.fields.filter(
      (field) => 'name' in field && field.name === 'site',
    )
    expect(siteFields, `${slug} must declare its own site field exactly once`).toHaveLength(1)

    const site = siteFields[0] as {
      admin?: { position?: string }
      index?: boolean
      relationTo?: string
      required?: boolean
      type?: string
      unique?: boolean
    }
    expect(site.type).toBe('relationship')
    expect(site.relationTo).toBe('sites')
    expect(site.required).toBe(true)
    expect(site.unique).toBe(true)
    expect(site.index).toBe(true)
    expect(site.admin?.position).toBe('sidebar')
    expect(collection!.disableDuplicate).toBe(true)
  })

  it.each(SCOPED_COLLECTIONS)('%s uses the site as its display title', async (slug) => {
    const config = await configPromise
    const collection = config.collections.find((candidate) => candidate.slug === slug)
    expect(collection?.admin?.useAsTitle).toBe('site')
  })
})

describe('MCP keys keep the own-keys access rule', () => {
  it('reads, updates and deletes only the caller’s rows', async () => {
    const config = await configPromise
    const collection = config.collections.find(
      (candidate) => candidate.slug === 'payload-mcp-api-keys',
    )
    expect(collection).toBeTruthy()

    const req = { user: { collection: 'users', id: 'user-1' } } as never
    for (const operation of ['read', 'update', 'delete'] as const) {
      const access = collection!.access?.[operation]
      expect(typeof access, `${operation} access`).toBe('function')
      expect(access!({ req } as never)).toEqual({ user: { equals: 'user-1' } })
    }
  })

  it('offers the owner, expiry and update columns plus the ownership note', async () => {
    const config = await configPromise
    const collection = config.collections.find(
      (candidate) => candidate.slug === 'payload-mcp-api-keys',
    )
    expect(collection?.admin?.defaultColumns).toEqual(['label', 'user', 'expiresAt'])
    expect(collection?.admin?.useAsTitle).toBe('label')
    expect(String(collection?.admin?.description)).toContain('فقط کلیدهای حساب شما')
  })
})

describe('storage custom collection views are exact routes', () => {
  it('does not let the prefix of the overview route swallow health and usage', async () => {
    const config = await configPromise
    const collection = config.collections.find(
      (candidate) => candidate.slug === 'storage-connections',
    )
    const views = collection?.admin?.components?.views as Record<
      string,
      { exact?: boolean; path?: string }
    >
    for (const [key, path] of [
      ['storageOverview', '/infrastructure/storage'],
      ['storageHealth', '/infrastructure/storage/health'],
      ['storageUsage', '/infrastructure/storage/usage'],
    ] as const) {
      expect(views[key]?.path, key).toBe(path)
      expect(views[key]?.exact, `${key} must not prefix-match a deeper route`).toBe(true)
    }
  })
})

describe('backups workspace is wired to the storage collection view', () => {
  it('registers the host-backed backup view and its request endpoint', async () => {
    const config = await configPromise
    const collection = config.collections.find(
      (candidate) => candidate.slug === 'storage-connections',
    )
    const views = collection?.admin?.components?.views as Record<
      string,
      { exact?: boolean; meta?: { title?: string }; path?: string }
    >
    expect(views.backups?.path).toBe('/infrastructure/backups')
    expect(views.backups?.exact).toBe(true)
    expect(views.backups?.meta?.title).toBe('پشتیبان‌گیری')
    expect(
      config.endpoints?.some((endpoint) => endpoint.path === '/backups/request'),
      'backup request endpoint must be registered on the top-level router',
    ).toBe(true)
  })
})

describe('storage custom collection views get their own metadata', () => {
  it.each([
    ['infrastructure/storage', 'ذخیره‌سازی اشیا'],
    ['infrastructure/storage/health', 'سلامت ذخیره‌سازی'],
    ['infrastructure/storage/usage', 'مصرف ذخیره‌سازی'],
    ['infrastructure/backups', 'پشتیبان‌گیری'],
  ])('%s is titled %s, not “یافت نشد”', async (suffix, title) => {
    const metadata = await customCollectionViewMetadata({
      config: configPromise,
      params: Promise.resolve({
        segments: ['collections', 'storage-connections', ...suffix.split('/')],
      }),
    })

    expect(metadata?.title).toBe(`${title} Bizamiz CMS`)
    expect(metadata?.description).toBeTruthy()
  })

  it('leaves a normal list route to Payload’s own metadata', async () => {
    const metadata = await customCollectionViewMetadata({
      config: configPromise,
      params: Promise.resolve({ segments: ['collections', 'storage-connections'] }),
    })
    expect(metadata).toBeUndefined()
  })
})
