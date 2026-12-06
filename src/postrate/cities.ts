/**
 * The city codes Postrate's public calculator and API accept.
 *
 * Postrate is not a general Iranian address API: its own calculator offers these eight
 * destination/origin codes. A city outside this list cannot be priced by the carrier and
 * must fall back to another shipping method rather than pretending a neighbouring city's
 * rate is exact.
 */
export const POSTRATE_CITIES = [
  { code: 'tehran', iranCityIds: ['te-10'], label: 'تهران' },
  { code: 'isfahan', iranCityIds: ['is-6'], label: 'اصفهان' },
  { code: 'mashhad', iranCityIds: ['kv-39'], label: 'مشهد' },
  { code: 'shiraz', iranCityIds: ['fa-29'], label: 'شیراز' },
  { code: 'tabriz', iranCityIds: ['ae-14'], label: 'تبریز' },
  { code: 'karaj', iranCityIds: ['al-10'], label: 'کرج' },
  { code: 'rasht', iranCityIds: ['gi-15'], label: 'رشت' },
  { code: 'ahvaz', iranCityIds: ['kz-6'], label: 'اهواز' },
] as const

export type PostrateCityCode = (typeof POSTRATE_CITIES)[number]['code']

export const POSTRATE_SERVICES = [
  { code: 'pishtaz', label: 'پست پیشتاز' },
  { code: 'sefareshi', label: 'پست سفارشی' },
] as const

export type PostrateServiceCode = (typeof POSTRATE_SERVICES)[number]['code']

export const postrateCityOptions = POSTRATE_CITIES.map((city) => ({
  label: city.label,
  value: city.code,
}))

export const postrateServiceOptions = POSTRATE_SERVICES.map((service) => ({
  label: service.label,
  value: service.code,
}))

export const postrateCityForIranCityId = (
  cityId: unknown,
): (typeof POSTRATE_CITIES)[number] | null => {
  if (typeof cityId !== 'string') return null
  const normalized = cityId.trim().toLowerCase()

  return POSTRATE_CITIES.find((city) => (city.iranCityIds as readonly string[]).includes(normalized)) ?? null
}

export const isPostrateCityCode = (value: unknown): value is PostrateCityCode =>
  typeof value === 'string' && POSTRATE_CITIES.some((city) => city.code === value)

export const isPostrateServiceCode = (value: unknown): value is PostrateServiceCode =>
  typeof value === 'string' && POSTRATE_SERVICES.some((service) => service.code === value)
