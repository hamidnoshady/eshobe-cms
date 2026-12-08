import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import React from 'react'

import type { AdminViewServerProps } from 'payload'

import { isPlatformAdmin } from '@/access/platformAdmin'
import { formatDate, formatNumber } from '@/lib/format'

import { BackupActions } from './BackupActions.client'

type Manifest = {
  bytes?: number
  createdAt?: string
  database?: string
  drill?: {
    at?: string
    counts?: Record<string, number>
    status?: string
  }
  finishedAt?: string
  id: string
  kind?: string
  sha256?: string
  status?: string
  tables?: number
}

const ROOT = process.env.BACKUP_ROOT ?? '/app/backups'

const when = (value: string | undefined): string =>
  value ? formatDate(value, 'fa', { dateStyle: 'medium', timeStyle: 'short' }) : '—'

const round2 = (value: number): number => Math.round(value * 100) / 100

const size = (bytes: number | undefined): string => {
  if (bytes == null) return '—'
  if (bytes >= 1024 ** 3) return `${formatNumber(round2(bytes / 1024 ** 3), 'fa')} GB`
  if (bytes >= 1024 ** 2) return `${formatNumber(round2(bytes / 1024 ** 2), 'fa')} MB`
  return `${formatNumber(Math.round(bytes / 1024), 'fa')} KB`
}

const readManifests = async (): Promise<{ error?: string; runs: Manifest[] }> => {
  try {
    const dir = path.join(ROOT, 'manifests')
    const files = (await readdir(dir)).filter((file) => file.endsWith('.json'))
    const runs = await Promise.all(
      files.map(async (file) => {
        try {
          return JSON.parse(await readFile(path.join(dir, file), 'utf8')) as Manifest
        } catch {
          return null
        }
      }),
    )
    return {
      runs: runs
        .filter((run): run is Manifest => Boolean(run?.id))
        .sort((a, b) => String(b.createdAt ?? '').localeCompare(String(a.createdAt ?? ''))),
    }
  } catch {
    return {
      error: 'مسیر پشتیبان روی سرور خوانده نشد. mount پشتیبان‌گیری یا مجوز فایل‌ها را بررسی کنید.',
      runs: [],
    }
  }
}

