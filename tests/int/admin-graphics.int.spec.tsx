import React from 'react'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

import { Icon, Logo } from '@/admin/BizamizGraphics'

import BeforeLogin from '@/components/BeforeLogin'

const { useTranslation } = vi.hoisted(() => ({ useTranslation: vi.fn() }))
vi.mock('@payloadcms/ui', () => ({ useTranslation }))

afterEach(cleanup)

it('renders an accessible Bizamiz lockup in an RTL login layout', () => {
  render(<div dir="rtl"><Logo /></div>)
  expect(screen.getByRole('img', { name: 'Bizamiz CMS' }).textContent).toBe('Bizamiz CMS')
})

it('gives the compact icon the same accessible brand name', () => {
  render(<Icon />)
  expect(screen.getByRole('img', { name: 'Bizamiz CMS' }).querySelector('svg')).not.toBeNull()
})

it.each([
  ['en', 'Welcome to the admin panel.', 'Sign in to manage your site content.'],
  ['fa', 'به پنل مدیریت خوش آمدید.', 'برای مدیریت محتوای سایت خود وارد شوید.'],
])('uses the active %s locale for both welcome strings', (language, heading, body) => {
  useTranslation.mockReturnValue({ i18n: { language } })
  const { container } = render(<BeforeLogin />)
  expect(container.querySelector('b')?.textContent).toBe(heading)
  expect(container.querySelector('p')?.textContent).toBe(`${heading} ${body}`)
})
