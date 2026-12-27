import type { CollectionBeforeValidateHook } from 'payload'

import { slugifyField } from '@/lib/slug'

/**
 * Payload's slug field generates from the title during field beforeChange.
 * Validated drafts need the slug earlier so required-field validation and
 * collection checks do not depend on field traversal order.
 */
export const generateSlugBeforeValidation: CollectionBeforeValidateHook = ({ data, operation }) => {
  if (operation !== 'create' || !data || data.slug) return data

  const slug = slugifyField({ valueToSlugify: data.title })
  if (slug) data.slug = slug
  return data
}
