import React from 'react'

import type { AdminViewServerProps } from 'payload'

import { isPlatformAdmin } from '@/access/platformAdmin'

import { StorageOverviewPanel } from './StorageOverviewPanel.client'

/**
 * Health-focused page. It deliberately reuses the overview read (one source of
 * truth) but owns its heading: the browser title, the H1 and the breadcrumb must
 * name *health*, not the connection list or the generic storage overview.
 *
 * The per-check write/read/delete diagnostics live on each connection document;
 * this page links to it instead of pretending a read-only summary is a full test.
 */
export const StorageHealthView: React.FC<AdminViewServerProps> = ({ initPageResult }) => {
  if (!isPlatformAdmin(initPageResult.req.user)) {
    return <div className="banner banner--type-error">فقط کارکنان سکو به این بخش دسترسی دارند.</div>
  }

  return (
    <div style={{ padding: '2rem' }}>
      <StorageOverviewPanel
        description="آخرین وضعیت اتصال و مسیر اجرای خودآزمایی کامل (نوشتن، خواندن و پاک‌سازی)."
        heading="سلامت ذخیره‌سازی"
      />
    </div>
  )
}

export default StorageHealthView
