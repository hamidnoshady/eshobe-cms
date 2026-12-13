/**
 * The commerce rules of a product, as pure functions.
 *
 * Every one of these runs on both sides of the boundary: the admin's variation
 * generator, the collection hooks that derive the stored columns, checkout, and
 * the tests. Keeping them here — free of Payload, React and SQL — is what stops
 * the editor's idea of "the missing combinations" and the server's idea of "an
 * effective price" from drifting.
 *
 * Prices are integer minor units of the site's currency (`src/lib/money.ts`).
 * Nothing here multiplies by 10 or divides by 100: the unit is the site's, and a
 * conversion belongs to the module that owns it.
 */

/** A product with more variants than this is a catalogue problem, not an editor. */
export const MAX_VARIATIONS = 500

/** Kept in the product row itself; older entries fall off the front. */
export const MAX_STOCK_ADJUSTMENTS = 100

export type BackorderPolicy = 'no' | 'notify' | 'yes'

export type StockStatus =
  | 'backorder'
  | 'in_stock'
  | 'low_stock'
  | 'not_tracked'
  | 'out_of_stock'
  | 'unknown'

export type ProductAttribute = {
  key?: null | string
  /** Localized in the admin; this reader takes the string or the default-locale value. */
  name?: unknown
  options?: null | { value?: unknown }[]
  usedForVariation?: boolean | null
}

export type ProductVariation = {
  active?: boolean | null
  attributeValues?: null | Record<string, unknown>
  key?: null | string
  price?: null | number
}

/** A localized field's value as the string a merchant would read. */
export const localizedText = (value: unknown): string => {
  if (typeof value === 'string') return value.trim()
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const record = value as Record<string, unknown>
    if (typeof record.fa === 'string' && record.fa.trim()) return record.fa.trim()
    for (const candidate of Object.values(record)) {
      if (typeof candidate === 'string' && candidate.trim()) return candidate.trim()
    }
  }

  return ''
}

const normalizedPair = (key: string, value: string): [string, string] => [
  key.trim().toLowerCase(),
  value.trim().toLowerCase(),
]

/**
 * The stable identity of one attribute combination.
 *
 * Attribute *order* is deliberately not part of it: sort the pairs by key, encode
 * both halves so `;`/`=` in a merchant's option text cannot make two different
 * combinations encode the same string, and the key survives both a reorder of the
 * attributes array and a reorder of its options. Renaming an option value is a new
 * combination, and gets a new key — an existing row keeps the key it was saved
 * with, which is what historical order lines point at.
 */
