'use client'

import { useRouter } from 'next/navigation'
import React, { useState, useTransition } from 'react'

type Props = { dumpId?: string }

export const BackupActions: React.FC<Props> = ({ dumpId }) => {
  const router = useRouter()
  const [message, setMessage] = useState<string | null>(null)
  const [pending, startTransition] = useTransition()

  const request = async (kind: 'backup' | 'drill') => {
    setMessage(null)
    try {
      const response = await fetch('/api/backups/request', {
        body: JSON.stringify(kind === 'drill' ? { dumpId, kind } : { kind }),
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        method: 'POST',
      })
      const body = (await response.json()) as { message?: string; ok?: boolean }
      setMessage(body.message ?? (response.ok ? 'درخواست ثبت شد.' : 'درخواست انجام نشد.'))
      if (response.ok) {
        startTransition(() => router.refresh())
        window.setTimeout(() => router.refresh(), 8_000)
      }
    } catch {
      setMessage('ارتباط با سرور برقرار نشد.')
    }
  }

  return (
    <div className="bizamiz-backup-actions">
      {dumpId ? (
        <button
          className="bizamiz-backup-button is-primary"
          disabled={pending}
          onClick={() => void request('drill')}
          type="button"
        >
          آزمون بازیابی این نسخه
        </button>
      ) : (
        <button
          className="bizamiz-backup-button is-primary"
          disabled={pending}
          onClick={() => void request('backup')}
          type="button"
        >
          درخواست پشتیبان‌گیری از پایگاه داده
        </button>
      )}
      {message ? (
        <p aria-live="polite" className="bizamiz-backup-message" role="status">
          {message}
        </p>
      ) : null}
    </div>
  )
}

export default BackupActions
