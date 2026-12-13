import type { Payload } from 'payload'

import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { getPayload } from 'payload'

import type { Product, Site, User } from '@/payload-types'
import config from '@/payload.config'
import {
  allCombinations,
  availableStockOf,
  effectivePriceOf,
  MAX_VARIATIONS,
  missingCombinations,
  resolveEffectivePrice,
  sameCombination,
  stockStatusOf,
  validateSaleWindow,
  variationKeyFor,
} from '@/lib/product-commerce'
import type { CmsTypedUser } from './cmsUser'
import { cmsTypedUser } from './cmsUser'

/**
 * Phase 2 — product commerce.
 *
 * The pure half pins the rules (combinations, stable keys, effective price,
 * stock status) without a database. The Payload half drives the real Local API
 * with the seeded owner/editor of `shop.localhost`, because the questions that
 * matter here are field access, tenant scope and the stored adjustment history —
 * none of which a pure function can answer.
 *
 * Run `pnpm seed` first.
 */
let payload: Payload
let shop: Site
let shopOwner: CmsTypedUser
let shopEditor: CmsTypedUser
const created: string[] = []

const siteByDomain = async (domain: string): Promise<Site> => {
  const { docs } = await payload.find({
    collection: 'sites',
    depth: 0,
    limit: 1,
    where: { domain: { equals: domain } },
  })
  if (!docs[0]) throw new Error(`Site ${domain} missing — run \`pnpm seed\``)
  return docs[0] as Site
}

const userByEmail = async (email: string): Promise<CmsTypedUser> => {
  const { docs } = await payload.find({
    collection: 'users',
    depth: 0,
    limit: 1,
    where: { email: { equals: email } },
  })
  if (!docs[0]) throw new Error(`User ${email} missing — run \`pnpm seed\``)
  return cmsTypedUser(docs[0] as User)
}

const makeProduct = async (
  data: Record<string, unknown>,
  options: { overrideAccess?: boolean; user?: CmsTypedUser } = {},
): Promise<Product> => {
  const product = await payload.create({
    collection: 'products',
    data: {
      site: shop.id,
      _status: 'draft',
      slug: `commerce-test-${Date.now().toString(36)}-${created.length}`,
      ...data,
    } as never,
    depth: 0,
    overrideAccess: options.overrideAccess ?? false,
    user: options.user ?? shopOwner,
  })
  created.push(String(product.id))
  return product as Product
}

const readProduct = async (id: string): Promise<Product> =>
  (await payload.findByID({ collection: 'products', id, depth: 0, overrideAccess: true })) as Product

beforeAll(async () => {
  payload = await getPayload({ config: await config })
  shop = await siteByDomain('shop.localhost')
  shopOwner = await userByEmail('shop@bizamiz.test')
  shopEditor = await userByEmail('shop-editor@bizamiz.test')
}, 180_000)

afterEach(async () => {
  for (const id of created.splice(0)) {
    await payload.delete({ collection: 'products', id, overrideAccess: true }).catch(() => undefined)
  }
})

