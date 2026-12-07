import React from 'react'

import type { AdminViewServerProps } from 'payload'

import { isPlatformAdmin } from '@/access/platformAdmin'

import { StorageOverviewPanel } from './StorageOverviewPanel.client'

/**
 * The storage control-centre summary.
 *
 * Registered as a custom *collection* view under `storage-connections`, so it
 * keeps the Payload shell and breadcrumb. Payload 3.90's page metadata resolver
 * does not understand custom collection views, hence the matching wrapper in
 * `src/admin/customCollectionViewMetadata.ts`; this view's `meta.title` is still
 * the source of truth for the browser title.
 */
export const StorageOverviewView: React.FC<AdminViewServerProps> = ({ initPageResult }) => {
  if (!isPlatformAdmin(initPageResult.req.user)) {
    return <div className="banner banner--type-error">فقط کارکنان سکو به این بخش دسترسی دارند.</div>
  }

  return (
    <div style={{ padding: '2rem' }}>
      <StorageOverviewPanel />
    </div>
  )
}

export default StorageOverviewView
