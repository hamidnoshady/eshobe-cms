import rawRegions from '@/data/iran-regions.json'

/**
 * Canonical Iranian provinces and cities.
 *
 * Shipping availability is stored as *IDs*, never as free text. A method that serves
 * «تهران» has to match an order whose address says «تهران», including the half-dozen
 * spellings a buyer may type, and the only way to make that comparison reliable is to
 * make both sides choose from the same list.
 *
 * The source list is the province/city table the production WooCommerce store already
 * ships with (31 provinces, ۱٬۳۹۵ cities). IDs are stable and deliberately not the
 * Persian names: the name is a label that can be corrected, the ID is what the order
 * snapshot and the allowlist rows store forever. `code` is the short source code
 * (`TE`, `IS`, …) and `id` is its lower-case form; a city is `<province>-<n>`.
 *
 * There is no third-party dependency and no runtime lookup: the file is bundled, and
 * the two maps below are built once per process.
 */

export type IranCity = {
  id: string
  name: string
}

export type IranProvince = {
  id: string
  code: string
  name: string
  cities: IranCity[]
}

export const iranProvinces = rawRegions.provinces as IranProvince[]

const provinceById = new Map(iranProvinces.map((province) => [province.id, province]))
const cityById = new Map(
  iranProvinces.flatMap((province) =>
    province.cities.map((city) => [city.id, { city, province }] as const),
  ),
)

export const provinceForId = (id: unknown): IranProvince | null =>
  typeof id === 'string' ? (provinceById.get(id.trim().toLowerCase()) ?? null) : null

export const cityForId = (id: unknown): { city: IranCity; province: IranProvince } | null => {
  if (typeof id !== 'string') return null

  return cityById.get(id.trim().toLowerCase()) ?? null
}

/** A city id is only valid together with its own province. */
export const cityBelongsToProvince = (cityId: unknown, provinceId: unknown): boolean => {
  const found = cityForId(cityId)

  return Boolean(found && provinceForId(provinceId)?.id === found.province.id)
}

export const provinceLabel = (provinceId: unknown): null | string =>
  provinceForId(provinceId)?.name ?? null

export const cityLabel = (cityId: unknown): null | string => cityForId(cityId)?.city.name ?? null

/**
 * The public destination picker's data. Persian names are the base locale; the
 * province list is small enough to send whole, and a theme asks for it once per
 * render rather than embedding a copy that then drifts.
 */
export const publicIranRegions = (): {
  provinces: { id: string; name: string; cities: { id: string; name: string }[] }[]
} => ({
  provinces: iranProvinces.map((province) => ({
    cities: province.cities.map((city) => ({ id: city.id, name: city.name })),
    id: province.id,
    name: province.name,
  })),
})