describe('variation combinations (pure)', () => {
  const attributes = [
    { key: 'color', usedForVariation: true, options: [{ value: 'red' }, { value: 'blue' }] },
    { key: 'size', usedForVariation: true, options: [{ value: 'S' }, { value: 'M' }] },
    { key: 'material', usedForVariation: false, options: [{ value: 'cotton' }, { value: 'wool' }] },
  ]

  it('builds the full cartesian product of variation axes only', () => {
    const result = allCombinations(attributes)
    expect(result.overflow).toBe(false)
    expect(result.combinations).toHaveLength(4)
    expect(result.combinations.map((combination) => combination.values)).toEqual(
      expect.arrayContaining([
        { color: 'red', size: 'S' },
        { color: 'red', size: 'M' },
        { color: 'blue', size: 'S' },
        { color: 'blue', size: 'M' },
      ]),
    )
  })

  it('returns only the combinations the product does not carry yet', () => {
    const existing = [{ attributeValues: { color: 'red', size: 'S' } }]
    const result = missingCombinations(attributes, existing)
    expect(result.combinations).toHaveLength(3)
    expect(result.combinations.some((combination) => combination.values.color === 'red' && combination.values.size === 'S')).toBe(false)
  })

  it('treats attribute order as irrelevant for identity and keys', () => {
    const forward = variationKeyFor({ color: 'red', size: 'M' })
    const reverse = variationKeyFor({ size: 'M', color: 'red' })
    expect(forward).toBe(reverse)
    expect(sameCombination({ color: 'red', size: 'M' }, { size: 'M', color: 'red' })).toBe(true)
    expect(sameCombination({ color: 'red', size: 'M' }, { color: 'blue', size: 'M' })).toBe(false)
  })

  it('refuses an oversized matrix instead of silently truncating it', () => {
    const axes = Array.from({ length: 10 }, (_, index) => ({
      key: `axis-${index}`,
      usedForVariation: true,
      options: Array.from({ length: 4 }, (_, option) => ({ value: `v${option}` })),
    }))
    expect(allCombinations(axes).overflow).toBe(true)
    expect(MAX_VARIATIONS).toBe(500)
  })
})

describe('effective price (pure)', () => {
  const now = new Date('2026-12-13T12:00:00.000Z')

  it('returns the regular price when there is no sale', () => {
    expect(resolveEffectivePrice({ now, price: 100_000 })).toEqual({
      discountAmount: 0,
      discountPercent: 0,
      effectivePrice: 100_000,
      saleActive: false,
    })
  })

  it('applies a sale inside its window', () => {
    expect(
      resolveEffectivePrice({
        now,
        price: 100_000,
        saleEnd: '2026-12-20T00:00:00.000Z',
        salePrice: 80_000,
        saleStart: '2026-12-01T00:00:00.000Z',
      }),
    ).toMatchObject({ discountAmount: 20_000, discountPercent: 20, effectivePrice: 80_000, saleActive: true })
  })

  it('restores the regular price before the start and after the end', () => {
    expect(
      resolveEffectivePrice({
        now,
        price: 100_000,
        salePrice: 80_000,
        saleStart: '2026-12-20T00:00:00.000Z',
      }).saleActive,
    ).toBe(false)
    expect(
      resolveEffectivePrice({
        now,
        price: 100_000,
        saleEnd: '2026-12-01T00:00:00.000Z',
        salePrice: 80_000,
      }).saleActive,
    ).toBe(false)
  })

  it('never treats compareAtPrice or a non-discount as a sale', () => {
    // compareAtPrice is not an input at all; and a sale at/above regular is not one.
    expect(
      effectivePriceOf({ price: 100_000, compareAtPrice: 120_000 } as never).saleActive,
    ).toBe(false)
    expect(resolveEffectivePrice({ now, price: 100_000, salePrice: 100_000 }).saleActive).toBe(false)
  })

  it('validates the sale window boundaries', () => {
    expect(validateSaleWindow({ price: 100_000, salePrice: 80_000 })).toBe(true)
    expect(validateSaleWindow({ price: 100_000, salePrice: 120_000 })).not.toBe(true)
    expect(
      validateSaleWindow({
        price: 100_000,
        saleEnd: '2026-12-01T00:00:00.000Z',
        salePrice: 80_000,
        saleStart: '2026-12-02T00:00:00.000Z',
      }),
    ).not.toBe(true)
    expect(validateSaleWindow({ price: 100_000, saleStart: '2026-12-01T00:00:00.000Z' })).not.toBe(true)
  })
})

