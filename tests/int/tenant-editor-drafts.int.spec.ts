import type { CollectionConfig, Field } from 'payload'

import { getAutosaveInterval, hasAutosaveEnabled, hasDraftValidationEnabled, hasScheduledPublishEnabled } from 'payload/shared'
import { describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/site-query', () => ({
  findForSite: vi.fn(), findGlobalForSite: vi.fn(), getSiteByHost: vi.fn(), getSiteHostResolution: vi.fn(), siteFromRequest: vi.fn(), siteTag: vi.fn(),
}))

import { Pages } from '@/collections/Pages'
import { Posts } from '@/collections/Posts'
import { Products } from '@/collections/Products'

const collections = [Pages, Posts, Products] as CollectionConfig[]
const field = (fields: Field[], name: string): Field | undefined => {
  for (const candidate of fields) {
    if ('name' in candidate && candidate.name === name) return candidate
    if (candidate.type === 'tabs') {
      for (const tab of candidate.tabs) {
        const found = field(tab.fields, name)
        if (found) return found
      }
    } else if ('fields' in candidate && Array.isArray(candidate.fields)) {
      const found = field(candidate.fields, name)
      if (found) return found
    }
  }
}

const tabField = (fields: Field[], name: string): Field | undefined => {
  for (const candidate of fields) {
    if (candidate.type === 'tabs') {
      for (const tab of candidate.tabs) {
        const found = field(tab.fields, name)
        if (found) return found
      }
    }
  }
}

describe('tenant editor drafts', () => {
  it('uses Payload’s supported validated-draft mode to defer blank New-route creation', () => {
    for (const collection of collections) {
      expect(hasDraftValidationEnabled(collection), collection.slug).toBe(true)
      expect(hasAutosaveEnabled(collection), collection.slug).toBe(true)
      expect(getAutosaveInterval(collection), collection.slug).toBe(375)
    }
    expect(hasScheduledPublishEnabled(Pages)).toBe(true)
    expect(hasScheduledPublishEnabled(Posts)).toBe(true)
    expect(Pages.versions && typeof Pages.versions === 'object' && Pages.versions.maxPerDoc).toBe(50)
    expect(Posts.versions && typeof Posts.versions === 'object' && Posts.versions.maxPerDoc).toBe(50)
    expect(Products.versions && typeof Products.versions === 'object' && Products.versions.maxPerDoc).toBe(25)
  })

  it('documents the required fields that the first explicit draft save must satisfy', () => {
    expect(field(Pages.fields, 'title')).toMatchObject({ required: true })
    expect(tabField(Pages.fields, 'layout')).toMatchObject({ required: true })
    expect(field(Posts.fields, 'title')).toMatchObject({ required: true })
    expect(tabField(Posts.fields, 'content')).toMatchObject({ required: true })
    expect(field(Products.fields, 'title')).toMatchObject({ required: true })
  })
})
