import Link from 'next/link'
import React from 'react'

import type { PayloadRequest, ServerProps } from 'payload'

import { isPlatformAdmin } from '@/access/platformAdmin'
import { formatDate, formatNumber } from '@/lib/format'
import { saasOverview } from '@/platform/saas-report'
import { platformOverview } from '@/platform/report'

/**
 * The operator's control-centre front page.
 *
 * Payload's stock dashboard is a grid of collection counts across every customer.
 * The platform operator's questions are different: which domains are unverified,
 * what is stuck in the billing outbox, is storage actually usable, which
 * deployment failed, and did the commercial projection arrive.
 *
 * Every number here comes from the same two reports the platform API serves
 * (`GET /api/platform/overview` and `/api/platform/saas/overview`), so the
 * dashboard cannot disagree with the API. The extra queries are bounded
 * (four recent audit rows, one deployment count), not unbounded scans.
 *
 * This is a server component: no client fetch, no second auth path.
 */

type Props = Partial<ServerProps>

const fa = (value: number): string => formatNumber(value, 'fa')

const when = (value: null | string | undefined): string =>
  value ? formatDate(value, 'fa', { dateStyle: 'medium', timeStyle: 'short' }) : '—'

const toneClass = (tone: 'bad' | 'ok' | 'warn'): string => `bizamiz-tone-${tone}`

const Stat: React.FC<{
  label: string
  note?: string
  tone?: 'bad' | 'ok' | 'warn'
  value: React.ReactNode
}> = ({ label, note, tone, value }) => (
  <div className={`bizamiz-stat ${tone ? toneClass(tone) : ''}`}>
    <span className="bizamiz-stat__label">{label}</span>
    <strong className="bizamiz-stat__value">{value}</strong>
    {note ? <span className="bizamiz-stat__note">{note}</span> : null}
  </div>
)

const QueueRow: React.FC<{
  count: number
  description: string
  href: string
  label: string
  tone: 'bad' | 'ok' | 'warn'
}> = ({ count, description, href, label, tone }) => (
  <Link className="bizamiz-queue-row" href={href}>
    <i aria-hidden="true" className={`bizamiz-queue-dot ${toneClass(tone)}`} />
    <span className="bizamiz-queue-copy">
      <b>{label}</b>
      <small>{description}</small>
    </span>
    <span className={`bizamiz-queue-count ${toneClass(tone)}`}>{fa(count)}</span>
    <span aria-hidden="true" className="bizamiz-queue-go">
      ›
    </span>
  </Link>
)

const Workspace: React.FC<{ description: string; href: string; label: string }> = ({
  description,
  href,
  label,
}) => (
  <Link className="bizamiz-workspace" href={href}>
    <b>{label}</b>
    <small>{description}</small>
    <span aria-hidden="true">›</span>
  </Link>
)

