import type { PayloadRequest } from 'payload'

import { isPostrateCityCode, isPostrateServiceCode } from './cities'
import type { PostrateSettings } from './client'

const DEFAULT_SETTINGS: PostrateSettings = {
  apiKey: '',
  defaultCartonSize: null,
  defaultWeightGrams: 500,
  enabled: false,
  originCity: 'tehran',
  service: 'pishtaz',
}

/**
 * The server-only view of a site's Postrate row.
 *
 * `overrideAccess: true` is deliberate: the API key field is field-access locked so the
 * public `/api/store` response cannot carry it, but the quote calculator has to read the
 * real value. Nothing in this function is exposed to a browser; callers project only the
 * carrier totals.
 */
export const postrateSettingsForSite = async (
  req: PayloadRequest,
  siteId: string,
): Promise<PostrateSettings> => {
  const { docs } = await req.payload.find({
    collection: 'store',
    depth: 0,
    limit: 1,
    overrideAccess: true,
    pagination: false,
    req,
    select: {
      postrate: {
        apiKey: true,
        defaultCartonSize: true,
        defaultWeightGrams: true,
        enabled: true,
        originCity: true,
        service: true,
      },
    },
    where: { site: { equals: siteId } },
  })

  const raw = (docs[0] as { postrate?: Record<string, unknown> } | undefined)?.postrate
  if (!raw) return DEFAULT_SETTINGS

  const key = typeof raw.apiKey === 'string' ? raw.apiKey.trim() : ''
  const origin = isPostrateCityCode(raw.originCity) ? raw.originCity : 'tehran'
  const service = isPostrateServiceCode(raw.service) ? raw.service : 'pishtaz'
  const carton =
    typeof raw.defaultCartonSize === 'number'
      ? raw.defaultCartonSize
      : typeof raw.defaultCartonSize === 'string'
        ? Number(raw.defaultCartonSize)
        : null
  const weight = Number(raw.defaultWeightGrams)

  return {
    apiKey: key,
    defaultCartonSize:
      Number.isSafeInteger(carton) && Number(carton) >= 1 && Number(carton) <= 9
        ? Number(carton)
        : null,
    defaultWeightGrams:
      Number.isSafeInteger(weight) && weight >= 1 && weight <= 30_000 ? weight : 500,
    enabled: raw.enabled === true && Boolean(key),
    originCity: origin,
    service,
  }
}
