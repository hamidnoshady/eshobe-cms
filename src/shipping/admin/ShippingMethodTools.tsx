'use client'

import { useConfig, useDocumentInfo, useFormFields } from '@payloadcms/ui'
import { useRouter } from 'next/navigation'
import React, { useState } from 'react'

type Result = { message?: string; ok?: boolean; id?: string; errors?: { message?: string }[] }

const messageOf = (result: Result, fallback: string): string =>
  result.errors?.[0]?.message || result.message || fallback

/**
 * Duplicate / reorder / activate / archive, inside the native Edit view.
 *
 * Payload's native save could express three of the four, but not as a *single action*:
 * "duplicate this method" is a create from a saved document, and "move it above the
 * next row" is a swap two numeric fields cannot describe. Keeping those here — a
 * small field component in the document form — means the owner never leaves the
 * Payload shell, and every action still runs through the collection's REST access and
 * its `beforeValidate`/`beforeChange` hooks.
 */
export const ShippingMethodTools: React.FC = () => {
  const { id } = useDocumentInfo()
  const { config } = useConfig()
  const router = useRouter()
  const [busy, setBusy] = useState<null | string>(null)
  const [notice, setNotice] = useState<null | { error: boolean; text: string }>(null)
  const { active, archived, name } = useFormFields(([fields]) => ({
    active: fields.active?.value === true,
    archived: fields.archived?.value === true,
    name: typeof fields.name?.value === 'string' ? fields.name.value : '',
  }))
  const admin = config.routes.admin === '/' ? '' : config.routes.admin

  const call = async (
    action: string,
    url: string,
    body?: Record<string, unknown>,
  ): Promise<null | Result> => {
    setBusy(action)
    setNotice(null)
    try {
      const response = await fetch(url, {
        body: body ? JSON.stringify(body) : undefined,
        credentials: 'include',
        headers: body ? { 'content-type': 'application/json' } : undefined,
        method: 'POST',
      })
      const result = (await response.json().catch(() => ({}))) as Result

      if (!response.ok) {
        setNotice({ error: true, text: messageOf(result, 'عملیات انجام نشد.') })
        return null
      }

      return result
    } catch {
      setNotice({ error: true, text: 'ارتباط با سرور برقرار نشد.' })
      return null
    } finally {
      setBusy(null)
    }
  }

  const patch = async (data: Record<string, unknown>, action: string) => {
    if (!id) return
    setBusy(action)
    setNotice(null)
    try {
      const response = await fetch(`/api/shipping-methods/${id}`, {
        body: JSON.stringify(data),
        credentials: 'include',
        headers: { 'content-type': 'application/json' },
        method: 'PATCH',
      })
      const result = (await response.json().catch(() => ({}))) as Result
      if (!response.ok) {
        setNotice({ error: true, text: messageOf(result, 'ذخیره نشد.') })
        return
      }
      setNotice({ error: false, text: 'ذخیره شد.' })
      router.refresh()
    } catch {
      setNotice({ error: true, text: 'ارتباط با سرور برقرار نشد.' })
    } finally {
      setBusy(null)
    }
  }

  const duplicate = async () => {
    if (!id) return
    const result = await call('duplicate', `/api/shipping-methods/${id}/duplicate`, {})
    if (!result?.id) return
    setNotice({ error: false, text: 'نسخهٔ غیرفعال ساخته شد؛ در حال باز کردن…' })
    router.push(`${admin}/collections/shipping-methods/${result.id}`)
  }

  const move = async (direction: 'down' | 'up') => {
    if (!id) return
    const result = await call('move', `/api/shipping-methods/${id}/move`, { direction })
    if (!result) return
    setNotice({ error: false, text: 'ترتیب نمایش به‌روز شد.' })
    router.refresh()
  }

  const buttonStyle: React.CSSProperties = {
    background: 'var(--theme-elevation-100)',
    border: '1px solid var(--theme-elevation-200)',
    borderRadius: 6,
    cursor: 'pointer',
    fontFamily: 'inherit',
    fontSize: 13,
    fontWeight: 600,
    padding: '7px 12px',
  }

  return (
    <div
      style={{
        background: 'var(--theme-elevation-50)',
        border: '1px solid var(--theme-elevation-150)',
        borderRadius: 10,
        marginBlockEnd: 20,
        padding: '14px 16px',
      }}
    >
      <div style={{ alignItems: 'center', display: 'flex', flexWrap: 'wrap', gap: 8 }}>
        <strong style={{ fontSize: 14 }}>{name || 'روش ارسال تازه'}</strong>
        <span
          style={{
            background: active ? 'var(--theme-success-100)' : 'var(--theme-elevation-100)',
            borderRadius: 999,
            fontSize: 12,
            padding: '2px 10px',
          }}
        >
          {archived ? 'بایگانی‌شده' : active ? 'فعال' : 'غیرفعال'}
        </span>
        {!id && (
          <span style={{ color: 'var(--theme-elevation-600)', fontSize: 12 }}>
            برای تکثیر، فعال‌سازی و جابه‌جایی ابتدا ذخیره کنید.
          </span>
        )}
      </div>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginBlockStart: 12 }}>
        <button
          disabled={!id || busy !== null}
          onClick={duplicate}
          style={buttonStyle}
          type="button"
        >
          {busy === 'duplicate' ? '…' : 'تکثیر'}
        </button>
        <button
          disabled={!id || busy !== null}
          onClick={() => move('up')}
          style={buttonStyle}
          type="button"
        >
          {busy === 'move' ? '…' : '↑ بالاتر'}
        </button>
        <button
          disabled={!id || busy !== null}
          onClick={() => move('down')}
          style={buttonStyle}
          type="button"
        >
          {busy === 'move' ? '…' : '↓ پایین‌تر'}
        </button>
        <button
          disabled={!id || busy !== null || archived}
          onClick={() => patch({ active: !active }, 'activate')}
          style={buttonStyle}
          type="button"
        >
          {busy === 'activate' ? '…' : active ? 'غیرفعال کردن' : 'فعال کردن'}
        </button>
        <button
          disabled={!id || busy !== null || archived}
          onClick={() => {
            if (!window.confirm('این روش بایگانی شود؟ از سفارش‌های تازه حذف می‌شود اما تاریخچه می‌ماند.')) {
              return
            }
            void patch({ active: false, archived: true }, 'archive')
          }}
          style={buttonStyle}
          type="button"
        >
          {busy === 'archive' ? '…' : 'بایگانی'}
        </button>
        {archived && (
          <button
            disabled={!id || busy !== null}
            onClick={() => patch({ archived: false }, 'restore')}
            style={buttonStyle}
            type="button"
          >
            {busy === 'restore' ? '…' : 'بازگرداندن از بایگانی'}
          </button>
        )}
      </div>

      {notice && (
        <p
          style={{
            color: notice.error ? 'var(--theme-error-500)' : 'var(--theme-success-600)',
            fontSize: 13,
            margin: '10px 0 0',
          }}
        >
          {notice.text}
        </p>
      )}
    </div>
  )
}

export default ShippingMethodTools
