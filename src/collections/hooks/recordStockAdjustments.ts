import type { CollectionBeforeChangeHook } from 'payload'

import type { User } from '@/payload-types'

import { MAX_STOCK_ADJUSTMENTS } from '@/lib/product-commerce'

/**
 * The request-scoped reason a system write gives for moving stock. `settleStock`
 * sets it around the product update; an admin edit falls back to `manual`, and a
 * platform sync to `sync`.
 */
export const STOCK_ADJUSTMENT_REASON_CONTEXT = 'stockAdjustmentReason'

type Adjustment = {
  actor?: null | string
  after?: null | number
  at?: null | string
  before?: null | number
  delta?: null | number
  note?: null | string
  reason?: null | string
  type?: null | string
}

const amountOf = (value: unknown): null | number =>
  typeof value === 'number' && Number.isSafeInteger(value) ? value : null

const textOf = (value: unknown): null | string =>
  typeof value === 'string' && value.trim() ? value.trim() : null

const appendAdjustment = (
  existing: unknown,
  entry: Adjustment,
): Adjustment[] => {
  const rows = Array.isArray(existing) ? (existing as Adjustment[]) : []
  return [...rows, entry].slice(-MAX_STOCK_ADJUSTMENTS)
}

/**
 * Stock history, written in the same transaction as the change that caused it.
 *
 * There is no separate "adjust stock" endpoint: the owner types the new count and
 * a reason in the product form, Payload saves both, and this hook appends the
 * delta with the actor. That is one transaction and one audit trail instead of a
 * second write path that can disagree with `inventory`.
 *
 * A POS-owned product is deliberately skipped — its count is a projection of a
 * ledger this deployment does not keep, so a history of the projections would be
 * a history of syncs, not of stock. `settleStock` supplies `order_paid`/`refund`
 * through the request context; a platform sync supplies `sync`.
 */
export const recordStockAdjustments: CollectionBeforeChangeHook = ({ data, operation, originalDoc, req }) => {
  if (operation !== 'update' || !data || !originalDoc) return data

  const row = data as Record<string, unknown>
  const stored = originalDoc as Record<string, unknown>
  const connected = Boolean(
    (row.bizamiz as Record<string, unknown> | undefined)?.connected ??
      (stored.bizamiz as Record<string, unknown> | undefined)?.connected,
  )
  const externallyOwned =
    connected ||
    stored.externalInventory === true ||
    row.externalInventory === true ||
    stored.menuSourceSystem === 'biza_miz' ||
    row.menuSourceSystem === 'biza_miz'

  if (externallyOwned) {
    row.adjustmentReason = null
    row.adjustmentNote = null
    return row
  }

  const user = req.user as null | User
  const contextReason = textOf(req.context?.[STOCK_ADJUSTMENT_REASON_CONTEXT])
  // The reason a person typed is the audit text; the *type* comes from who caused
  // the change, so a custom reason on a manual edit is not mislabelled "order".
  const reason = textOf(row.adjustmentReason) ?? contextReason ?? (user ? 'manual' : 'system')
  const note = textOf(row.adjustmentNote)
  const actor = user?.email ?? null
  const at = new Date().toISOString()
  const type =
    contextReason === 'order_paid' || contextReason === 'refund'
      ? 'order'
      : contextReason === 'sync'
        ? 'sync'
        : user
          ? 'manual'
          : 'system'

  const productBefore = amountOf(stored.inventory)
  const productAfter = amountOf(row.inventory)
  if (productAfter !== null && productBefore !== null && productAfter !== productBefore) {
    row.adjustments = appendAdjustment(row.adjustments ?? stored.adjustments, {
      actor,
      after: productAfter,
      at,
      before: productBefore,
      delta: productAfter - productBefore,
      note,
      reason,
      type,
    })
  }

  if (Array.isArray(row.variations)) {
    const storedRows = new Map<string, Record<string, unknown>>()
    for (const variation of Array.isArray(stored.variations)
      ? (stored.variations as Record<string, unknown>[])
      : []) {
      const id = String(variation.id ?? '')
      if (id) storedRows.set(id, variation)
    }

    row.variations = (row.variations as Record<string, unknown>[]).map((variation) => {
      const previous = storedRows.get(String(variation.id ?? ''))
      if (!previous) return variation

      const before = amountOf(previous.inventory)
      const after = amountOf(variation.inventory)
      if (before === null || after === null || before === after) {
        return { ...variation, adjustments: variation.adjustments ?? previous.adjustments }
      }

      return {
        ...variation,
        adjustments: appendAdjustment(variation.adjustments ?? previous.adjustments, {
          actor,
          after,
          at,
          before,
          delta: after - before,
          note,
          reason,
          type,
        }),
      }
    })
  }

  // Transient inputs: the audit row is the record, these two are not.
  row.adjustmentReason = null
  row.adjustmentNote = null

  return row
}