export const BackupPageView: React.FC<AdminViewServerProps> = async ({ initPageResult }) => {
  if (!isPlatformAdmin(initPageResult.req.user)) {
    return <div className="banner banner--type-error">فقط کارکنان سکو به این بخش دسترسی دارند.</div>
  }

  const { error, runs } = await readManifests()
  const latest = runs[0]
  const successful = runs.filter((run) => run.status === 'succeeded')
  const lastDrill = runs.find((run) => run.drill?.status)

  return (
    <div className="bizamiz-page bizamiz-backups">
      <header className="bizamiz-backup-head">
        <div>
          <h1>پشتیبان‌گیری پایگاه داده</h1>
          <p className="bizamiz-muted">
            نسخهٔ کامل پایگاه دادهٔ CMS، همراه با چکسام و آزمون بازیابی در پایگاه دادهٔ ایزوله.
            رسانه و فایل‌های S3 در این نسخه نیستند و باید جداگانه پشتیبان‌گیری شوند.
          </p>
        </div>
        <BackupActions />
      </header>

      {error ? (
        <div className="banner banner--type-error" role="alert">
          {error}
        </div>
      ) : null}

      <div className="bizamiz-backup-stats">
        <div className="bizamiz-stat">
          <span className="bizamiz-stat__label">آخرین پشتیبان</span>
          <strong className="bizamiz-stat__value">
            {latest ? when(latest.finishedAt ?? latest.createdAt) : 'هنوز نه'}
          </strong>
          <span className="bizamiz-stat__note">
            {latest
              ? `${size(latest.bytes)} · ${latest.status ?? '—'}`
              : 'درخواست پشتیبان‌گیری بدهید.'}
          </span>
        </div>
        <div className="bizamiz-stat">
          <span className="bizamiz-stat__label">نسخه‌های موفق</span>
          <strong className="bizamiz-stat__value">{formatNumber(successful.length, 'fa')}</strong>
          <span className="bizamiz-stat__note">در فهرست نگه‌داری‌شده</span>
        </div>
        <div className="bizamiz-stat">
          <span className="bizamiz-stat__label">آخرین آزمون بازیابی</span>
          <strong className="bizamiz-stat__value">
            {lastDrill
              ? lastDrill.drill?.status === 'succeeded'
                ? 'موفق'
                : 'ناموفق'
              : 'انجام نشده'}
          </strong>
          <span className="bizamiz-stat__note">{when(lastDrill?.drill?.at)}</span>
        </div>
      </div>

      <section className="bizamiz-panel">
        <div className="bizamiz-panel__head">
          <h2>تاریخچهٔ پشتیبان‌گیری</h2>
          <span className="bizamiz-badge">{formatNumber(runs.length, 'fa')} نسخه</span>
        </div>
        {runs.length ? (
          <div
            className="bizamiz-backup-table-wrap"
            tabIndex={0}
            role="region"
            aria-label="تاریخچهٔ پشتیبان‌گیری"
          >
            <table className="bizamiz-backup-table">
              <thead>
                <tr>
                  <th scope="col">نسخه</th>
                  <th scope="col">زمان</th>
                  <th scope="col">حجم</th>
                  <th scope="col">چکسام</th>
                  <th scope="col">وضعیت</th>
                  <th scope="col">آزمون بازیابی</th>
                  <th scope="col">اقدام</th>
                </tr>
              </thead>
              <tbody>
                {runs.map((run) => (
                  <tr key={run.id}>
                    <td>
                      <bdi dir="ltr">{run.id}</bdi>
                    </td>
                    <td>{when(run.finishedAt ?? run.createdAt)}</td>
                    <td>{size(run.bytes)}</td>
                    <td>
                      <code>{run.sha256 ? run.sha256.slice(0, 12) : '—'}…</code>
                    </td>
                    <td>
                      <span
                        className={`bizamiz-backup-status ${run.status === 'succeeded' ? 'is-ok' : run.status === 'failed' ? 'is-bad' : ''}`}
                      >
                        {run.status === 'succeeded'
                          ? 'موفق'
                          : run.status === 'failed'
                            ? 'ناموفق'
                            : 'در حال اجرا'}
                      </span>
                    </td>
                    <td>
                      {run.drill?.status
                        ? run.drill.status === 'succeeded'
                          ? `موفق · ${formatNumber(
                              Object.values(run.drill.counts ?? {}).reduce(
                                (sum, value) => sum + value,
                                0,
                              ),
                              'fa',
                            )} ردیف`
                          : 'ناموفق'
                        : '—'}
                    </td>
                    <td>{run.status === 'succeeded' ? <BackupActions dumpId={run.id} /> : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="bizamiz-backup-empty">
            <p>هنوز نسخه‌ای ثبت نشده است.</p>
            <small>
              پشتیبان‌گیری از پایگاه داده را از دکمهٔ بالا درخواست کنید؛ نتیجه پس از اجرای کار روی
              سرور در همین صفحه می‌آید.
            </small>
          </div>
        )}
      </section>

      <p className="bizamiz-muted bizamiz-backup-foot">
        پشتیبان‌ها روی میزبان در <code>/srv/appdata/eshobe-cms/backups</code> نگه‌داری می‌شوند و
        سیاست نگه‌داری ۱۴ نسخهٔ آخر را نگه می‌دارد. آزمون بازیابی، نسخه را در یک پایگاه دادهٔ موقت و
        ایزوله بازمی‌گرداند و تعداد ردیف‌های جدول‌های اصلی را بررسی می‌کند؛ روی پایگاه دادهٔ تولید
        نوشته نمی‌شود.
      </p>
    </div>
  )
}

export default BackupPageView
