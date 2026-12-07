import React from 'react'

import type { AdminViewServerProps } from 'payload'

import { isPlatformAdmin } from '@/access/platformAdmin'

import { StorageUsagePanel } from './StorageUsagePanel.client'

/**
 * Database-side media usage. This is not the bucket provider's bill (see
 * `billing-storage-accounts` for the metered clock); the page title and the
 * intro both say so, because mixing the two is how an operator under-provisions
 * storage.
 */
export const StorageUsageView: React.FC<AdminViewServerProps> = ({ initPageResult }) => {
  if (!isPlatformAdmin(initPageResult.req.user)) {
    return <div className="banner banner--type-error">فقط کارکنان سکو به این بخش دسترسی دارند.</div>
  }

  return (
    <div style={{ padding: '2rem' }}>
      <h1>مصرف ذخیره‌سازی</h1>
      <p>
        این اعداد از پایگاه دادهٔ CMS خوانده می‌شوند (جدول <code>media</code>)، نه از صورت‌حساب
        باکت. مصرف قابل‌صورت‌حساب در «حساب‌های ذخیره‌سازی» و صف مصرف نگه‌داری می‌شود.
      </p>
      <StorageUsagePanel />
    </div>
  )
}

export default StorageUsageView
