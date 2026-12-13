'use client'

import { Button, TextInput, useAuth, useField, useFormFields } from '@payloadcms/ui'
import React from 'react'

import { userOwnsSite } from '@/lib/commerce-permissions'
import { formatDate, formatNumber } from '@/lib/format'

/**
 * The Bizamiz section of a product: what is mapped, who owns which number, how
 * the last sync went, and — for a connected product with Growth — the one
 * control the CMS may offer, a sale-price *request*.
 *
 * The dashboard is read-only because everything here is a projection written by
 * the platform's own sync. A CMS form that could type into `effectivePrice`
 * would be the competing sale-price writer the brief forbids, so the projection
 * fields are service-written at the field level and this panel only displays
 * them. The request is a proposal; Growth remains the authority.
 */

type Loose = Record<string, unknown>

const SYNC_LABELS: Record<string, string> = {
  synced: 'همگام',
  pending: 'در انتظار',
  syncing: 'در حال همگام‌سازی',
  failed: 'ناموفق',
  conflict: 'تعارض',
  disconnected: 'قطع',
}

const PRICE_SOURCE_LABELS: Record<string, string> = {
  accounting: 'حسابداری — قیمت پایه',
  growth: 'رشد — فروش ویژه',
  cms: 'همین سایت',
}

const INVENTORY_SOURCE_LABELS: Record<string, string> = {
  bizamiz: 'انبار بیزامیز',
  cms: 'همین سایت',
}

const text = (value: unknown): string => (typeof value === 'string' ? value : '')

const money = (value: unknown): string =>
  typeof value === 'number' && Number.isSafeInteger(value)
    ? `${formatNumber(value, 'fa')} (واحد خرد)`
    : '—'

