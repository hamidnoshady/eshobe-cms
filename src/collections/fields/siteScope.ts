import type { Field } from 'payload'

/**
 * The required, unique `site` relation for a one-row-per-site support table.
 *
 * The multi-tenant plugin normally injects this field itself. These four
 * collections opt out with `customTenantField` because `isGlobal` also installs
 * `GlobalViewRedirect`, which replaces the list with the first site's document
 * (or its create form) and makes the other sites unreachable. Keeping the field
 * here — same name, relation and unique index — preserves the plugin's tenant
 * access and assignment checks while the admin keeps a real, searchable index.
 */
export const siteScopeField = (description: string): Field => ({
  name: 'site',
  type: 'relationship',
  relationTo: 'sites',
  required: true,
  unique: true,
  index: true,
  label: 'سایت',
  admin: {
    position: 'sidebar',
    description,
  },
})
