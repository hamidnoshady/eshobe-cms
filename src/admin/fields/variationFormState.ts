import type { FormState } from 'payload'

import { getDataByPath } from 'payload/shared'

import type { ProductAttribute } from '@/lib/product-commerce'

export type VariationRow = {
  active?: boolean | null
  attributeValues?: null | Record<string, unknown>
  id?: string
  inventory?: null | number
  key?: null | string
  label?: null | string
  price?: null | number
  salePrice?: null | number
  trackInventory?: boolean | null
  [key: string]: unknown
}

const readRows = (fields: FormState, path: string): Record<string, unknown>[] => {
  const parent = fields[path]
  const data = getDataByPath(fields, path)
  const values = Array.isArray(data) ? data : Array.isArray(parent?.value) ? parent.value : []
  const rows = parent?.rows ?? []

  return Array.from({ length: Math.max(values.length, rows.length) }, (_, index) => {
    const value = values[index]
    const row = value && typeof value === 'object' && !Array.isArray(value) ? value : {}
    const id = row.id ?? rows[index]?.id
    return { ...row, ...(typeof id === 'string' ? { id } : {}) }
  })
}

/**
 * Payload stores an array's parent value as a row count (and marks it
 * `disableFormData`). The actual values live at `variations.<index>.<field>`;
 * use the same reader as `useForm().getDataByPath` so this and the native editor
 * stay in sync, including row additions and reorders.
 */
export const readVariationRows = (fields: FormState): VariationRow[] => readRows(fields, 'variations')

/** The generator and the per-row attribute picker read the same native attributes array. */
export const readVariationAttributes = (fields: FormState): ProductAttribute[] =>
  readRows(fields, 'attributes') as ProductAttribute[]

/** New rows are submitted through Payload's native ADD_ROW action. */
export const newVariationFields = (row: VariationRow): FormState =>
  Object.fromEntries(
    Object.entries(row)
      .filter(([key, value]) => key !== 'id' && value !== undefined)
      .map(([key, value]) => [key, { isModified: true, value }]),
  )

/** Patch only workspace-owned fields; never replace the parent count or erase native fields. */
export const variationFieldUpdates = (
  fields: FormState,
  changes: { index: number; values: Partial<VariationRow> }[],
): FormState => {
  const updates: FormState = {}
  for (const { index, values } of changes) {
    for (const [key, value] of Object.entries(values)) {
      if (key === 'id' || value === undefined) continue
      const path = `variations.${index}.${key}`
      if (fields[path]?.value !== value) {
        updates[path] = { ...fields[path], isModified: true, value }
      }
    }
  }
  return updates
}
