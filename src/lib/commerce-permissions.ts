import { isPlatformAdmin } from '@/access/platformAdmin'
import { idOf } from '@/lib/ids'

/**
 * Client-safe half of the commerce permission rule.
 *
 * This file imports no database, no crypto and no server-only module: the admin's
 * variation workspace and the collection's field access must agree on "is this
 * person allowed to move stock or price", and importing one into the other is how
 * a server module ends up in the browser bundle. The server adds the site-API-key
 * branch on top (`src/collections/hooks/commerceAccess.ts`); the UI never has a
 * key.
 */
export const userOwnsSite = (user: unknown, site: unknown): boolean => {
  const candidate = user as null | {
    role?: string
    tenants?: { role?: string; tenant?: unknown }[]
  }
  if (!candidate) return false
  if (isPlatformAdmin(candidate)) return true

  const siteId = idOf(site)
  if (!siteId) return false

  return Boolean(candidate.tenants?.some((row) => idOf(row.tenant) === siteId && row.role === 'owner'))
}
