'use client'

import { Button, SelectInput, TextInput, toast, useAuth, useField, useForm, useFormFields } from '@payloadcms/ui'
import React, { useMemo, useState } from 'react'

import { userOwnsSite } from '@/lib/commerce-permissions'
import { formatNumber } from '@/lib/format'
import {
  allCombinations,
  MAX_VARIATIONS,
  missingCombinations,
  sameCombination,
} from '@/lib/product-commerce'

import { newVariationFields, readVariationAttributes, readVariationRows, variationFieldUpdates, type VariationRow } from './variationFormState'

/**
 * The one control panel over the variations array: generate, add, reorder,
 * default, bulk price/stock/enable.
 *
 * It is a form-state editor, not a second data model: every button rewrites the
 * native `variations` array the rest of Payload already validates and saves, so
 * there is one save button and one transaction. Controls are built from Payload's
 * own admin components (`Button`, `TextInput`, `SelectInput`) and the existing
 * admin classes — no new button style, no modal, no icon set.
 */

const parseInteger = (value: string): null | number => {
  const trimmed = value.trim()
  if (!/^\d+$/.test(trimmed)) return null
  const parsed = Number(trimmed)
  return Number.isSafeInteger(parsed) ? parsed : null
}

const priceLabel = (value: unknown): string =>
  typeof value === 'number' && Number.isSafeInteger(value) ? formatNumber(value, 'fa') : '—'

