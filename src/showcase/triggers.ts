import type { PayloadRequest } from 'payload'

import { idOf } from '@/lib/ids'

import { ensureShowcaseForPackage, reconcileShowcase } from './deploy'

/**
 * The two moments a showcase is allowed to change: a package registration/sync
 * (the manifest may have named a new dataset or commit) and an artifact becoming
 * `ready` (the immutable image a registry theme must run). Both converge on the same
 * idempotent `reconcileShowcase`; duplicate or out-of-order callbacks only re-read the
 * package and write the same desired state.
 */
export const onThemePackageChanged = async (args: {
  doc: Record<string, unknown>
  operation: string
  previousDoc?: Record<string, unknown>
  req: PayloadRequest
}): Promise<void> => {
  const { doc, operation, previousDoc, req } = args
  if (doc.status !== 'published') return
  const manifest = doc.manifest as { showcase?: { dataset?: string } } | undefined
  if (!manifest?.showcase?.dataset) return
  const id = String(doc.id ?? '')
  if (!id) return
  const changed =
    operation === 'create' ||
    previousDoc?.status !== doc.status ||
    JSON.stringify(previousDoc?.manifest ?? null) !== JSON.stringify(doc.manifest ?? null)
  if (!changed) return
  try {
    const showcaseId = await ensureShowcaseForPackage(req, id)
    if (showcaseId) await reconcileShowcase(req, showcaseId)
  } catch (error) {
    req.payload.logger.error({ err: error as Error, msg: `showcase: package ${id} trigger failed` })
  }
}

export const onThemeArtifactChanged = async (args: {
  doc: Record<string, unknown>
  previousDoc?: Record<string, unknown>
  req: PayloadRequest
}): Promise<void> => {
  const { doc, previousDoc, req } = args
  if (doc.status !== 'ready' || previousDoc?.status === 'ready') return
  const packageId = idOf(doc.themePackage)
  if (!packageId) return
  try {
    const showcaseId = await ensureShowcaseForPackage(req, packageId)
    if (showcaseId) await reconcileShowcase(req, showcaseId)
  } catch (error) {
    req.payload.logger.error({ err: error as Error, msg: `showcase: artifact trigger failed for ${packageId}` })
  }
}
