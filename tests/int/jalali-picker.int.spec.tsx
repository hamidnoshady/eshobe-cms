import type { Config, DateFieldClientProps } from 'payload'

import React from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { JalaliDateField } from '@/fields/JalaliDateField'
import { jalaliPopoverPosition, type PopoverAnchor } from '@/fields/jalaliPopoverPosition'
import { jalaliDates } from '@/plugins/jalaliDates'

const mock = vi.hoisted(() => ({ language: 'fa', setValue: vi.fn(), value: undefined as string | undefined }))

vi.mock('@payloadcms/ui', () => ({
  DateTimeField: () => <div data-testid="stock-date" />,
  FieldDescription: () => null,
  FieldError: () => null,
  FieldLabel: ({ label }: { label?: string }) => <label>{label}</label>,
  useField: () => ({ disabled: false, setValue: mock.setValue, showError: false, value: mock.value }),
  useTranslation: () => ({ i18n: { language: mock.language } }),
}))

const anchor = (left: number, top: number, width = 148, height = 40): PopoverAnchor => ({
  bottom: top + height, height, left, right: left + width, top, width,
})

const rect = (left: number, top: number, width: number, height: number): DOMRect => ({
  bottom: top + height, height, left, right: left + width, top, width, x: left, y: top,
  toJSON: () => ({}),
})

const props = (name = 'saleStart'): DateFieldClientProps => ({
  field: { name, type: 'date', label: 'شروع فروش ویژه', admin: { date: { pickerAppearance: 'dayOnly' } } },
  path: name,
} as DateFieldClientProps)

beforeEach(() => {
  mock.language = 'fa'
  mock.value = undefined
  vi.clearAllMocks()
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('Jalali popover viewport positioning', () => {
  it('shifts the RTL sale calendar off the left edge at 360×640', () => {
    expect(jalaliPopoverPosition(anchor(130, 500), { width: 300, height: 320 }, { width: 360, height: 640 })).toEqual({ left: 8, top: 174 })
  })

  it('keeps LTR and RTL calendars within both edges and flips above when necessary', () => {
    expect(jalaliPopoverPosition(anchor(280, 500, 70), { width: 300, height: 320 }, { width: 360, height: 640 }, 'ltr')).toEqual({ left: 52, top: 174 })
    expect(jalaliPopoverPosition(anchor(200, 500, 140), { width: 300, height: 320 }, { width: 360, height: 640 })).toEqual({ left: 40, top: 174 })
    expect(jalaliPopoverPosition(anchor(200, 100, 140), { width: 300, height: 320 }, { width: 360, height: 640 })).toEqual({ left: 40, top: 146 })
  })

  it('clamps to a visual viewport with offsets and an oversized popup', () => {
    expect(jalaliPopoverPosition(anchor(0, 0, 30), { width: 400, height: 700 }, { width: 360, height: 640, left: 20, top: 30 })).toEqual({ left: 28, top: 38 })
  })

  it('portals the picker, keeps both navigation buttons, and repositions on resize', () => {
    vi.stubGlobal('innerWidth', 360)
    vi.stubGlobal('innerHeight', 640)
    let anchorRight = 278
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.classList.contains('jdp__input')) return rect(anchorRight - 148, 500, 148, 40)
      if (this.classList.contains('jdp__popover')) return rect(0, 0, 300, 320)
      return rect(0, 0, 0, 0)
    })

    render(<JalaliDateField {...props()} />)
    const trigger = screen.getByRole('button', { name: 'انتخاب تاریخ' })
    fireEvent.click(trigger)
    const dialog = screen.getByRole('dialog', { name: 'تقویم' })
    expect(document.body.contains(dialog)).toBe(true)
    expect(dialog.style.left).toBe('8px')
    expect(dialog.style.top).toBe('174px')
    expect(screen.getByRole('button', { name: 'قبلی' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'بعدی' })).toBeTruthy()
    expect(trigger.getAttribute('aria-expanded')).toBe('true')

    anchorRight = 340
    fireEvent(window, new Event('resize'))
    expect(dialog.style.left).toBe('40px')
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
  })

  for (const name of ['قبلی', 'بعدی']) {
    it(`returns focus to the trigger on Escape from ${name} without changing the date`, () => {
      mock.value = '2026-12-30T08:30:00.000Z'
      render(<JalaliDateField {...props()} />)
      const trigger = screen.getByRole('button', { expanded: false, name: /۱۴۰۵/ })
      const dateText = trigger.textContent
      fireEvent.click(trigger)
      const arrow = screen.getByRole('button', { name })
      arrow.focus()
      fireEvent.click(arrow)
      expect(document.activeElement).toBe(arrow)

      fireEvent.keyDown(arrow, { key: 'Escape' })

      expect(screen.queryByRole('dialog')).toBeNull()
      expect(document.activeElement).toBe(trigger)
      expect(trigger.textContent).toBe(dateText)
      expect(mock.setValue).not.toHaveBeenCalled()
    })
  }

  it('does not close when interacting with the portaled calendar and keeps the English fallback', () => {
    render(<JalaliDateField {...props()} />)
    fireEvent.click(screen.getByRole('button', { name: 'انتخاب تاریخ' }))
    const title = screen.getByRole('dialog').querySelector('.jdp__title')!
    const before = title.textContent
    fireEvent.mouseDown(screen.getByRole('button', { name: 'بعدی' }))
    fireEvent.click(screen.getByRole('button', { name: 'بعدی' }))
    expect(screen.getByRole('dialog')).toBeTruthy()
    expect(title.textContent).not.toBe(before)
    fireEvent.mouseDown(document.body)
    expect(screen.queryByRole('dialog')).toBeNull()

    cleanup()
    mock.language = 'en'
    render(<JalaliDateField {...props()} />)
    expect(screen.getByTestId('stock-date')).toBeTruthy()
  })

  it('applies the Jalali field to sale dates inside nested product rows', async () => {
    const config = await jalaliDates({ collections: [{ slug: 'products', fields: [{ type: 'collapsible', fields: [{ type: 'row', fields: [
      { name: 'saleStart', type: 'date' }, { name: 'saleEnd', type: 'date' },
    ] }] }] }] } as unknown as Config)
    const section = config.collections![0]!.fields[0] as { fields: { fields: { admin?: { components?: { Field?: string } } }[] }[] }
    expect(section.fields[0]!.fields.map((field) => field.admin?.components?.Field)).toEqual([
      '@/fields/JalaliDateField#JalaliDateField', '@/fields/JalaliDateField#JalaliDateField',
    ])
  })
})
