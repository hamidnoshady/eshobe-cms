import type { CollectionBeforeChangeHook } from 'payload'

import { ValidationError } from 'payload'

import { isPostrateCityCode, isPostrateServiceCode } from '@/postrate/cities'

import { siteIdOfWrite } from './contentSameSite'

/**
 * Postrate is opt-in per site. An enabled row without a key would make every live-rate
 * method silently disappear from the storefront; refuse that save instead and point at
 * the field the owner has to fill.
 */
export const guardStorePostrate: CollectionBeforeChangeHook = async ({
  data,
  originalDoc,
  req,
}) => {
  const next = (data ?? {}) as Record<string, unknown>
  const stored = (originalDoc ?? {}) as Record<string, unknown>
  const siteId = siteIdOfWrite(next, stored)
  if (!siteId) return data

  const nextPostrate = (next.postrate ?? {}) as Record<string, unknown>
  const storedPostrate = (stored.postrate ?? {}) as Record<string, unknown>
  const enabled =
    typeof nextPostrate.enabled === 'boolean'
      ? nextPostrate.enabled
      : storedPostrate.enabled === true
  if (!enabled) return data

  const apiKey =
    typeof nextPostrate.apiKey === 'string' && nextPostrate.apiKey.trim()
      ? nextPostrate.apiKey.trim()
      : typeof storedPostrate.apiKey === 'string'
        ? storedPostrate.apiKey.trim()
        : ''
  const origin = nextPostrate.originCity ?? storedPostrate.originCity ?? 'tehran'
  const service = nextPostrate.service ?? storedPostrate.service ?? 'pishtaz'

  const errors: { message: string; path: string }[] = []
  if (!apiKey) {
    errors.push({
      message: 'برای فعال‌کردن پست‌ریت، کلید API دامنهٔ همین فروشگاه را وارد کنید.',
      path: 'postrate.apiKey',
    })
  }
  if (!isPostrateCityCode(origin)) {
    errors.push({ message: 'شهر مبدأ پست‌ریت معتبر نیست.', path: 'postrate.originCity' })
  }
  if (!isPostrateServiceCode(service)) {
    errors.push({ message: 'سرویس پست‌ریت معتبر نیست.', path: 'postrate.service' })
  }

  if (errors.length) {
    throw new ValidationError({
      collection: 'store',
      errors,
      req,
    })
  }

  return data
}
