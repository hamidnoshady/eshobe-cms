import React from 'react'

import type { UIFieldServerProps } from 'payload'

import { ActionButton } from './ActionButton'

const LABELS: Record<string, string> = {
  archived: 'بایگانی‌شده',
  building: 'در حال ساخت',
  draft: 'آمادهٔ شروع',
  failed: 'ناموفق',
  queued: 'در صف',
  ready: 'آماده',
  verifying: 'در حال بررسی',
}

/**
 * The operator panel on a showcase row. The package screen has the same information
 * (`ThemeShowcasePanel`), but a row opened directly still needs the URL and the three
 * recovery actions — retry, roll back, archive.
 */
export const ThemeShowcaseActions: React.FC<UIFieldServerProps> = ({ data, id }) => {
  if (!id) {
    return <div className="banner banner--type-default">ابتدا ردیف دمو را ذخیره کنید.</div>
  }
  const row = (data ?? {}) as Record<string, unknown>
  const status = String(row.status ?? 'draft')
  const hostname = String(row.hostname ?? '')
  const url = hostname ? `https://${hostname}/` : ''
  const lastError = row.lastError ? String(row.lastError) : null
  const previous = row.previousCommit || row.previousArtifact
  const base = `/api/theme-showcases/${String(id)}`

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
      <div className="banner banner--type-default">
        <strong>وضعیت:</strong> {LABELS[status] ?? status}
        {row.liveCommit ? (
          <>
            {' '}
            — نسخهٔ در حال سرویس <code dir="ltr">{String(row.liveCommit).slice(0, 8)}</code>
          </>
        ) : null}
        {row.liveDatasetRevision ? (
          <> — دادهٔ نمایشی <code dir="ltr">v{String(row.liveDatasetRevision)}</code></>
        ) : null}
      </div>

      {url ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
          <label style={{ fontWeight: 600 }}>نشانی ثابت دمو</label>
          <input dir="ltr" readOnly style={{ width: '100%' }} value={url} />
          {status === 'ready' ? (
            <div>
              <a href={url} rel="noopener noreferrer" target="_blank">
                مشاهده دمو ↗
              </a>
            </div>
          ) : null}
        </div>
      ) : null}

      {lastError ? (
        <div className="banner banner--type-error" style={{ whiteSpace: 'pre-wrap' }}>
          {lastError}
        </div>
      ) : null}

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.75rem' }}>
        <ActionButton
          label={status === 'failed' ? 'تلاش دوباره' : 'به‌روزرسانی دمو'}
          successMessage="در صف قرار گرفت."
          url={`${base}/reconcile`}
        />
        {previous ? (
          <ActionButton
            confirm="نسخهٔ سالم قبلی روی همین نشانی ثابت منتشر می‌شود. ادامه می‌دهید؟"
            confirmHeading="بازگشت دمو"
            label="بازگشت به نسخهٔ قبل"
            successMessage="بازگشت در صف قرار گرفت."
            url={`${base}/rollback`}
          />
        ) : null}
        {status !== 'archived' ? (
          <ActionButton
            confirm="اپلیکیشن‌های دمو متوقف و دامنه آزاد می‌شود. ردیف و تاریخچه می‌ماند. ادامه می‌دهید؟"
            confirmHeading="بایگانی دمو"
            label="بایگانی دمو"
            style="danger"
            successMessage="دمو بایگانی شد."
            url={`${base}/archive`}
          />
        ) : null}
      </div>
    </div>
  )
}

export default ThemeShowcaseActions