export const VariationWorkspace: React.FC<{ schemaPath?: string }> = ({ schemaPath }) => {
  const { user } = useAuth()
  const fields = useFormFields(([all]) => all)
  const { addFieldRow, dispatchFields, moveFieldRow, removeFieldRow, setModified } = useForm()
  const site = fields.site?.value
  const connected = Boolean(
    fields['bizamiz.connected']?.value ??
      (fields.bizamiz?.value as Record<string, unknown> | undefined)?.connected,
  )
  const productType = fields.productType?.value
  const productPrice = fields.price?.value as null | number | undefined
  const attributes = useMemo(() => readVariationAttributes(fields), [fields])

  const { setValue: setDefaultKey, value: defaultKey } = useField<string>({
    path: 'defaultVariationKey',
  })
  const { setValue: setAdjustmentReason } = useField<string>({ path: 'adjustmentReason' })

  const variations = useMemo(() => readVariationRows(fields), [fields])
  const canManage = userOwnsSite(user, site) && !connected
  const variationSchemaPath = schemaPath
    ? [...schemaPath.split('.').slice(0, -1), 'variations'].join('.')
    : 'products.variations'

  const [bulkPrice, setBulkPrice] = useState('')
  const [bulkPriceTarget, setBulkPriceTarget] = useState<'price' | 'salePrice'>('price')
  const [bulkStock, setBulkStock] = useState('')
  const [bulkReason, setBulkReason] = useState('')

  if (productType !== 'variable') return null

  if (connected) {
    return (
      <p className="bizamiz-muted">
        این محصول متغیر به بیزامیز متصل است؛ تنوع‌ها از کاتالوگ مرکزی می‌آیند و در بخش «اتصال بیزامیز» نمایش داده
        می‌شوند. ویرایش تنوع در اپلیکیشن مدیریت وب‌سایت بیزامیز انجام می‌شود.
      </p>
    )
  }

  const withinLimit = (count: number) => {
    if (count <= MAX_VARIATIONS) return true
    toast.error(`بیشترین تعداد تنوع ${formatNumber(MAX_VARIATIONS, 'fa')} است.`)
    return false
  }

  const append = (rows: VariationRow[], message: string) => {
    if (!withinLimit(variations.length + rows.length)) return
    rows.forEach((row, index) => {
      addFieldRow({
        path: 'variations',
        rowIndex: variations.length + index,
        schemaPath: variationSchemaPath,
        subFieldState: newVariationFields(row),
      })
    })
    toast.success(message)
  }

  const update = (changes: { index: number; values: Partial<VariationRow> }[], message: string) => {
    const updates = variationFieldUpdates(fields, changes)
    if (Object.keys(updates).length) {
      dispatchFields({ type: 'UPDATE_MANY', formState: updates })
      setModified(true)
    }
    toast.success(message)
  }

  const generate = (missingOnly: boolean) => {
    const result = missingOnly
      ? missingCombinations(attributes, variations)
      : allCombinations(attributes)

    if (result.overflow) {
      toast.error(`این ترکیب‌ها از سقف ${formatNumber(MAX_VARIATIONS, 'fa')} تنوع بیشتر می‌شوند.`)
      return
    }
    if (result.combinations.length === 0) {
      toast.info(
        attributes.some((attribute) => attribute.usedForVariation && (attribute.options?.length ?? 0) > 0)
          ? 'همهٔ ترکیب‌ها از قبل ساخته شده‌اند.'
          : 'هیچ ویژگی‌ای با گزینه برای ساخت تنوع تعریف نشده است.',
      )
      return
    }

    const basePrice =
      variations.find((variation) => typeof variation.price === 'number')?.price ??
      (typeof productPrice === 'number' ? productPrice : 0)
    const additions = result.combinations
      .filter((combination) =>
        missingOnly
          ? !variations.some((variation) => sameCombination(variation.attributeValues, combination.values))
          : true,
      )
      .map((combination) => ({
        active: true,
        attributeValues: combination.values,
        key: combination.key,
        label: Object.values(combination.values).join(' / '),
        price: basePrice,
        trackInventory: false,
      }))

    if (additions.length === 0) {
      toast.info('همهٔ ترکیب‌ها از قبل ساخته شده‌اند.')
      return
    }

    append(additions, `${formatNumber(additions.length, 'fa')} تنوع ساخته شد.`)
  }

  const addManual = () => {
    const basePrice =
      variations.find((variation) => typeof variation.price === 'number')?.price ??
      (typeof productPrice === 'number' ? productPrice : 0)
    append(
      [{
        active: true,
        attributeValues: {},
        key: `manual-${Date.now().toString(36)}`,
        label: '',
        price: basePrice,
        trackInventory: false,
      }],
      'تنوع تازه اضافه شد. ویژگی‌ها و قیمتش را پر کنید.',
    )
  }

  const move = (index: number, direction: -1 | 1) => {
    const target = index + direction
    if (target < 0 || target >= variations.length) return
    moveFieldRow({ path: 'variations', moveFromIndex: index, moveToIndex: target })
  }

  const applyBulkPrice = () => {
    const parsed = parseInteger(bulkPrice)
    if (parsed === null) {
      toast.error('قیمت باید عدد صحیح غیرمنفی باشد.')
      return
    }
    update(
      variations.map((_variation, index) => ({ index, values: { [bulkPriceTarget]: parsed } })),
      `قیمت ${bulkPriceTarget === 'price' ? 'عادی' : 'فروش ویژه'} همهٔ تنوع‌ها تنظیم شد.`,
    )
  }

  const applyBulkStock = () => {
    const parsed = parseInteger(bulkStock)
    if (parsed === null) {
      toast.error('موجودی باید عدد صحیح غیرمنفی باشد.')
      return
    }
    setAdjustmentReason(`تنظیم گروهی موجودی${bulkReason.trim() ? `: ${bulkReason.trim()}` : ''}`)
    update(
      variations.map((_variation, index) => ({ index, values: { inventory: parsed, trackInventory: true } })),
      'موجودی همهٔ تنوع‌ها تنظیم شد؛ با ذخیره در تاریخچه ثبت می‌شود.',
    )
  }

  const bulkToggle = (active: boolean) =>
    update(
      variations.map((_variation, index) => ({ index, values: { active } })),
      active ? 'همهٔ تنوع‌ها فعال شدند.' : 'همهٔ تنوع‌ها غیرفعال شدند.',
    )

  return (
    <div className="bizamiz-stack">
      {!canManage && (
        <p className="bizamiz-chip bizamiz-chip--warn">
          ساخت و تغییر تنوع‌ها، قیمت و موجودی در اختیار مالک سایت است؛ ویرایشگر فقط محتوا را تغییر می‌دهد.
        </p>
      )}

      {canManage && (
        <div className="bizamiz-actions">
          <Button buttonStyle="primary" onClick={() => generate(false)} size="small" type="button">
            ساخت همهٔ ترکیب‌ها
          </Button>
          <Button buttonStyle="secondary" onClick={() => generate(true)} size="small" type="button">
            ساخت فقط ترکیب‌های جاافتاده
          </Button>
          <Button buttonStyle="secondary" onClick={addManual} size="small" type="button">
            افزودن تنوع دستی
          </Button>
          <Button buttonStyle="subtle" onClick={() => bulkToggle(true)} size="small" type="button">
            فعال‌کردن همه
          </Button>
          <Button buttonStyle="subtle" onClick={() => bulkToggle(false)} size="small" type="button">
            غیرفعال‌کردن همه
          </Button>
        </div>
      )}

      {canManage && (
        <div className="theme-lanes">
          <div className="theme-card">
            <strong>قیمت گروهی</strong>
            <div className="theme-number">
              <span className="theme-number__label">مبلغ (واحد خرد)</span>
              <TextInput
                onChange={(event: React.ChangeEvent<HTMLInputElement>) => setBulkPrice(event.target.value)}
                path="variationWorkspaceBulkPrice"
                value={bulkPrice}
              />
            </div>
            <SelectInput
              name="bulkPriceTarget"
              onChange={(option) =>
                setBulkPriceTarget(((option as { value?: string })?.value as 'price' | 'salePrice') ?? 'price')
              }
              options={[
                { label: 'قیمت عادی', value: 'price' },
                { label: 'قیمت فروش ویژه', value: 'salePrice' },
              ]}
              path="variationWorkspaceBulkPriceTarget"
              value={bulkPriceTarget}
            />
            <Button buttonStyle="secondary" onClick={applyBulkPrice} size="small" type="button">
              اعمال روی همه
            </Button>
          </div>

          <div className="theme-card">
            <strong>موجودی گروهی</strong>
            <div className="theme-number">
              <span className="theme-number__label">موجودی</span>
              <TextInput
                onChange={(event: React.ChangeEvent<HTMLInputElement>) => setBulkStock(event.target.value)}
                path="variationWorkspaceBulkStock"
                value={bulkStock}
              />
            </div>
            <TextInput
              label="دلیل (برای تاریخچه)"
              onChange={(event: React.ChangeEvent<HTMLInputElement>) => setBulkReason(event.target.value)}
              path="variationWorkspaceBulkReason"
              value={bulkReason}
            />
            <Button buttonStyle="secondary" onClick={applyBulkStock} size="small" type="button">
              اعمال روی همه
            </Button>
          </div>
        </div>
      )}

      {variations.length === 0 ? (
        <p className="bizamiz-empty-note">
          هنوز تنوعی ساخته نشده است. از ویژگی‌های «استفاده در تنوع» ترکیب بسازید یا یک تنوع دستی اضافه کنید.
        </p>
      ) : (
        <div className="bizamiz-list">
          {variations.map((variation, index) => {
            const attributesText = Object.entries(variation.attributeValues ?? {})
              .map(([key, value]) => `${key}: ${String(value ?? '')}`)
              .join(' · ')
            return (
              <div className="bizamiz-list__row" key={String(variation.id ?? variation.key ?? index)}>
                <div className="bizamiz-list__main">
                  <span className="bizamiz-list__label">
                    {variation.label || variation.key || `تنوع ${formatNumber(index + 1, 'fa')}`}
                    {variation.active === false ? ' — غیرفعال' : ''}
                  </span>
                  <span className="bizamiz-list__hint">{attributesText || 'بدون ترکیب ویژگی'}</span>
                  <span className="bizamiz-list__hint">
                    قیمت {priceLabel(variation.price)}
                    {typeof variation.salePrice === 'number' ? ` · فروش ${priceLabel(variation.salePrice)}` : ''}
                    {variation.trackInventory
                      ? ` · موجودی ${priceLabel(variation.inventory)}`
                      : ' · موجودی شمرده نمی‌شود'}
                  </span>
                </div>
                {canManage && (
                  <div className="bizamiz-list__links">
                    <Button buttonStyle="none" disabled={index === 0} onClick={() => move(index, -1)} size="xsmall" type="button">
                      بالا
                    </Button>
                    <Button
                      buttonStyle="none"
                      disabled={index === variations.length - 1}
                      onClick={() => move(index, 1)}
                      size="xsmall"
                      type="button"
                    >
                      پایین
                    </Button>
                    <Button
                      buttonStyle={variation.key && variation.key === defaultKey ? 'pill' : 'none'}
                      disabled={!variation.key}
                      extraButtonProps={{ 'aria-pressed': Boolean(variation.key && variation.key === defaultKey) }}
                      onClick={() => variation.key && setDefaultKey(variation.key)}
                      size="xsmall"
                      type="button"
                    >
                      {variation.key && variation.key === defaultKey ? 'پیش‌فرض' : 'انتخاب پیش‌فرض'}
                    </Button>
                    <Button
                      buttonStyle="none"
                      onClick={() =>
                        update(
                          [{ index, values: { active: variation.active === false } }],
                          variation.active === false ? 'تنوع فعال شد.' : 'تنوع غیرفعال شد.',
                        )
                      }
                      size="xsmall"
                      type="button"
                    >
                      {variation.active === false ? 'فعال‌کردن' : 'غیرفعال‌کردن'}
                    </Button>
                    <Button
                      buttonStyle="error"
                      onClick={() => {
                        removeFieldRow({ path: 'variations', rowIndex: index })
                        if (variation.key && variation.key === defaultKey) setDefaultKey(null)
                        toast.success('تنوع از فرم حذف شد؛ با ذخیره اعمال می‌شود.')
                      }}
                      size="xsmall"
                      type="button"
                    >
                      حذف
                    </Button>
                  </div>
                )}
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}

export default VariationWorkspace
