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
 * The «دمو» panel on a theme package.
 *
 * It reads the showcase row the same way the deploy console reads deployments — from
 * the saved document, server-side — so an operator sees the one stable URL and the
 * exact preparation state without a second list to search. The URL exists before the
 * build, so it is always copyable; only «مشاهده دمو» waits for `ready`.
 */
export const ThemeShowcasePanel: React.FC<UIFieldServerProps> = async ({ data, id, payload }) => {
  const packageId = String(id ?? '')
  const status = String((data as Record<string, unknown> | undefined)?.status ?? 'draft')
  if (!packageId) {
    return (
      <div className="banner banner--type-default">
        ابتدا پوسته را ذخیره و از گیت‌هاب همگام‌سازی کنید؛ دموی خودکار بعد از انتشار ساخته می‌شود.
      </div>
    )
  }

  const { docs } = await payload.find({
    collection: 'theme-showcases',
    depth: 0,
    limit: 1,
    overrideAccess: true,
    pagination: false,
    where: { themePackage: { equals: packageId } },
  })
  const showcase = docs[0] as unknown as Record<string, unknown> | undefined

  if (!showcase) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
        <div className="banner banner--type-default">
          این پوسته هنوز دموی خودکار ندارد. با «ساخت دمو» یک شناسهٔ عمومی ساخته می‌شود؛
          محتوا از دادهٔ نمایشیِ اعلام‌شده در <code dir="ltr">showcase.dataset</code> خوانده می‌شود و
          هیچ سایت مشتری یا کلید مستأجری لازم نیست.
        </div>
        <ActionButton
          body={{ packageId }}
          disabled={status !== 'published'}
          label="ساخت دمو"
          successMessage="آماده‌سازی دمو شروع شد."
          url="/api/theme-showcases/ensure"
        />
      </div>
    )
  }

  const showcaseId = String(showcase.id)
  const showcaseStatus = String(showcase.status ?? 'draft')
  const hostname = String(showcase.hostname ?? '')
  const url = hostname ? `https://${hostname}/` : ''
  const lastError = showcase.lastError ? String(showcase.lastError) : null
  const previous = showcase.previousCommit || showcase.previousArtifact
  const base = `/api/theme-showcases/${showcaseId}`

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
      <div className="banner banner--type-default">
        <strong>دموی عمومی:</strong> {LABELS[showcaseStatus] ?? showcaseStatus}
        {showcase.liveCommit ? (
          <>
            {' '}
            — نسخهٔ در حال سرویس <code dir="ltr">{String(showcase.liveCommit).slice(0, 8)}</code>
          </>
        ) : null}
        {showcase.liveDatasetRevision ? (
          <> — دادهٔ نمایشی <code dir="ltr">v{String(showcase.liveDatasetRevision)}</code></>
        ) : null}
      </div>

      {url ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
          <label style={{ fontWeight: 600 }}>نشانی ثابت دمو</label>
          <input dir="ltr" readOnly style={{ width: '100%' }} value={url} />
          {showcaseStatus === 'ready' ? (
            <div>
              <a href={url} rel="noopener noreferrer" target="_blank">
                مشاهده دمو ↗
              </a>
            </div>
          ) : (
            <div className="banner banner--type-default">
              نشانی ثابت است، اما تا پایان ساخت و بررسی سلامت، «مشاهده دمو» فعال نمی‌شود.
            </div>
          )}
        </div>
      ) : null}

      {lastError ? (
        <div className="banner banner--type-error" style={{ whiteSpace: 'pre-wrap' }}>
          {lastError}
        </div>
      ) : null}

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.75rem' }}>
        <ActionButton
          disabled={status !== 'published'}
          label={showcaseStatus === 'failed' ? 'تلاش دوباره' : 'به‌روزرسانی دمو'}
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
        {showcaseStatus !== 'archived' ? (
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

export default ThemeShowcasePanel
