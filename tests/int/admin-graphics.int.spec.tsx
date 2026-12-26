import React from 'react'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'

import { Icon, Logo } from '@/admin/BizamizGraphics'

afterEach(cleanup)

it('renders an accessible Bizamiz lockup in an RTL login layout', () => {
  render(<div dir="rtl"><Logo /></div>)
  expect(screen.getByRole('img', { name: 'Bizamiz CMS' }).textContent).toBe('Bizamiz CMS')
})

it('gives the compact icon the same accessible brand name', () => {
  render(<Icon />)
  expect(screen.getByRole('img', { name: 'Bizamiz CMS' }).querySelector('svg')).not.toBeNull()
})
