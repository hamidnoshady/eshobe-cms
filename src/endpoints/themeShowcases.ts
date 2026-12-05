import type { Endpoint, PayloadRequest } from 'payload'

import { isPlatformAdmin } from '@/access/platformAdmin'
import {
  advanceShowcase,
  archiveShowcase,
  ensureShowcaseForPackage,
  reconcileShowcase,
  rollbackShowcase,
} from '@/showcase/deploy'

import { json, param, readJsonBody, requireOperator } from './platformShared'

const showcaseId = (req: PayloadRequest): string => param(req, 'id')

const run = async (
  req: PayloadRequest,
  id: string,
  action: (req: PayloadRequest, id: string) => Promise<{ message?: string; ok: boolean } | void>,
): Promise<Response> => {
  if (!isPlatformAdmin(req.user)) {
    return json({ message: 'این عملیات فقط با نشست مدیر پلتفرم انجام می‌شود.', ok: false }, 403)
  }
  const result = await action(req, id)
  if (result && result.ok === false) return json(result, 409)
  return json({ message: 'در صف قرار گرفت.', ok: true })
}

/**
 * Collection endpoints on `theme-showcases` rather than top-level `/platform/*`
 * routes. The first path segment must be the collection slug or Payload dispatches
 * against that collection and never falls back; this is the same rule as
 * `/api/api-keys/issue`.
 */
export const ensureShowcaseEndpoint: Endpoint = {
  handler: async (req) => {
    const denied = await requireOperator(req)
    if (denied) return denied
    const { body, error } = await readJsonBody(req)
    if (error) return error
    const packageId = String(body?.packageId ?? '')
    if (!packageId) return json({ message: 'شناسهٔ پوسته ارسال نشده است.', ok: false }, 400)
    const id = await ensureShowcaseForPackage(req, packageId)
    if (!id) {
      return json(
        { message: 'این پوسته showcase.dataset ندارد؛ دموی خودکار ساخته نمی‌شود.', ok: false },
        409,
      )
    }
    const result = await reconcileShowcase(req, id)
    if (!result.ok) return json(result, 409)
    await advanceShowcase(req, id)
    return json({ id, message: 'آماده‌سازی دمو شروع شد.', ok: true })
  },
  method: 'post',
  path: '/ensure',
}

export const reconcileShowcaseEndpoint: Endpoint = {
  handler: async (req) => {
    const id = showcaseId(req)
    return run(req, id, async (request, showcase) => {
      const result = await reconcileShowcase(request, showcase, { force: true })
      if (result.ok) await advanceShowcase(request, showcase)
      return result
    })
  },
  method: 'post',
  path: '/:id/reconcile',
}

export const rollbackShowcaseEndpoint: Endpoint = {
  handler: async (req) => {
    const id = showcaseId(req)
    return run(req, id, async (request, showcase) => {
      const result = await rollbackShowcase(request, showcase)
      if (result.ok) await advanceShowcase(request, showcase)
      return result
    })
  },
  method: 'post',
  path: '/:id/rollback',
}

export const archiveShowcaseEndpoint: Endpoint = {
  handler: async (req) => {
    const id = showcaseId(req)
    return run(req, id, async (request, showcase) => {
      await archiveShowcase(request, showcase)
      return { ok: true }
    })
  },
  method: 'post',
  path: '/:id/archive',
}

export const themeShowcaseEndpoints: Endpoint[] = [
  ensureShowcaseEndpoint,
  reconcileShowcaseEndpoint,
  rollbackShowcaseEndpoint,
  archiveShowcaseEndpoint,
]
