import type { CollectionBeforeValidateHook } from 'payload'

import { idOf } from '@/lib/ids'
import { MAX_MENU_SELECTIONS } from '@/lib/cafe-menu'
import {
  localizedText,
  MAX_VARIATIONS,
  sameCombination,
  validateSaleWindow,
  variationAxes,
  variationKeyFor,
} from '@/lib/product-commerce'

import { failField, findOnSite, siteIdOfWrite } from './contentSameSite'
import { isMenuSourceId } from './validateMenuSource'

/**
 * Commerce shape rules for an expanded `products` row (issue #166).
 *
 * Variations are addressed by a stable per-product `key` — checkout sends
 * the key, order lines snapshot it, and a Woo re-import lands on it through
 * the variation's source id. That only works if keys are unique and always
 * present, so the hook derives one deterministically (`source-<id>`, then
 * SKU, then position) instead of letting an editor or importer leave a hole.
 * Relationship fields are checked against the product's own site for the
 * reason every hook in this folder repeats: access narrows what a caller may
 * see, it does not stop a caller naming another tenant's document by id.
 */
const isNonNegativeInteger = (value: unknown): boolean =>
  value === null || value === undefined || value === '' ||
  (typeof value === 'number' && Number.isInteger(value) && value >= 0)

export const validateProductCommerce: CollectionBeforeValidateHook = async ({
  collection,
  data,
  originalDoc,
  req,
}) => {
  const row = (data ?? {}) as Record<string, unknown>
  const stored = (originalDoc ?? {}) as Record<string, unknown>
  const siteId = siteIdOfWrite(row, stored)
  const selfId = typeof stored.id === 'string' ? stored.id : null
  const errors: { message: string; path: string }[] = []

  const connected = Boolean(
    (row.bizamiz as Record<string, unknown> | undefined)?.connected ??
      (stored.bizamiz as Record<string, unknown> | undefined)?.connected,
  )

  if (!connected) {
    const sale = validateSaleWindow({
      price: (row.price ?? stored.price) as number | undefined,
      saleEnd: (row.saleEnd ?? stored.saleEnd) as string | undefined,
      salePrice: (row.salePrice ?? stored.salePrice) as number | undefined,
      saleStart: (row.saleStart ?? stored.saleStart) as string | undefined,
    })
    if (sale !== true) errors.push({ message: sale, path: 'salePrice' })
  }

  const request = (row.bizamiz as Record<string, unknown> | undefined)?.request as
    | Record<string, unknown>
    | undefined
  if (request && Object.hasOwn(request, 'salePrice') && request.salePrice !== null && request.salePrice !== undefined) {
    const growthEnabled = Boolean((row.bizamiz as Record<string, unknown> | undefined)?.growthEnabled)
    if (!connected || !growthEnabled) {
      errors.push({
        message: 'درخواست قیمت فروش فقط برای محصول متصل به بیزامیز با امکان رشد ثبت می‌شود.',
        path: 'bizamiz.request.salePrice',
      })
    }
    if (!isNonNegativeInteger(request.salePrice)) {
      errors.push({
        message: 'قیمت فروش درخواستی باید عدد صحیح و غیرمنفی باشد.',
        path: 'bizamiz.request.salePrice',
      })
    }
  }

  const variations = Array.isArray(row.variations)
    ? (row.variations as Record<string, unknown>[])
    : null

  if (variations) {
    const keys = new Set<string>()
    const sourceIds = new Set<string>()
    const combinations: Record<string, unknown>[] = []

    if (variations.length > MAX_VARIATIONS) {
      errors.push({
        message: `بیشترین تعداد تنوع ${MAX_VARIATIONS} است.`,
        path: 'variations',
      })
    }

    variations.forEach((variation, index) => {
      const rawKey = typeof variation.key === 'string' ? variation.key.trim() : ''
      const sourceId =
        variation.sourceId === null || variation.sourceId === undefined
          ? ''
          : String(variation.sourceId).trim()
      const sku = typeof variation.sku === 'string' ? variation.sku.trim() : ''
      const attributeValues =
        variation.attributeValues && typeof variation.attributeValues === 'object' && !Array.isArray(variation.attributeValues)
          ? (variation.attributeValues as Record<string, unknown>)
          : null
      const derivedKey =
        attributeValues && Object.keys(attributeValues).length > 0
          ? variationKeyFor(
              Object.fromEntries(
                Object.entries(attributeValues).map(([key, value]) => [key, String(value ?? '')]),
              ),
            )
          : ''
      // Attribute identities win: a key derived from the combination survives an
      // attribute reorder, which a position-based fallback cannot.
      const key = rawKey || derivedKey || (sourceId ? `source-${sourceId}` : sku || `variation-${index + 1}`)
      variation.key = key

      if (keys.has(key.toLowerCase())) {
        errors.push({
          message: 'کلید هر تنوع باید در همین محصول یکتا باشد.',
          path: `variations.${index}.key`,
        })
      }
      keys.add(key.toLowerCase())

      if (sourceId) {
        if (sourceIds.has(sourceId)) {
          errors.push({
            message: 'شناسه مبدأ هر تنوع باید یکتا باشد.',
            path: `variations.${index}.sourceId`,
          })
        }
        sourceIds.add(sourceId)
      }

      if (attributeValues && Object.keys(attributeValues).length > 0) {
        const duplicateIndex = combinations.findIndex((existing) => sameCombination(existing, attributeValues))
        if (duplicateIndex >= 0) {
          errors.push({
            message: 'این ترکیب ویژگی‌ها یک تنوع دیگر دارد؛ تنوع تکراری مجاز نیست.',
            path: `variations.${index}.attributeValues`,
          })
        } else {
          combinations.push(attributeValues)
        }
      }

      if (variation.trackInventory === true) {
        const inventory = variation.inventory
        if (typeof inventory !== 'number' || !Number.isInteger(inventory) || inventory < 0) {
          errors.push({
            message: 'برای تنوعِ دارای ردیابی موجودی، موجودی عددیِ غیرمنفی لازم است.',
            path: `variations.${index}.inventory`,
          })
        }
        if (!isNonNegativeInteger(variation.reserved)) {
          errors.push({ message: 'موجودی رزروشده باید عدد صحیح غیرمنفی باشد.', path: `variations.${index}.reserved` })
        }
      }
      if (!isNonNegativeInteger(variation.lowStockThreshold)) {
        errors.push({
          message: 'آستانهٔ کمبود موجودی باید عدد صحیح غیرمنفی باشد.',
          path: `variations.${index}.lowStockThreshold`,
        })
      }

      if (!connected) {
        const variationSale = validateSaleWindow({
          price: variation.price as number | undefined,
          saleEnd: variation.saleEnd as string | undefined,
          salePrice: variation.salePrice as number | undefined,
          saleStart: variation.saleStart as string | undefined,
        })
        if (variationSale !== true) {
          errors.push({ message: variationSale, path: `variations.${index}.salePrice` })
        }
      }
    })

  } else {
    if (!isNonNegativeInteger(row.lowStockThreshold)) {
      errors.push({
        message: 'آستانهٔ کمبود موجودی باید عدد صحیح غیرمنفی باشد.',
        path: 'lowStockThreshold',
      })
    }
  }

  if (!connected && !isNonNegativeInteger(row.reserved)) {
    errors.push({ message: 'موجودی رزروشده باید عدد صحیح غیرمنفی باشد.', path: 'reserved' })
  }

  // A partial update may omit the field, but an explicit null/empty value clears it
  // when the editor removes the default variation. Do not revive the deleted key.
  const incomingDefault = row.defaultVariationKey
  const defaultKey = typeof incomingDefault === 'string'
    ? incomingDefault.trim()
    : incomingDefault === null
      ? ''
      : typeof stored.defaultVariationKey === 'string' ? stored.defaultVariationKey.trim() : ''
  if (defaultKey) {
    const effectiveVariations = variations ??
      (Array.isArray(stored.variations) ? (stored.variations as Record<string, unknown>[]) : [])
    const known = new Set(
      effectiveVariations.map((variation) =>
        (typeof variation.key === 'string' ? variation.key : '').trim().toLowerCase(),
      ),
    )
    if (!known.has(defaultKey.toLowerCase())) {
      errors.push({
        message: 'تنوع پیش‌فرض باید یکی از تنوع‌های همین محصول باشد.',
        path: 'defaultVariationKey',
      })
    }
  }

  const attributes = Array.isArray(row.attributes)
    ? (row.attributes as Record<string, unknown>[])
    : null

  if (attributes) {
    const attributeKeys = new Set<string>()
    attributes.forEach((attribute, index) => {
      const key = typeof attribute.key === 'string' ? attribute.key.trim().toLowerCase() : ''
      if (key) {
        if (attributeKeys.has(key)) {
          errors.push({
            message: 'کلید هر ویژگی باید در همین محصول یکتا باشد.',
            path: `attributes.${index}.key`,
          })
        }
        attributeKeys.add(key)
      }

      const options = Array.isArray(attribute.options)
        ? (attribute.options as Record<string, unknown>[])
        : []
      const seen = new Set<string>()

      for (const option of options) {
        const value = typeof option.value === 'string' ? option.value.trim().toLowerCase() : ''
        if (!value) continue
        if (seen.has(value)) {
          errors.push({
            message: 'گزینه‌های یک ویژگی نباید تکراری باشند.',
            path: `attributes.${index}.options`,
          })
          break
        }
        seen.add(value)
      }
    })
  }

  const effectiveAttributes = attributes ??
    (Array.isArray(stored.attributes) ? (stored.attributes as Record<string, unknown>[]) : [])
  const axes = new Map(
    variationAxes(effectiveAttributes as never).map((axis) => [
      axis.key.toLowerCase(),
      new Set(axis.options.map((option) => option.toLowerCase())),
    ]),
  )
  if (variations && axes.size > 0) {
    variations.forEach((variation, index) => {
      // An imported row carries its source identity and its own source vocabulary;
      // the import matrix, not this editor, is responsible for mapping it.
      if (typeof variation.sourceId === 'string' && variation.sourceId.trim()) return
      const values = variation.attributeValues
      if (!values || typeof values !== 'object' || Array.isArray(values)) return
      for (const [key, value] of Object.entries(values as Record<string, unknown>)) {
        const options = axes.get(key.toLowerCase())
        const text = localizedText(value)
        if (!options) {
          errors.push({
            message: `ویژگی «${key}» برای تنوع تعریف نشده است.`,
            path: `variations.${index}.attributeValues`,
          })
        } else if (text && !options.has(text.toLowerCase())) {
          errors.push({
            message: `گزینهٔ «${text}» در ویژگی «${key}» وجود ندارد.`,
            path: `variations.${index}.attributeValues`,
          })
        }
      }
    })
  }

  if (row.menuOrder !== undefined && row.menuOrder !== null && !Number.isSafeInteger(row.menuOrder)) {
    errors.push({ message: 'ترتیب منو باید عدد صحیح باشد.', path: 'menuOrder' })
  }

  if (Array.isArray(row.modifierGroups)) {
    const groupIds = new Set<string>()
    for (const [index, value] of row.modifierGroups.entries()) {
      if (!value || typeof value !== 'object' || Array.isArray(value)) {
        errors.push({ message: 'گروه افزودنی نامعتبر است.', path: `modifierGroups.${index}` })
        continue
      }
      const group = value as Record<string, unknown>
      const groupId = group?.sourceId
      if (!isMenuSourceId(groupId) || groupIds.has(groupId)) {
        errors.push({ message: 'شناسهٔ گروه افزودنی باید معتبر و در محصول یکتا باشد.', path: `modifierGroups.${index}.sourceId` })
      } else groupIds.add(groupId)
      const min = group.minSelections ?? 0
      const max = group.maxSelections ?? 1
      if (!Number.isSafeInteger(min) || !Number.isSafeInteger(max) || Number(min) < 0 || Number(max) < 1 || Number(max) > MAX_MENU_SELECTIONS || Number(min) > Number(max)) {
        errors.push({ message: 'کمترین و بیشترین انتخاب باید عدد صحیح و سازگار باشند.', path: `modifierGroups.${index}.minSelections` })
      }
      if (group.menuOrder !== undefined && group.menuOrder !== null && !Number.isSafeInteger(group.menuOrder)) {
        errors.push({ message: 'ترتیب گروه باید عدد صحیح باشد.', path: `modifierGroups.${index}.menuOrder` })
      }
      const optionIds = new Set<string>()
      const options = Array.isArray(group.options) ? group.options : []
      for (const [optionIndex, value] of options.entries()) {
        if (!value || typeof value !== 'object' || Array.isArray(value)) {
          errors.push({ message: 'گزینهٔ افزودنی نامعتبر است.', path: `modifierGroups.${index}.options.${optionIndex}` })
          continue
        }
        const option = value as Record<string, unknown>
        const optionId = option.sourceId
        if (!isMenuSourceId(optionId) || optionIds.has(optionId)) {
          errors.push({ message: 'شناسهٔ گزینه باید معتبر و در گروه یکتا باشد.', path: `modifierGroups.${index}.options.${optionIndex}.sourceId` })
        } else optionIds.add(optionId)
        if (option.menuOrder !== undefined && option.menuOrder !== null && !Number.isSafeInteger(option.menuOrder)) {
          errors.push({ message: 'ترتیب گزینه باید عدد صحیح باشد.', path: `modifierGroups.${index}.options.${optionIndex}.menuOrder` })
        }
      }
    }
  }

  const productType =
    (typeof row.productType === 'string' && row.productType) ||
    (typeof stored.productType === 'string' && stored.productType) ||
    'simple'
  const status = row._status ?? stored._status
  const effectiveVariations = variations ??
    (Array.isArray(stored.variations) ? (stored.variations as unknown[]) : [])

  if (productType === 'variable' && status === 'published') {
    const activeVariations = effectiveVariations.filter(
      (variation) => (variation as Record<string, unknown>).active !== false,
    )
    if (activeVariations.length === 0) {
      errors.push({
        message: 'محصول متغیرِ منتشرشده دست‌کم یک تنوع فعال می‌خواهد.',
        path: 'variations',
      })
    }
  }

  if (productType === 'external' && status === 'published') {
    const externalUrl = row.externalUrl ?? stored.externalUrl
    if (typeof externalUrl !== 'string' || !externalUrl.trim()) {
      errors.push({
        message: 'محصول خارجیِ منتشرشده نشانی مقصد می‌خواهد.',
        path: 'externalUrl',
      })
    }
  }

  if (errors.length) failField(collection, req, errors)
  if (!siteId) return data

  const checkOne = async (target: string, value: unknown, path: string): Promise<void> => {
    const targetId = idOf(value)
    if (!targetId) return
    const found = await findOnSite(req, target, targetId, siteId, { id: true })
    if (!found) {
      failField(collection, req, [
        { message: 'سند پیوندشده باید از همین سایت باشد.', path },
      ])
    }
  }
  const checkMany = async (target: string, value: unknown, path: string): Promise<void> => {
    if (!Array.isArray(value)) return
    for (const item of value) await checkOne(target, item, path)
  }

  // Media uploads (image, gallery and variation images) are deliberately not
  // re-checked here: the tenant-media-picker plugin validates every upload
  // relation against the destination site in `beforeChange`.
  const siteChanged = Boolean(originalDoc && siteId !== siteIdOfWrite(stored))
  const effectiveRelation = (key: string) =>
    Object.hasOwn(row, key) ? row[key] : siteChanged ? stored[key] : undefined
  await checkMany('taxonomy-terms', effectiveRelation('terms'), 'terms')
  await checkMany('products', effectiveRelation('upsells'), 'upsells')
  await checkMany('products', effectiveRelation('crossSells'), 'crossSells')

  const groupedProducts = effectiveRelation('groupedProducts')
  if (Array.isArray(groupedProducts)) {
    for (const value of groupedProducts) {
      const targetId = idOf(value)
      if (targetId && selfId && targetId === selfId) {
        failField(collection, req, [
          { message: 'محصول گروهی خودش را شامل نمی‌شود.', path: 'groupedProducts' },
        ])
      }
      await checkOne('products', value, 'groupedProducts')
    }
  }

  return data
}
