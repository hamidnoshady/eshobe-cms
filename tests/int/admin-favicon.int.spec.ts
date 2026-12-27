// @vitest-environment node
import { readFileSync } from 'node:fs'

import { expect, it } from 'vitest'

import config from '@/payload.config'

it('points admin metadata to the Bizamiz mark in both color schemes', async () => {
  const { admin } = await config
  const common = { rel: 'icon', sizes: 'any', type: 'image/svg+xml' }
  expect(admin.meta.icons).toEqual([
    { ...common, url: '/favicon-bizamiz-admin-light.svg' },
    { ...common, url: '/favicon-bizamiz-admin-dark.svg', media: '(prefers-color-scheme: dark)' },
  ])

  const artwork = (file: string) =>
    readFileSync(new URL(`../../public/favicon-bizamiz-admin-${file}.svg`, import.meta.url), 'utf8')
  const graphics = readFileSync(new URL('../../src/admin/BizamizGraphics.tsx', import.meta.url), 'utf8')
  const mark = graphics.match(/ d="(M[^"]+)"/)?.[1]
  expect(mark).toBeTruthy()
  expect(artwork('light')).toContain(`fill="#161616" fill-rule="evenodd" d="${mark}"`)
  expect(artwork('dark')).toContain(`fill="#ffffff" fill-rule="evenodd" d="${mark}"`)
})
