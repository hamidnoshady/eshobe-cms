'use client'

import React, { useEffect, useMemo, useState } from 'react'

import type { CurrencyCode } from '@/lib/money'

import { formatPrice } from '@/lib/format'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { cn } from '@/utilities/ui'

type RegionCity = { id: string; name: string }
type RegionProvince = { cities: RegionCity[]; id: string; name: string }

type QuoteMethod = {
  deliveryEstimate: null | string
  description: null | string
  freeShippingApplied: boolean
  freeShippingThreshold: null | number
  id: string
  name: string
  packagingFee: number
  packagingWaived: boolean
  quoteReference: string
  remainingToFree: null | number
  shippingFee: number
  total: number
}

export type ShippingSelection = {
  address1: string
  cityId: string
  cityName: string
  methodId: string
  methodName: string
  packagingFee: number
  provinceId: string
  provinceName: string
  quoteReference: string
  shippingFee: number
  total: number
}

type Props = {
  currency: CurrencyCode
  items: { product: string; quantity: number; variation?: string }[]
  locale: string
  onChange: (selection: null | ShippingSelection) => void
  /** Bumped by the parent after a stale-quote refusal to force a fresh quote. */
  refreshToken?: number
}

/**
 * The built-in buy-now form's shipping section.
 *
 * Same contract as the maintained retail theme: ask the CMS for a quote whenever the
 * basket or destination changes, keep the buyer's choice while it is still valid at
 * the same amounts, and never compute a price here. The quote's reference is what the
 * checkout will compare against; the numbers on screen are for the buyer, not for the
 * server.
 */
