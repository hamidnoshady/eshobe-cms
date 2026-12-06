'use client'

import { useDocumentInfo, useFormFields } from '@payloadcms/ui'
import React, { useEffect, useMemo, useState } from 'react'

import { formatPrice } from '@/lib/format'
import type { CurrencyCode } from '@/lib/money'

type RegionCity = { id: string; name: string }
type RegionProvince = { cities: RegionCity[]; id: string; name: string }

type PreviewQuote = {
  freeShippingApplied: boolean
  freeShippingPolicy: 'always' | 'fixed' | 'threshold'
  freeShippingThreshold: null | number
  name: string
  packagingFee: number
  packagingWaived: boolean
  remainingToFree: null | number
  shippingFee: number
  total: number
}

type PreviewResult = {
  carrier?: null | {
    baseTariff?: number
    insuranceFee?: number
    service?: string
    totalPayableToman?: number
    vatTax?: number
    weightGrams?: number
    zonePersian?: null | string
  }
  currency?: string
  currencyMismatch?: boolean
  destination?: { cityName?: null | string; provinceName?: string }
  eligible?: boolean
  message?: string
  methodCurrency?: string
  mode?: 'draft' | 'saved'
  ok?: boolean
  quote?: null | PreviewQuote
  reasons?: string[]
  siteCurrency?: string
  source?: string
  subtotal?: number
}

const numberValue = (value: unknown, fallback = 0): number => {
  const parsed = typeof value === 'number' ? value : Number(value)

  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback
}

/**
 * A sample-location / sample-basket preview, inside the native Edit form.
 *
 * It sends the *current form values* to the authorized preview endpoint, which runs
 * the same calculator checkout uses. A saved row shows its published configuration; an
 * unsaved one shows the draft, labelled as such. Nothing here publishes, activates or
 * creates an order — the preview button is a read with a signed-in owner in front of it.
 */