export const variationKeyFor = (values: Record<string, string>): string =>
  Object.entries(values)
    .filter(([key, value]) => key.trim() && String(value).trim())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(String(value).trim())}`)
    .join(';')

export type AttributeCombination = {
  key: string
  values: Record<string, string>
}

export type CombinationResult = {
  combinations: AttributeCombination[]
  /** True when the product would exceed `MAX_VARIATIONS`; the tail is not returned. */
  overflow: boolean
}

/** The attributes that actually form variation axes: a key, an option, and the flag. */
export const variationAxes = (attributes: ProductAttribute[]): { key: string; options: string[] }[] =>
  attributes.flatMap((attribute) => {
    if (!attribute || attribute.usedForVariation !== true) return []
    const key = typeof attribute.key === 'string' ? attribute.key.trim() : ''
    if (!key) return []
    const seen = new Set<string>()
    const options: string[] = []
    for (const option of attribute.options ?? []) {
      const value = localizedText(option?.value)
      if (!value) continue
      const normalized = value.toLowerCase()
      if (seen.has(normalized)) continue
      seen.add(normalized)
      options.push(value)
    }
    return options.length > 0 ? [{ key, options }] : []
  })

/** Every combination of the variation axes, in a stable order. */
export const allCombinations = (attributes: ProductAttribute[]): CombinationResult => {
  const axes = variationAxes(attributes)
  if (axes.length === 0) return { combinations: [], overflow: false }

  const total = axes.reduce((product, axis) => product * axis.options.length, 1)
  const overflow = total > MAX_VARIATIONS
  if (overflow) return { combinations: [], overflow: true }

  let combinations: Record<string, string>[] = [{}]
  for (const axis of axes) {
    combinations = combinations.flatMap((current) =>
      axis.options.map((option) => ({ ...current, [axis.key]: option })),
    )
  }

  return {
    combinations: combinations.map((values) => ({ key: variationKeyFor(values), values })),
    overflow: false,
  }
}

/** Two rows describe the same combination when their non-empty maps match exactly. */
export const sameCombination = (
  left: null | Record<string, unknown> | undefined,
  right: null | Record<string, unknown> | undefined,
): boolean => {
  const normalize = (value: null | Record<string, unknown> | undefined) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null
    const entries = Object.entries(value)
      .map(([key, entry]) => normalizedPair(key, typeof entry === 'string' ? entry : String(entry ?? '')))
      .filter(([key, entry]) => key && entry)
      .sort(([a], [b]) => a.localeCompare(b))
    return entries.length > 0 ? JSON.stringify(entries) : null
  }

  const a = normalize(left)
  return a !== null && a === normalize(right)
}

/** The combinations the product does not carry a row for yet. */
export const missingCombinations = (
  attributes: ProductAttribute[],
  variations: ProductVariation[],
): CombinationResult => {
  const result = allCombinations(attributes)
  if (result.overflow) return result

  return {
    combinations: result.combinations.filter(
      (combination) => !variations.some((variation) => sameCombination(variation.attributeValues, combination.values)),
    ),
    overflow: false,
  }
}

export type EffectivePrice = {
  discountAmount: number
  discountPercent: number
  effectivePrice: number
  saleActive: boolean
}

const safeMinor = (value: unknown): null | number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null

/**
 * The price a buyer is charged, and the discount a badge may show.
 *
 * A sale is active only when it is a *cheaper* price inside its window: a
 * `salePrice` equal to or above the regular price is not a discount, a start in
 * the future is not active yet, and an end that has passed is over. Legacy
 * `compareAtPrice` is deliberately not an input — it is a display value whose
 * meaning was never "a live sale".
 */
export const resolveEffectivePrice = ({
  now = new Date(),
  price,
  saleEnd,
  salePrice,
  saleStart,
}: {
  now?: Date
  price: null | number | undefined
  saleEnd?: null | string
  salePrice?: null | number
  saleStart?: null | string
}): EffectivePrice => {
  const regular = safeMinor(price)

  if (regular === null) {
    return { discountAmount: 0, discountPercent: 0, effectivePrice: 0, saleActive: false }
  }

  const sale = safeMinor(salePrice)
  if (sale === null || sale >= regular) {
    return { discountAmount: 0, discountPercent: 0, effectivePrice: regular, saleActive: false }
  }

  if (saleStart) {
    const start = new Date(saleStart)
    if (!Number.isNaN(start.getTime()) && now.getTime() < start.getTime()) {
      return { discountAmount: 0, discountPercent: 0, effectivePrice: regular, saleActive: false }
    }
  }

  if (saleEnd) {
    const end = new Date(saleEnd)
    if (!Number.isNaN(end.getTime()) && now.getTime() > end.getTime()) {
      return { discountAmount: 0, discountPercent: 0, effectivePrice: regular, saleActive: false }
    }
  }

  const discountAmount = regular - sale

  return {
    discountAmount,
    // Whole percent, rounded. Nothing computes a charge from this; it is a badge.
    discountPercent: regular > 0 ? Math.round((discountAmount / regular) * 100) : 0,
    effectivePrice: sale,
    saleActive: true,
  }
}

type Priced = {
  bizamiz?: null | {
    connected?: boolean | null
    priceProjection?: null | Record<string, unknown>
  }
  price?: null | number
  /** A variation's own projection (the platform writes one per sellable child). */
  priceProjection?: null | Record<string, unknown>
  saleEnd?: null | string
  salePrice?: null | number
  saleStart?: null | string
}

/**
 * The price to charge and display, whichever authority owns it.
 *
 * A connected product's projection wins when the platform has written one; a
 * standalone product's own sale window is computed here. Checkout, the storefront
 * and the admin's read hook all call this, so "the price the editor sees" and
 * "the price the buyer is charged" cannot be two different answers.
 */
export const effectivePriceOf = (
  product: Priced,
  variation?: null | Priced,
  now: Date = new Date(),
): EffectivePrice => {
  const projection =
    variation?.priceProjection ??
    (product.bizamiz?.connected ? product.bizamiz?.priceProjection : undefined)
  if (projection && typeof projection.effectivePrice === 'number') {
    return {
      discountAmount: Number(projection.discountAmount ?? 0),
      discountPercent: Number(projection.discountPercent ?? 0),
      effectivePrice: projection.effectivePrice,
      saleActive: projection.saleActive === true || Number(projection.discountAmount ?? 0) > 0,
    }
  }

  const source = variation ?? product
  return resolveEffectivePrice({
    now,
    price: source.price,
    saleEnd: source.saleEnd,
    salePrice: source.salePrice,
    saleStart: source.saleStart,
  })
}

/** Units a buyer may take right now: on hand minus what pending orders hold. */
export const availableStockOf = (inventory: unknown, reserved: unknown): null | number => {
  const onHand = safeMinor(inventory)
  if (onHand === null) return null
  const held = safeMinor(reserved) ?? 0

  return Math.max(0, onHand - held)
}

export const stockStatusOf = ({
  backorders,
  inventory,
  lowStockThreshold,
  reserved,
  trackInventory,
}: {
  backorders?: BackorderPolicy | null
  inventory: unknown
  lowStockThreshold?: null | number
  reserved: unknown
  trackInventory: boolean
}): StockStatus => {
  if (!trackInventory) return 'not_tracked'

  const available = availableStockOf(inventory, reserved)
  if (available === null) return 'unknown'

  if (available <= 0) return backorders && backorders !== 'no' ? 'backorder' : 'out_of_stock'

  const threshold = safeMinor(lowStockThreshold)
  if (threshold !== null && threshold > 0 && available <= threshold) return 'low_stock'

  return 'in_stock'
}

/** Sale-window validation shared by the collection hook and the editor's own checks. */
export const validateSaleWindow = ({
  price,
  saleEnd,
  salePrice,
  saleStart,
}: {
  price: null | number | undefined
  saleEnd?: null | string
  salePrice?: null | number
  saleStart?: null | string
}): string | true => {
  if (salePrice === null || salePrice === undefined) {
    return saleStart || saleEnd ? 'محدودهٔ فروش بدون قیمت فروش معنا ندارد.' : true
  }

  const sale = safeMinor(salePrice)
  if (sale === null) return 'قیمت فروش باید عدد صحیح و غیرمنفی باشد.'
  const regular = safeMinor(price)
  if (regular === null) return true
  if (sale >= regular) return 'قیمت فروش باید کمتر از قیمت عادی باشد.'

  if (saleStart) {
    const start = new Date(saleStart)
    if (Number.isNaN(start.getTime())) return 'زمان شروع فروش معتبر نیست.'
  }
  if (saleEnd) {
    const end = new Date(saleEnd)
    if (Number.isNaN(end.getTime())) return 'زمان پایان فروش معتبر نیست.'
    if (saleStart) {
      const start = new Date(saleStart)
      if (!Number.isNaN(start.getTime()) && end.getTime() <= start.getTime()) {
        return 'پایان فروش باید بعد از شروع آن باشد.'
      }
    }
  }

  return true
}