export const ShippingPicker: React.FC<Props> = ({ currency, items, locale, onChange, refreshToken = 0 }) => {
  const isEn = locale !== 'fa'
  const [regions, setRegions] = useState<RegionProvince[]>([])
  const [provinceId, setProvinceId] = useState('')
  const [cityId, setCityId] = useState('')
  const [address1, setAddress1] = useState('')
  const [methods, setMethods] = useState<QuoteMethod[]>([])
  const [message, setMessage] = useState<null | string>(null)
  const [selectedId, setSelectedId] = useState<null | string>(null)
  const [loading, setLoading] = useState(false)
  const itemsKey = useMemo(() => JSON.stringify(items), [items])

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

  const province = regions.find((row) => row.id === provinceId) ?? null
  const city = province?.cities.find((row) => row.id === cityId) ?? null

  useEffect(() => {
    if (!provinceId) return

    let cancelled = false
    const timer = setTimeout(() => {
      setLoading(true)
      fetch('/api/checkout/shipping-quote', {
        body: JSON.stringify({
          cityId: cityId || undefined,
          items,
          locale,
          provinceId,
        }),
        headers: { 'content-type': 'application/json' },
        method: 'POST',
      })
        .then(async (response) => ({
          data: (await response.json().catch(() => ({}))) as Record<string, unknown>,
          ok: response.ok,
        }))
        .then(({ data, ok }) => {
          if (cancelled) return
          const nextMethods = Array.isArray(data.methods)
            ? (data.methods as QuoteMethod[])
            : []
          setMethods(nextMethods)
          setMessage(
            typeof data.message === 'string'
              ? data.message
              : ok
                ? null
                : 'استعلام ارسال انجام نشد.',
          )
          setSelectedId((previous) => {
            const previousRow = nextMethods.find((row) => row.id === previous)
            return previousRow ? previous : (nextMethods[0]?.id ?? null)
          })
        })
        .catch(() => {
          if (!cancelled) {
            setMethods([])
            setMessage('ارتباط با سرور برقرار نشد.')
          }
        })
        .finally(() => {
          if (!cancelled) setLoading(false)
        })
    }, 250)

    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [cityId, items, itemsKey, locale, onChange, provinceId, refreshToken])

  const selected = methods.find((method) => method.id === selectedId) ?? null

  useEffect(() => {
    if (!selected || !province) {
      onChange(null)
      return
    }
    onChange({
      address1: address1.trim(),
      cityId: selected ? cityId : '',
      cityName: city?.name ?? '',
      methodId: selected.id,
      methodName: selected.name,
      packagingFee: selected.packagingFee,
      provinceId,
      provinceName: province.name,
      quoteReference: selected.quoteReference,
      shippingFee: selected.shippingFee,
      total: selected.total,
    })
  }, [address1, city?.name, cityId, onChange, province, selected])

  const shippingLabel =
    selected === null
      ? null
      : selected.shippingFee === 0
        ? isEn
          ? 'Free shipping'
          : 'ارسال رایگان'
        : formatPrice(selected.shippingFee, currency, locale)

  return (
    <fieldset className="space-y-3 rounded-md border border-border p-4">
      <legend className="px-1 text-sm font-medium">
        {isEn ? 'Delivery' : 'روش ارسال'}
      </legend>

      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1">
          <Label htmlFor="shipping-province">{isEn ? 'Province' : 'استان'}</Label>
          <select
            className="h-9 w-full rounded-md border border-input bg-transparent px-3 text-sm"
            id="shipping-province"
            onChange={(event) => {
              setProvinceId(event.target.value)
              setCityId('')
              setMethods([])
              setSelectedId(null)
              onChange(null)
            }}
            value={provinceId}
          >
            <option value="">{isEn ? 'Select a province' : 'انتخاب استان'}</option>
            {regions.map((row) => (
              <option key={row.id} value={row.id}>
                {row.name}
              </option>
            ))}
          </select>
        </div>

        <div className="space-y-1">
          <Label htmlFor="shipping-city">{isEn ? 'City' : 'شهر'}</Label>
          <select
            className="h-9 w-full rounded-md border border-input bg-transparent px-3 text-sm disabled:opacity-50"
            disabled={!province}
            id="shipping-city"
            onChange={(event) => setCityId(event.target.value)}
            value={cityId}
          >
            <option value="">{isEn ? 'Select a city' : 'انتخاب شهر'}</option>
            {(province?.cities ?? []).map((row) => (
              <option key={row.id} value={row.id}>
                {row.name}
              </option>
            ))}
          </select>
        </div>
      </div>

      <div className="space-y-1">
        <Label htmlFor="shipping-address">{isEn ? 'Delivery address' : 'نشانی تحویل'}</Label>
        <Input
          id="shipping-address"
          onChange={(event) => setAddress1(event.target.value)}
          placeholder={isEn ? 'Street, number, unit…' : 'خیابان، پلاک، واحد…'}
          value={address1}
        />
      </div>

      {!provinceId && (
        <p className="text-xs text-muted-foreground">
          {isEn
            ? 'Choose a province and city to see delivery methods.'
            : 'برای دیدن روش‌های ارسال، استان و شهر مقصد را انتخاب کنید.'}
        </p>
      )}

      {provinceId && loading && (
        <p className="text-xs text-muted-foreground">
          {isEn ? 'Checking delivery options…' : 'در حال بررسی روش‌های ارسال…'}
        </p>
      )}

      {methods.length > 0 && (
        <div className="space-y-2">
          {methods.map((method) => {
            const checked = method.id === selectedId
            return (
              <label
                className={cn(
                  'flex cursor-pointer items-start gap-3 rounded-md border p-3 text-sm',
                  checked ? 'border-primary bg-primary/5' : 'border-border hover:bg-muted/50',
                )}
                key={method.id}
              >
                <input
                  checked={checked}
                  className="mt-1 size-4 shrink-0"
                  name="shippingMethod"
                  onChange={() => setSelectedId(method.id)}
                  type="radio"
                  value={method.id}
                />
                <span className="min-w-0 flex-1">
                  <span className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-medium">{method.name}</span>
                    <span className="font-medium">
                      {method.shippingFee === 0
                        ? isEn
                          ? 'Free shipping'
                          : 'ارسال رایگان'
                        : formatPrice(method.shippingFee, currency, locale)}
                    </span>
                  </span>
                  {method.deliveryEstimate && (
                    <span className="mt-0.5 block text-xs text-muted-foreground">
                      {method.deliveryEstimate}
                    </span>
                  )}
                  {method.packagingFee > 0 && (
                    <span className="mt-0.5 block text-xs text-muted-foreground">
                      {isEn ? 'Packaging' : 'بسته‌بندی'}:{' '}
                      {formatPrice(method.packagingFee, currency, locale)}
                    </span>
                  )}
                  {method.packagingWaived && (
                    <span className="mt-0.5 block text-xs text-muted-foreground">
                      {isEn ? 'Packaging waived' : 'بسته‌بندی رایگان'}
                    </span>
                  )}
                </span>
              </label>
            )
          })}
        </div>
      )}

      {provinceId && !loading && methods.length === 0 && (
        <p className="text-xs text-muted-foreground">
          {message ||
            (isEn
              ? 'No delivery method serves this destination.'
              : 'برای این مقصد روش ارسال فعالی تعریف نشده است.')}
        </p>
      )}

      {selected && (
        <div className="space-y-1 border-t border-border pt-3 text-sm">
          <div className="flex justify-between gap-2">
            <span className="text-muted-foreground">{isEn ? 'Shipping' : 'ارسال'}</span>
            <span>{shippingLabel}</span>
          </div>
          <div className="flex justify-between gap-2">
            <span className="text-muted-foreground">{isEn ? 'Packaging' : 'بسته‌بندی'}</span>
            <span>
              {selected.packagingWaived
                ? isEn
                  ? 'Free'
                  : 'رایگان'
                : formatPrice(selected.packagingFee, currency, locale)}
            </span>
          </div>
        </div>
      )}
    </fieldset>
  )
}