export const BizamizConnectionPanel: React.FC = () => {
  const { user } = useAuth()
  const fields = useFormFields(([all]) => all)
  const canRequest = userOwnsSite(user, fields.site?.value)
  const nested = (fields.bizamiz?.value ?? {}) as Loose
  const pick = (key: string): unknown => fields[`bizamiz.${key}`]?.value ?? nested[key]

  const connected = Boolean(pick('connected'))
  const growthEnabled = Boolean(pick('growthEnabled'))
  const inventoryEnabled = Boolean(pick('inventoryEnabled'))
  const priceProjection = (pick('priceProjection') ?? {}) as Loose
  const inventoryProjection = (pick('inventoryProjection') ?? {}) as Loose
  const promotions = Array.isArray(pick('activePromotions')) ? (pick('activePromotions') as Loose[]) : []

  const requestGroup = ((pick('request') as Loose | undefined) ?? {}) as Loose
  const requestSalePrice = fields['bizamiz.request.salePrice']?.value ?? requestGroup.salePrice
  const requestedAt = fields['bizamiz.request.requestedAt']?.value ?? requestGroup.requestedAt
  const requestedBy = fields['bizamiz.request.requestedBy']?.value ?? requestGroup.requestedBy

  const { setValue: setRequestPrice } = useField<null | number>({
    path: 'bizamiz.request.salePrice',
  })
  const { setValue: setRequestNote } = useField<string>({ path: 'bizamiz.request.note' })

  if (!connected) {
    return (
      <div className="bizamiz-stack">
        <p className="bizamiz-chip">محصول مستقل — متصل به بیزامیز نیست</p>
        <p className="bizamiz-muted">
          قیمت، فروش ویژه و موجودی این محصول در همین سایت مدیریت می‌شود و هیچ عددی به بیزامیز فرستاده نمی‌شود. اتصال
          محصول در اپلیکیشن «مدیریت وب‌سایت» بیزامیز برقرار می‌شود؛ پس از اتصال، بخش قیمت و موجودی به تصویر سامانهٔ
          مبدأ تبدیل می‌شود.
        </p>
      </div>
    )
  }

  return (
    <div className="bizamiz-stack">
      <div className="bizamiz-hero__meta">
        <span className="bizamiz-chip bizamiz-chip--ok">متصل به بیزامیز</span>
        <span className="bizamiz-chip">
          منبع قیمت: {PRICE_SOURCE_LABELS[text(pick('priceSource'))] ?? '—'}
        </span>
        <span className="bizamiz-chip">
          منبع موجودی: {INVENTORY_SOURCE_LABELS[text(pick('inventorySource'))] ?? '—'}
        </span>
        <span className={`bizamiz-chip${text(pick('syncStatus')) === 'failed' ? ' bizamiz-chip--warn' : ''}`}>
          همگام‌سازی: {SYNC_LABELS[text(pick('syncStatus'))] ?? '—'}
        </span>
      </div>

      <dl className="theme-facts">
        <dt>شناسهٔ محصول در بیزامیز</dt>
        <dd>{text(pick('productId')) || '—'}</dd>
        <dt>آخرین همگام‌سازی موفق</dt>
        <dd>{formatDate(pick('lastSyncedAt') as string | undefined, 'fa') || '—'}</dd>
        <dt>خطای همگام‌سازی</dt>
        <dd>{text(pick('syncError')) || '—'}</dd>
        <dt>قیمت عادی (مبدأ)</dt>
        <dd>{money(priceProjection.regularPrice)}</dd>
        <dt>قیمت فروش ویژه (مبدأ)</dt>
        <dd>{money(priceProjection.salePrice)}</dd>
        <dt>قیمت مؤثر (مبدأ)</dt>
        <dd>{money(priceProjection.effectivePrice)}</dd>
        <dt>تخفیف</dt>
        <dd>
          {typeof priceProjection.discountAmount === 'number'
            ? `${money(priceProjection.discountAmount)} — ${formatNumber(Number(priceProjection.discountPercent ?? 0), 'fa')}٪`
            : '—'}
        </dd>
        <dt>موجودی (مبدأ)</dt>
        <dd>{money(inventoryProjection.quantity)}</dd>
        <dt>رزروشده (مبدأ)</dt>
        <dd>{money(inventoryProjection.reserved)}</dd>
        <dt>قابل فروش (مبدأ)</dt>
        <dd>{money(inventoryProjection.available)}</dd>
        <dt>محل موجودی</dt>
        <dd>{text(inventoryProjection.locationLabel) || '—'}</dd>
        <dt>فروش‌های ویژهٔ فعال</dt>
        <dd>
          {promotions.length === 0
            ? '—'
            : promotions
                .slice(0, 5)
                .map((promotion) => text(promotion.title) || text(promotion.id))
                .filter(Boolean)
                .join('، ')}
        </dd>
      </dl>

      {!inventoryEnabled && (
        <p className="bizamiz-muted">
          امکان «انبار» برای این کسب‌وکار فعال نیست؛ موجودی این محصول از بیزامیز خوانده نمی‌شود.
        </p>
      )}

      {!growthEnabled ? (
        <p className="bizamiz-muted">
          امکان «رشد» برای این کسب‌وکار فعال نیست؛ قیمت فروش ویژه از این بخش قابل تغییر نیست.
        </p>
      ) : !canRequest ? (
        <p className="bizamiz-muted">
          ثبت درخواست قیمت فروش ویژه در اختیار مالک سایت است؛ این بخش فقط برای مشاهده نمایش داده می‌شود.
        </p>
      ) : (
        <div className="theme-card">
          <strong>درخواست قیمت فروش ویژه</strong>
          <p className="bizamiz-muted">
            این مقدار پیشنهاد است، نه قیمت قطعی. با ذخیرهٔ محصول درخواست ثبت می‌شود و سرویس رشد بیزامیز پس از
            اعتبارسنجی، قیمت مؤثر و تخفیف را برمی‌گرداند.
          </p>
          <div className="theme-number">
            <span className="theme-number__label">قیمت پیشنهادی (واحد خرد)</span>
            <TextInput
              onChange={(event: React.ChangeEvent<HTMLInputElement>) => {
                const value = event.target.value.trim()
                if (!value) return setRequestPrice(null)
                if (/^\d+$/.test(value)) setRequestPrice(Number(value))
              }}
              path="bizamiz.request.salePrice"
              value={typeof requestSalePrice === 'number' ? String(requestSalePrice) : ''}
            />
          </div>
          <TextInput
            label="یادداشت"
            onChange={(event: React.ChangeEvent<HTMLInputElement>) => setRequestNote(event.target.value)}
            path="bizamiz.request.note"
            value={text(fields['bizamiz.request.note']?.value ?? requestGroup.note)}
          />
          <div className="bizamiz-hero__meta">
            <span className="bizamiz-muted">
              آخرین درخواست: {formatDate(requestedAt as string | undefined, 'fa') || '—'}
              {text(requestedBy) ? ` — ${text(requestedBy)}` : ''}
            </span>
            {requestSalePrice !== null && requestSalePrice !== undefined && (
              <Button buttonStyle="subtle" onClick={() => setRequestPrice(null)} size="xsmall" type="button">
                پاک‌کردن درخواست
              </Button>
            )}
          </div>
        </div>
      )}
    </div>
  )
}

export default BizamizConnectionPanel