export const ShippingMethodPreview: React.FC = () => {
  const { id } = useDocumentInfo()
  const fields = useFormFields(([all]) => all)
  const [regions, setRegions] = useState<RegionProvince[]>([])
  const [provinceId, setProvinceId] = useState('te')
  const [cityId, setCityId] = useState('te-10')
  const [subtotal, setSubtotal] = useState('2000000')
  const [weightGrams, setWeightGrams] = useState('500')
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<null | PreviewResult>(null)
  const [error, setError] = useState<null | string>(null)

  useEffect(() => {
    let cancelled = false
    fetch('/api/checkout/shipping-regions')
      .then((response) => (response.ok ? response.json() : null))
      .then((data: null | { provinces?: RegionProvince[] }) => {
        if (!cancelled && Array.isArray(data?.provinces)) setRegions(data.provinces)
      })
      .catch(() => undefined)

    return () => {
      cancelled = true
    }
  }, [])

  const province = useMemo(
    () => regions.find((row) => row.id === provinceId) ?? null,
    [provinceId, regions],
  )

  const effectiveCityId =
    province?.cities.some((city) => city.id === cityId)
      ? cityId
      : (province?.cities[0]?.id ?? '')

  const valueOf = (name: string): unknown => fields[name]?.value

  const run = async () => {
    setBusy(true)
    setError(null)
    setResult(null)

    const destinations = Array.isArray(valueOf('destinations'))
      ? (valueOf('destinations') as Record<string, unknown>[]).map((row) => ({
          cityId: row.cityId || undefined,
          provinceId: row.provinceId || undefined,
        }))
      : []

    const draft = {
      active: valueOf('active') === true,
      archived: valueOf('archived') === true,
      availabilityMode: valueOf('availabilityMode') || 'all',
      currency: valueOf('currency') || undefined,
      deliveryEstimate: valueOf('deliveryEstimate') || undefined,
      description: valueOf('description') || undefined,
      destinations,
      displayOrder: numberValue(valueOf('displayOrder')),
      freeShippingPolicy: valueOf('freeShippingPolicy') || 'fixed',
      freeShippingThreshold: valueOf('freeShippingThreshold') ?? undefined,
      name: valueOf('name') || 'روش ارسال',
      packagingFee: numberValue(valueOf('packagingFee')),
      postrateCartonSize: valueOf('postrateCartonSize') || undefined,
      postrateService: valueOf('postrateService') || undefined,
      rateSource: valueOf('rateSource') || 'fixed',
      shippingFee: numberValue(valueOf('shippingFee')),
      site: valueOf('site') || undefined,
      waivePackagingWhenFree: valueOf('waivePackagingWhenFree') === true,
    }

    try {
      const response = await fetch('/api/shipping-methods/preview', {
        body: JSON.stringify({
          draft,
          id: id || undefined,
          sample: {
            cityId: effectiveCityId,
            merchandiseSubtotal: numberValue(subtotal),
            provinceId,
            weightGrams: numberValue(weightGrams, 500),
          },
        }),
        credentials: 'include',
        headers: { 'content-type': 'application/json' },
        method: 'POST',
      })
      const data = (await response.json().catch(() => ({}))) as PreviewResult
      if (!response.ok) {
        setError(data.message || 'پیش‌نمایش انجام نشد.')
        return
      }
      setResult(data)
    } catch {
      setError('ارتباط با سرور برقرار نشد.')
    } finally {
      setBusy(false)
    }
  }

  const currency = (result?.currency || 'IRT') as CurrencyCode
  const quote = result?.quote
  const fieldStyle: React.CSSProperties = {
    background: 'var(--theme-elevation-0)',
    border: '1px solid var(--theme-elevation-200)',
    borderRadius: 6,
    fontFamily: 'inherit',
    fontSize: 13,
    padding: '7px 10px',
    width: '100%',
  }
  const labelStyle: React.CSSProperties = { fontSize: 12, fontWeight: 700, marginBlockEnd: 4 }

  return (
    <div
      style={{
        border: '1px solid var(--theme-elevation-200)',
        borderRadius: 10,
        marginBlockStart: 20,
        padding: '16px',
      }}
    >
      <h3 style={{ fontSize: 15, margin: '0 0 4px' }}>پیش‌نمایش با مقصد و سبد نمونه</h3>
      <p style={{ color: 'var(--theme-elevation-600)', fontSize: 12, margin: '0 0 14px', lineHeight: 1.8 }}>
        همین محاسبه‌ای که در خرید اجرا می‌شود. پیش‌نمایش هیچ سفارشی نمی‌سازد و هیچ روشی را فعال نمی‌کند.
      </p>

      <div style={{ display: 'grid', gap: 10, gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))' }}>
        <label>
          <div style={labelStyle}>استان نمونه</div>
          <select
            onChange={(event) => setProvinceId(event.target.value)}
            style={fieldStyle}
            value={provinceId}
          >
            {regions.map((row) => (
              <option key={row.id} value={row.id}>
                {row.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          <div style={labelStyle}>شهر نمونه</div>
          <select
            onChange={(event) => setCityId(event.target.value)}
            style={fieldStyle}
            value={effectiveCityId}
          >
            {(province?.cities ?? []).map((row) => (
              <option key={row.id} value={row.id}>
                {row.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          <div style={labelStyle}>جمع کالاها (واحد خرد)</div>
          <input
            inputMode="numeric"
            onChange={(event) => setSubtotal(event.target.value)}
            style={fieldStyle}
            value={subtotal}
          />
        </label>
        <label>
          <div style={labelStyle}>وزن نمونه (گرم)</div>
          <input
            inputMode="numeric"
            onChange={(event) => setWeightGrams(event.target.value)}
            style={fieldStyle}
            value={weightGrams}
          />
        </label>
      </div>

      <button
        disabled={busy}
        onClick={run}
        style={{
          background: 'var(--theme-elevation-800)',
          border: 0,
          borderRadius: 6,
          color: 'var(--theme-elevation-0)',
          cursor: busy ? 'wait' : 'pointer',
          fontFamily: 'inherit',
          fontSize: 13,
          fontWeight: 700,
          marginBlockStart: 12,
          padding: '9px 16px',
        }}
        type="button"
      >
        {busy ? 'در حال محاسبه…' : 'محاسبهٔ پیش‌نمایش'}
      </button>

      {error && (
        <p style={{ color: 'var(--theme-error-500)', fontSize: 13, marginBlockStart: 12 }}>{error}</p>
      )}

      {result && (
        <div style={{ marginBlockStart: 14 }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
            <span
              style={{
                background: result.eligible ? 'var(--theme-success-100)' : 'var(--theme-elevation-100)',
                borderRadius: 999,
                fontSize: 12,
                fontWeight: 700,
                padding: '3px 10px',
              }}
            >
              {result.eligible ? 'در خرید نمایش داده می‌شود' : 'در این حالت نمایش داده نمی‌شود'}
            </span>
            <span style={{ color: 'var(--theme-elevation-600)', fontSize: 12 }}>
              {result.mode === 'draft' ? 'مقادیر ذخیره‌نشدهٔ فرم' : 'پیکربندی ذخیره‌شده'}
            </span>
            {result.destination?.provinceName && (
              <span style={{ color: 'var(--theme-elevation-600)', fontSize: 12 }}>
                {result.destination.provinceName}
                {result.destination.cityName ? ` — ${result.destination.cityName}` : ''}
              </span>
            )}
          </div>

          {quote && (
            <table style={{ borderCollapse: 'collapse', fontSize: 13, marginBlockStart: 12, width: '100%' }}>
              <tbody>
                <tr>
                  <td style={{ borderBlockEnd: '1px solid var(--theme-elevation-100)', padding: '6px 0' }}>
                    هزینهٔ ارسال
                  </td>
                  <td style={{ borderBlockEnd: '1px solid var(--theme-elevation-100)', padding: '6px 0', textAlign: 'end' }}>
                    {quote.shippingFee === 0
                      ? 'ارسال رایگان'
                      : formatPrice(quote.shippingFee, currency, 'fa')}
                  </td>
                </tr>
                <tr>
                  <td style={{ borderBlockEnd: '1px solid var(--theme-elevation-100)', padding: '6px 0' }}>
                    هزینهٔ بسته‌بندی
                  </td>
                  <td style={{ borderBlockEnd: '1px solid var(--theme-elevation-100)', padding: '6px 0', textAlign: 'end' }}>
                    {quote.packagingWaived
                      ? 'رایگان (بخشیده شد)'
                      : formatPrice(quote.packagingFee, currency, 'fa')}
                  </td>
                </tr>
                <tr>
                  <td style={{ padding: '6px 0', fontWeight: 700 }}>جمع ارسال و بسته‌بندی</td>
                  <td style={{ padding: '6px 0', fontWeight: 700, textAlign: 'end' }}>
                    {quote.total === 0 ? 'ارسال و بسته‌بندی رایگان' : formatPrice(quote.total, currency, 'fa')}
                  </td>
                </tr>
                {quote.freeShippingPolicy === 'threshold' && (
                  <tr>
                    <td colSpan={2} style={{ color: 'var(--theme-elevation-600)', padding: '6px 0', fontSize: 12 }}>
                      {quote.remainingToFree === 0
                        ? 'آستانهٔ ارسال رایگان رد شده است.'
                        : `تا ارسال رایگان: ${formatPrice(quote.remainingToFree ?? 0, currency, 'fa')}`}
                      {quote.freeShippingThreshold !== null
                        ? ` — آستانه: ${formatPrice(quote.freeShippingThreshold, currency, 'fa')}`
                        : ''}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          )}

          {result.carrier && (
            <div
              style={{
                background: 'var(--theme-elevation-50)',
                borderRadius: 8,
                fontSize: 12,
                lineHeight: 1.9,
                marginBlockStart: 12,
                padding: '10px 12px',
              }}
            >
              <div style={{ fontWeight: 700, marginBlockEnd: 4 }}>ریز نرخ پست‌ریت</div>
              <div>پهنه: {result.carrier.zonePersian || '—'} · سرویس: {result.carrier.service}</div>
              <div>تعرفهٔ پایه: {formatPrice(result.carrier.baseTariff ?? 0, currency, 'fa')}</div>
              <div>بیمه: {formatPrice(result.carrier.insuranceFee ?? 0, currency, 'fa')}</div>
              <div>مالیات: {formatPrice(result.carrier.vatTax ?? 0, currency, 'fa')}</div>
              <div>وزن محاسبه‌شده: {result.carrier.weightGrams ?? 0} گرم</div>
            </div>
          )}

          {result.currencyMismatch && (
            <p style={{ color: 'var(--theme-warning-600)', fontSize: 12, marginBlockStart: 8 }}>
              واحد پول روش ({result.methodCurrency}) با واحد پول فروشگاه ({result.siteCurrency}) یکی نیست.
            </p>
          )}

          {Array.isArray(result.reasons) && result.reasons.length > 0 && (
            <ul style={{ color: 'var(--theme-elevation-700)', fontSize: 12, lineHeight: 1.9, margin: '10px 0 0', paddingInlineStart: 18 }}>
              {result.reasons.map((reason) => (
                <li key={reason}>{reason}</li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  )
}

export default ShippingMethodPreview
