import { toAsciiDigits } from '@/lib/digits'

/**
 * The old `products.weight` / `variations.weight` fields are free text from the Woo
 * import (usually Woo's own kg value). New products use `weightGrams`. This parser is
 * the bridge: it never guesses a unit when the text states one, and a bare number below
 * 100 is treated as kilograms because a 1.25 g parcel is not a thing a shop ships.
 */
export const parseWeightGrams = (value: unknown): null | number => {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    return Math.max(1, Math.round(value >= 100 ? value : value * 1000))
  }
  if (typeof value !== 'string' || !value.trim()) return null

  const text = toAsciiDigits(value).toLowerCase().replace(/[,\u066c\u060c]/g, '').trim()
  const match = text.match(/(\d+(?:\.\d+)?)/)
  if (!match) return null

  const number = Number(match[1])
  if (!Number.isFinite(number) || number <= 0) return null
  if (/kg|کیلو/.test(text)) return Math.round(number * 1000)
  if (/g|گرم/.test(text)) return Math.round(number)
  // Bare number: Woo's weight unit is normally kg; a large integer is probably grams.
  return Math.round(number >= 100 ? number : number * 1000)
}