describe('stock rules (pure)', () => {
  it('subtracts reserved units from what may be sold', () => {
    expect(availableStockOf(10, 4)).toBe(6)
    expect(availableStockOf(3, 10)).toBe(0)
    expect(availableStockOf(null, 0)).toBeNull()
  })

  it('derives the stock status', () => {
    expect(stockStatusOf({ inventory: 10, reserved: 0, trackInventory: false })).toBe('not_tracked')
    expect(stockStatusOf({ inventory: null, reserved: 0, trackInventory: true })).toBe('unknown')
    expect(stockStatusOf({ inventory: 10, lowStockThreshold: 3, reserved: 0, trackInventory: true })).toBe('in_stock')
    expect(stockStatusOf({ inventory: 3, lowStockThreshold: 3, reserved: 0, trackInventory: true })).toBe('low_stock')
    expect(stockStatusOf({ inventory: 0, backorders: 'no', reserved: 0, trackInventory: true })).toBe('out_of_stock')
    expect(stockStatusOf({ inventory: 0, backorders: 'yes', reserved: 0, trackInventory: true })).toBe('backorder')
    expect(stockStatusOf({ inventory: 5, reserved: 5, trackInventory: true })).toBe('out_of_stock')
  })
})

describe('product rows through the Local API', () => {
  it('derives effective price and discount on a simple product', async () => {
    const product = await makeProduct({
      price: 100_000,
      salePrice: 80_000,
      saleStart: new Date(Date.now() - 86_400_000).toISOString(),
      saleEnd: new Date(Date.now() + 86_400_000).toISOString(),
      title: 'کالای دارای فروش ویژه',
    })
    const read = await readProduct(String(product.id))
    expect(read.effectivePrice).toBe(80_000)
    expect(read.discountAmount).toBe(20_000)
    expect(read.discountPercent).toBe(20)
    expect(read.saleActive).toBe(true)
  })

  it('rejects a sale price that is not below the regular price', async () => {
    await expect(
      makeProduct({ price: 100_000, salePrice: 120_000, title: 'فروش نامعتبر' }),
    ).rejects.toThrow()
  })

  it('rejects a sale ending before it starts', async () => {
    await expect(
      makeProduct({
        price: 100_000,
        saleEnd: '2026-12-01T00:00:00.000Z',
        salePrice: 80_000,
        saleStart: '2026-12-02T00:00:00.000Z',
        title: 'بازهٔ نامعتبر',
      }),
    ).rejects.toThrow()
  })

  it('rejects a negative price', async () => {
    await expect(makeProduct({ price: -1, title: 'قیمت منفی' })).rejects.toThrow()
  })

  it('refuses duplicate attribute combinations and duplicate keys', async () => {
    await expect(
      makeProduct({
        attributes: [{ key: 'color', name: 'رنگ', usedForVariation: true, options: [{ value: 'red' }, { value: 'blue' }] }],
        price: 100_000,
        productType: 'variable',
        title: 'تنوع تکراری',
        variations: [
          { active: true, attributeValues: { color: 'red' }, key: 'red', price: 100_000 },
          { active: true, attributeValues: { color: 'red' }, key: 'red-2', price: 100_000 },
        ],
      }),
    ).rejects.toThrow()

    await expect(
      makeProduct({
        price: 100_000,
        productType: 'variable',
        title: 'کلید تکراری',
        variations: [
          { active: true, key: 'same', price: 100_000 },
          { active: true, key: 'same', price: 100_000 },
        ],
      }),
    ).rejects.toThrow()
  })

  it('requires the default variation to exist', async () => {
    await expect(
      makeProduct({
        defaultVariationKey: 'missing',
        price: 100_000,
        productType: 'variable',
        title: 'پیش‌فرض ناموجود',
        variations: [{ active: true, key: 'present', price: 100_000 }],
      }),
    ).rejects.toThrow()
  })

  it('records an audited adjustment when the owner changes stock', async () => {
    const product = await makeProduct({
      price: 50_000,
      title: 'کالای موجودی‌دار',
      trackInventory: true,
      inventory: 10,
      lowStockThreshold: 3,
    })

    const updated = await payload.update({
      id: product.id,
      collection: 'products',
      data: { adjustmentReason: 'شمارش انبار', inventory: 2 },
      depth: 0,
      overrideAccess: false,
      user: shopOwner,
    })
    const read = await readProduct(String(updated.id))

    expect(read.inventory).toBe(2)
    expect(read.stockStatus).toBe('low_stock')
    expect(read.available).toBe(2)
    expect(read.adjustments).toHaveLength(1)
    expect(read.adjustments?.[0]).toMatchObject({
      actor: shopOwner.email,
      after: 2,
      before: 10,
      delta: -8,
      reason: 'شمارش انبار',
      type: 'manual',
    })
    // The transient reason is consumed, not re-saved on the next edit.
    expect(read.adjustmentReason).toBeNull()
  })

  it('shows out of stock when everything is reserved', async () => {
    const product = await makeProduct({
      inventory: 5,
      price: 50_000,
      title: 'کالای رزروشده',
      trackInventory: true,
    })
    await payload.update({
      id: product.id,
      collection: 'products',
      data: { reserved: 5 },
      depth: 0,
      overrideAccess: true,
    })
    const read = await readProduct(String(product.id))
    expect(read.available).toBe(0)
    expect(read.stockStatus).toBe('out_of_stock')
  })

  it('keeps the editor out of price and stock but lets them edit the description', async () => {
    const product = await makeProduct({
      inventory: 10,
      price: 100_000,
      title: 'عنوان اولیه',
      trackInventory: true,
    })

    const edited = await payload.update({
      id: product.id,
      collection: 'products',
      data: { inventory: 1, price: 1, summary: 'توضیح تازه', title: 'عنوان ویرایش‌شده' },
      depth: 0,
      overrideAccess: false,
      user: shopEditor,
    })
    const read = await readProduct(String(edited.id))

    expect(read.title).toBe('عنوان ویرایش‌شده')
    expect(read.summary).toBe('توضیح تازه')
    // Denied fields fall back to the stored value instead of being blanked.
    expect(read.price).toBe(100_000)
    expect(read.inventory).toBe(10)
  })

  it('does not let one tenant edit another tenant’s product', async () => {
    const { docs } = await payload.find({
      collection: 'products',
      depth: 0,
      limit: 1,
      where: { site: { equals: (await siteByDomain('acme.localhost')).id } },
    })
    const foreign = docs[0]
    if (!foreign) return

    await expect(
      payload.update({
        id: foreign.id,
        collection: 'products',
        data: { title: 'ربوده‌شده' },
        depth: 0,
        overrideAccess: false,
        user: shopOwner,
      }),
    ).rejects.toThrow()
  })

  it('projects a connected product and routes its sale price to a request', async () => {
    const product = await makeProduct(
      {
        bizamiz: {
          connected: true,
          growthEnabled: true,
          inventoryEnabled: true,
          priceProjection: {
            discountAmount: 30_000,
            discountPercent: 30,
            effectivePrice: 70_000,
            regularPrice: 100_000,
            saleActive: true,
            salePrice: 70_000,
          },
          inventoryProjection: { available: 4, quantity: 6, reserved: 2 },
          productId: 'biza-product-1',
          syncStatus: 'synced',
        },
        inventory: 0,
        price: 100_000,
        title: 'کالای متصل',
        trackInventory: true,
      },
      { overrideAccess: true },
    )

    // The projection wins on read, for price and stock alike.
    const read = await readProduct(String(product.id))
    expect(read.effectivePrice).toBe(70_000)
    expect(read.available).toBe(4)
    expect(read.stockStatus).toBe('unknown')

    // A direct sale-price write is refused: the projection is the authority.
    const afterDirect = await payload.update({
      id: product.id,
      collection: 'products',
      data: { salePrice: 10_000 },
      depth: 0,
      overrideAccess: false,
      user: shopOwner,
    })
    expect(afterDirect.salePrice).toBeNull()

    // The request is accepted and stamped, and still is not the effective price.
    const requested = await payload.update({
      id: product.id,
      collection: 'products',
      data: { bizamiz: { request: { note: 'برای کمپین زمستان', salePrice: 90_000 } } },
      depth: 0,
      overrideAccess: false,
      user: shopOwner,
    })
    expect(requested.bizamiz?.request?.salePrice).toBe(90_000)
    expect(requested.bizamiz?.request?.requestedBy).toBe(shopOwner.email)
    expect(requested.bizamiz?.request?.requestedAt).toBeTruthy()

    const stillProjected = await readProduct(String(product.id))
    expect(stillProjected.effectivePrice).toBe(70_000)
  })

  it('keeps a variable product’s variations when an editor changes only the content', async () => {
    const product = await makeProduct({
      attributes: [
        { key: 'color', name: 'رنگ', usedForVariation: true, options: [{ value: 'red' }, { value: 'blue' }] },
      ],
      price: 100_000,
      productType: 'variable',
      title: 'متغیر برای ویرایشگر',
      variations: [
        { active: true, attributeValues: { color: 'red' }, inventory: 4, key: 'red', price: 100_000, trackInventory: true },
        { active: true, attributeValues: { color: 'blue' }, inventory: 6, key: 'blue', price: 110_000, trackInventory: true },
      ],
    })

    const edited = await payload.update({
      id: product.id,
      collection: 'products',
      data: { title: 'عنوان ویرایش‌شدهٔ متغیر' },
      depth: 0,
      overrideAccess: false,
      user: shopEditor,
    })

    expect(edited.title).toBe('عنوان ویرایش‌شدهٔ متغیر')
    expect(edited.variations).toHaveLength(2)
    expect(edited.variations?.map((variation) => variation.key)).toEqual(['red', 'blue'])
    expect(edited.variations?.map((variation) => variation.inventory)).toEqual([4, 6])
  })

  it('records a per-variation stock adjustment', async () => {
    const product = await makeProduct({
      attributes: [
        { key: 'size', name: 'اندازه', usedForVariation: true, options: [{ value: 'M' }] },
      ],
      price: 100_000,
      productType: 'variable',
      title: 'موجودی تنوع',
      variations: [
        { active: true, attributeValues: { size: 'M' }, inventory: 5, key: 'm', price: 100_000, trackInventory: true },
      ],
    })

    const stored = await readProduct(String(product.id))
    const variation = stored.variations?.[0]
    expect(variation?.id).toBeTruthy()

    const updated = await payload.update({
      id: product.id,
      collection: 'products',
      data: {
        adjustmentReason: 'شمارش تنوع',
        variations: [{ ...variation, inventory: 3 }],
      },
      depth: 0,
      overrideAccess: false,
      user: shopOwner,
    })

    const read = await readProduct(String(updated.id))
    const row = read.variations?.[0]
    expect(row?.inventory).toBe(3)
    expect(row?.adjustments?.[0]).toMatchObject({ after: 3, before: 5, delta: -2, reason: 'شمارش تنوع' })
  })

  it('hides no variation controls from the data model: a variable product keeps stable keys', async () => {
    const product = await makeProduct({
      attributes: [
        { key: 'size', name: 'اندازه', usedForVariation: true, options: [{ value: 'M' }, { value: 'L' }] },
        { key: 'color', name: 'رنگ', usedForVariation: true, options: [{ value: 'red' }] },
      ],
      price: 100_000,
      productType: 'variable',
      title: 'محصول متغیر',
      variations: [
        { active: true, attributeValues: { color: 'red', size: 'M' }, price: 100_000 },
        { active: true, attributeValues: { color: 'red', size: 'L' }, price: 100_000 },
      ],
    })

    const read = await readProduct(String(product.id))
    const keys = (read.variations ?? []).map((variation) => variation.key)
    expect(new Set(keys).size).toBe(2)
    // The key is derived from the combination, not from the row's position.
    expect(keys).toEqual(
      expect.arrayContaining([
        variationKeyFor({ color: 'red', size: 'M' }),
        variationKeyFor({ color: 'red', size: 'L' }),
      ]),
    )

    // Reordering attributes must not regenerate a stored key.
    const reordered = await payload.update({
      id: product.id,
      collection: 'products',
      data: { attributes: [...(read.attributes ?? [])].reverse() },
      depth: 0,
      overrideAccess: false,
      user: shopOwner,
    })
    expect((reordered.variations ?? []).map((variation) => variation.key)).toEqual(keys)
  })
})
