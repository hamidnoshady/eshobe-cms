'use client'

import { useConfig } from '@payloadcms/ui'
import Link from 'next/link'
import React from 'react'

/**
 * The bridge between «تنظیمات فروشگاه» and the methods list.
 *
 * Shipping activation lives on the store document because it is one site-wide
 * decision; the rows live in their own collection because a shop has many. The owner
 * should not have to remember the second URL, so this field is the one-click path
 * both ways (the collection's own description points back here).
 */
export const StoreShippingLink: React.FC = () => {
  const { config } = useConfig()
  const admin = config.routes.admin === '/' ? '' : config.routes.admin

  return (
    <div
      style={{
        background: 'var(--theme-elevation-50)',
        border: '1px solid var(--theme-elevation-150)',
        borderRadius: 8,
        lineHeight: 1.9,
        marginBlock: 8,
        padding: '12px 16px',
      }}
    >
      <p style={{ margin: 0 }}>
        روش‌ها، مبالغ، مقصدها و ترتیب نمایش در صفحهٔ مستقل «روش‌های ارسال» مدیریت می‌شوند.
      </p>
      <p style={{ margin: '8px 0 0' }}>
        <Link href={`${admin}/collections/shipping-methods`} style={{ fontWeight: 700 }}>
          رفتن به روش‌های ارسال →
        </Link>
      </p>
    </div>
  )
}

export default StoreShippingLink
