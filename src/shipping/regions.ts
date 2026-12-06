import { iranProvinces } from '@/lib/iran-regions'

/**
 * The two selects the owner sees. Province options are short; city options carry
 * the province name in the label because «مرکزی» alone is not a place, and the
 * same city name can exist in two provinces.
 */
export const provinceOptions = iranProvinces.map((province) => ({
  label: province.name,
  value: province.id,
}))

export const cityOptions = iranProvinces.flatMap((province) =>
  province.cities.map((city) => ({
    label: `${province.name} — ${city.name}`,
    value: city.id,
  })),
)