const OperatorDashboard: React.FC<Props> = async ({ payload, user }) => {
  if (!isPlatformAdmin(user) || !payload) return null

  const req = { context: {}, payload, user } as unknown as PayloadRequest

  let fleet: Awaited<ReturnType<typeof platformOverview>> | null = null
  let saas: Awaited<ReturnType<typeof saasOverview>> | null = null
  let recentAudit: { createdAt?: string; summary?: string }[] = []
  let failedDeployments = 0

  try {
    const [fleetResult, saasResult, auditResult, deploymentResult] = await Promise.all([
      platformOverview(req),
      saasOverview(req),
      payload
        .find({
          collection: 'audit-log',
          depth: 0,
          limit: 4,
          overrideAccess: true,
          req,
          select: { createdAt: true, summary: true },
          sort: '-createdAt',
        })
        .then(({ docs }) => docs as unknown as { createdAt?: string; summary?: string }[])
        .catch(() => []),
      payload
        .count({
          collection: 'site-deployments',
          overrideAccess: true,
          req,
          where: { status: { equals: 'failed' } },
        })
        .then(({ totalDocs }) => totalDocs)
        .catch(() => 0),
    ])
    fleet = fleetResult
    saas = saasResult
    recentAudit = auditResult
    failedDeployments = deploymentResult
  } catch (error) {
    payload.logger.error({ err: error as Error, msg: 'operator dashboard report failed' })
    return (
      <div className="banner banner--type-error">
        گزارش سکو بارگذاری نشد. جزئیات در لاگ سرور است؛ بقیهٔ پنل کار می‌کند.
      </div>
    )
  }

  const unverified = fleet.sites.unverified
  const outboxBacklog =
    saas.billing.outboxPending + saas.billing.outboxFailed + saas.billing.outboxSending
  const missingProjections = saas.billing.sitesWithoutProjection ?? 0
  const failingWebhooks = saas.operations.webhooks.failing
  const failedJobs = fleet.infrastructure.jobs.failed
  const storageUsable = fleet.infrastructure.storage.usable
  const storageKnown = fleet.infrastructure.storage.rows >= 0
  const hasActions =
    unverified > 0 ||
    saas.billing.deadLetters > 0 ||
    missingProjections > 0 ||
    failedDeployments > 0 ||
    failingWebhooks > 0 ||
    failedJobs > 0

  return (
    <div className="bizamiz-dashboard">
      <section className="bizamiz-ops-hero">
        <div className="bizamiz-ops-intro">
          <span className="bizamiz-eyebrow">کنسول مدیریت بیزامیز</span>
          <h2>نمای کلی سکو</h2>
          <p>
            سلامت سرویس‌ها، صف‌های عملیاتی و کارهای نیازمند پیگیری. اعداد از همان گزارش‌های{' '}
            <code>/api/platform/overview</code> و <code>/api/platform/saas/overview</code> می‌آیند.
          </p>
          <div className="bizamiz-ops-actions">
            <Link className="bizamiz-hero-action is-primary" href="/admin/collections/sites">
              سایت‌ها
            </Link>
            <Link
              className="bizamiz-hero-action is-quiet"
              href="/admin/collections/billing-usage-outbox?where[status][equals]=dead_letter"
            >
              صف مصرف
            </Link>
          </div>
        </div>

        <div className="bizamiz-snapshot">
          <div className="bizamiz-snapshot__head">
            <h3>وضعیت سرویس‌ها</h3>
            <span className="bizamiz-snapshot__tag">زنده</span>
          </div>
          <Link href="/admin/collections/storage-connections/infrastructure/storage/health">
            <span>ذخیره‌سازی اشیا</span>
            <b className={toneClass(storageUsable ? 'ok' : 'bad')}>
              {storageKnown ? (storageUsable ? 'سالم' : 'نیاز به بررسی') : 'نامشخص'}
            </b>
          </Link>
          <Link href="/admin/collections/central-entitlement-projections">
            <span>آخرین تصویر تجاری</span>
            <b className={toneClass(saas.billing.entitlementLastSyncedAt ? 'ok' : 'warn')}>
              {when(saas.billing.entitlementLastSyncedAt)}
            </b>
          </Link>
          <Link href="/admin/collections/billing-usage-outbox">
            <span>آخرین ارسال موفق مصرف</span>
            <b className={toneClass(saas.billing.lastSuccessfulPublishAt ? 'ok' : 'warn')}>
              {when(saas.billing.lastSuccessfulPublishAt)}
            </b>
          </Link>
          {saas.operations.maintenanceMode ? (
            <p className="bizamiz-snapshot__alert">
              حالت تعمیر روشن است — برنامه‌های متصل تغییرات را متوقف می‌کنند.
            </p>
          ) : null}
        </div>
      </section>

      <div className="bizamiz-stats">
        <Stat
          label="سایت‌ها"
          note={`${fa(fleet.sites.byStatus.active ?? 0)} فعال · ${fa(fleet.sites.byStatus.suspended ?? 0)} معلق`}
          value={fa(fleet.sites.total)}
        />
        <Stat
          label="دامنهٔ تأییدنشده"
          note={
            unverified ? 'تا تأیید DNS، گواهی TLS صادر نمی‌شود.' : 'همهٔ دامنه‌ها تأیید شده‌اند.'
          }
          tone={unverified ? 'warn' : 'ok'}
          value={fa(unverified)}
        />
        <Stat
          label="صف ارسال مصرف"
          note={`${fa(saas.billing.deadLetters)} بن‌بست · ${fa(saas.billing.outboxFailed)} ناموفق`}
          tone={saas.billing.deadLetters ? 'bad' : outboxBacklog ? 'warn' : 'ok'}
          value={fa(outboxBacklog)}
        />
        <Stat
          label="ذخیره‌سازی"
          note={
            storageKnown
              ? String(fleet.infrastructure.storage.bucket ?? 'اتصال فعال نیست')
              : 'وضعیت خوانده نشد'
          }
          tone={storageUsable ? 'ok' : 'warn'}
          value={storageUsable ? 'سالم' : 'بررسی'}
        />
      </div>

      <div className="bizamiz-dash-grid">
        <section className="bizamiz-panel bizamiz-queue-panel">
          <div className="bizamiz-panel__head">
            <h3>نیاز به اقدام</h3>
            <span className="bizamiz-badge">{hasActions ? 'نیازمند پیگیری' : 'چیزی نیست'}</span>
          </div>
          {hasActions ? (
            <div className="bizamiz-queue">
              {unverified ? (
                <QueueRow
                  count={unverified}
                  description="دامنه‌هایی که تا تأیید DNS گواهی TLS نمی‌گیرند."
                  href="/admin/collections/sites?where[domainVerified][equals]=false"
                  label="دامنهٔ تأییدنشده"
                  tone="warn"
                />
              ) : null}
              {saas.billing.deadLetters ? (
                <QueueRow
                  count={saas.billing.deadLetters}
                  description="رویدادهای مصرفی که مرکز تجاری نپذیرفته و تلاش دوباره متوقف شده است."
                  href="/admin/collections/billing-usage-outbox?where[status][equals]=dead_letter"
                  label="بن‌بست صف مصرف"
                  tone="bad"
                />
              ) : null}
              {missingProjections ? (
                <QueueRow
                  count={missingProjections}
                  description="سایت‌هایی که تصمیم تجاری مرکز را دریافت نکرده‌اند."
                  href="/admin/collections/central-entitlement-projections"
                  label="سایت بدون وضعیت تجاری"
                  tone="warn"
                />
              ) : null}
              {failedDeployments ? (
                <QueueRow
                  count={failedDeployments}
                  description="انتشارهایی که با خطا متوقف شده‌اند و به اقدام نیاز دارند."
                  href="/admin/collections/site-deployments?where[status][equals]=failed"
                  label="انتشار ناموفق"
                  tone="bad"
                />
              ) : null}
              {failingWebhooks ? (
                <QueueRow
                  count={failingWebhooks}
                  description="وب‌هوک‌هایی با خطای پیاپی؛ تحویل رویدادها را بررسی کنید."
                  href="/admin/collections/webhooks?where[consecutiveFailures][greater_than]=0"
                  label="وب‌هوک خطادار"
                  tone="bad"
                />
              ) : null}
              {failedJobs ? (
                <QueueRow
                  count={failedJobs}
                  description="کارهای صف که خطا خورده‌اند و هنوز تکمیل نشده‌اند."
                  href="/admin/collections/payload-jobs?where[hasError][equals]=true"
                  label="کار ناموفق"
                  tone="warn"
                />
              ) : null}
            </div>
          ) : (
            <p className="bizamiz-empty-note">
              هیچ مورد بازی در صف‌های عملیاتی نیست. وضعیت سرویس‌ها را در پنل بالا ببینید.
            </p>
          )}
        </section>

        <section className="bizamiz-panel bizamiz-activity-panel">
          <div className="bizamiz-panel__head">
            <h3>فعالیت اخیر</h3>
            <Link href="/admin/collections/audit-log">گزارش ممیزی</Link>
          </div>
          {recentAudit.length ? (
            <ol className="bizamiz-activity">
              {recentAudit.map((entry, index) => (
                <li key={`${entry.createdAt ?? 'audit'}-${index}`}>
                  <span className="bizamiz-activity__dot" aria-hidden="true" />
                  <div>
                    <b>{entry.summary ?? 'رویداد سکو'}</b>
                    <small>{when(entry.createdAt)}</small>
                  </div>
                </li>
              ))}
            </ol>
          ) : (
            <p className="bizamiz-empty-note">هنوز رویدادی در بازهٔ اخیر ثبت نشده است.</p>
          )}
        </section>
      </div>

      <section className="bizamiz-workspaces">
        <h3>مسیرهای مدیریت</h3>
        <div className="bizamiz-workspace-grid">
          <Workspace
            description="دامنه، پوسته و کاربران هر سایت"
            href="/admin/collections/sites"
            label="سایت‌ها"
          />
          <Workspace
            description="پوسته‌ها، دموها و خروجی ساخت"
            href="/admin/collections/theme-packages"
            label="پوسته و انتشار"
          />
          <Workspace
            description="اتصال، سلامت و مصرف ذخیره‌سازی"
            href="/admin/collections/storage-connections/infrastructure/storage"
            label="ذخیره‌سازی اشیا"
          />
          <Workspace
            description="حساب‌های مصرف و صف ارسال"
            href="/admin/collections/billing-storage-accounts"
            label="مصرف و صورت‌حساب"
          />
          <Workspace
            description="پشتیبان پایگاه داده و آزمون بازیابی"
            href="/admin/collections/storage-connections/infrastructure/backups"
            label="پشتیبان‌گیری"
          />
          <Workspace
            description="وضعیت جریان‌های داده و اعتبارنامه‌ها"
            href="/admin/collections/billing-service-credentials"
            label="یکپارچه‌سازی"
          />
          <Workspace
            description="ردّ تغییرات و عامل هر رویداد"
            href="/admin/collections/audit-log"
            label="گزارش ممیزی"
          />
        </div>
      </section>
    </div>
  )
}

export default OperatorDashboard
