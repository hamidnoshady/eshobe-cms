import type { FormState } from 'payload'

import React from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { VariationWorkspace } from '@/admin/fields/VariationWorkspace'
import { newVariationFields, readVariationAttributes, readVariationRows, variationFieldUpdates } from '@/admin/fields/variationFormState'
import { validateProductCommerce } from '@/collections/hooks/validateProductCommerce'

const mock = vi.hoisted(() => ({
  addFieldRow: vi.fn(),
  dispatchFields: vi.fn(),
  fields: {} as FormState,
  moveFieldRow: vi.fn(),
  removeFieldRow: vi.fn(),
  setField: vi.fn(),
  setModified: vi.fn(),
  toast: { error: vi.fn(), info: vi.fn(), success: vi.fn() },
}))

vi.mock('@payloadcms/ui', () => ({
  Button: ({ children, disabled, extraButtonProps, onClick }: { children?: React.ReactNode; disabled?: boolean; extraButtonProps?: Record<string, unknown>; onClick?: () => void }) => (
    <button disabled={disabled} onClick={onClick} type="button" {...extraButtonProps}>{children}</button>
  ),
  SelectInput: () => null,
  TextInput: () => null,
  toast: mock.toast,
  useAuth: () => ({ user: { role: 'platformAdmin' } }),
  useField: ({ path }: { path: string }) => ({
    setValue: (value: unknown) => mock.setField(path, value),
    value: mock.fields[path]?.value,
  }),
  useForm: () => ({
    addFieldRow: mock.addFieldRow,
    dispatchFields: mock.dispatchFields,
    moveFieldRow: mock.moveFieldRow,
    removeFieldRow: mock.removeFieldRow,
    setModified: mock.setModified,
  }),
  useFormFields: (selector: (context: [FormState, () => void]) => unknown) => selector([mock.fields, vi.fn()]),
}))

const persisted: FormState = {
  productType: { value: 'variable' },
  site: { value: 'site-a' },
  defaultVariationKey: { value: 'blue' },
  variations: { disableFormData: true, rows: [{ id: 'row-a' }, { id: 'row-b' }], value: 2 },
  'variations.0.id': { value: 'row-a' },
  'variations.0.key': { value: 'red' },
  'variations.0.label': { value: 'قرمز' },
  'variations.0.price': { value: 1200 },
  'variations.0.active': { value: true },
  'variations.0.attributeValues': { value: { color: 'red' } },
  'variations.0.sku': { value: 'KEEP-ME' },
  'variations.1.id': { value: 'row-b' },
  'variations.1.key': { value: 'blue' },
  'variations.1.label': { value: 'آبی' },
  'variations.1.price': { value: 1400 },
  'variations.1.active': { value: false },
}

beforeEach(() => {
  vi.clearAllMocks()
  mock.fields = { ...persisted }
})
afterEach(cleanup)

describe('variation workspace form state', () => {
  it('reads persisted rows from Payload’s flattened array and uses them for the default picker', () => {
    expect(readVariationRows(mock.fields).map(({ id, key, label }) => ({ id, key, label }))).toEqual([
      { id: 'row-a', key: 'red', label: 'قرمز' },
      { id: 'row-b', key: 'blue', label: 'آبی' },
    ])

    render(<VariationWorkspace schemaPath="products._index-4.variationWorkspace" />)
    expect(screen.queryByText(/هنوز تنوعی ساخته نشده است/)).toBeNull()
    expect(screen.getByText('قرمز')).toBeTruthy()
    expect(screen.getByText('آبی — غیرفعال')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'پیش‌فرض' }).getAttribute('aria-pressed')).toBe('true')

    fireEvent.click(screen.getByRole('button', { name: 'انتخاب پیش‌فرض' }))
    expect(mock.setField).toHaveBeenCalledWith('defaultVariationKey', 'red')
  })

  it('shows the empty state only when there are no native rows', () => {
    mock.fields = { productType: { value: 'variable' }, variations: { value: 0, rows: [] } }
    expect(readVariationRows(mock.fields)).toEqual([])
    render(<VariationWorkspace />)
    expect(screen.getByText(/هنوز تنوعی ساخته نشده است/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: /پیش‌فرض/ })).toBeNull()
  })

  it('accepts full arrays and preserves metadata-only rows without treating the count as data', () => {
    expect(readVariationRows({ variations: { value: [{ key: 'legacy' }] } })).toEqual([{ key: 'legacy' }])
    expect(readVariationRows({ variations: { value: 1, disableFormData: true, rows: [{ id: 'only-id' }] } })).toEqual([{ id: 'only-id' }])
    expect(readVariationRows({})).toEqual([])
  })

  it('reads persisted attribute options for the generator and row picker', () => {
    const fields: FormState = {
      attributes: { value: 1, disableFormData: true, rows: [{ id: 'a' }] },
      'attributes.0.id': { value: 'a' },
      'attributes.0.key': { value: 'color' },
      'attributes.0.usedForVariation': { value: true },
      'attributes.0.options': { value: 2, disableFormData: true, rows: [{ id: 'o1' }, { id: 'o2' }] },
      'attributes.0.options.0.id': { value: 'o1' },
      'attributes.0.options.0.value': { value: 'red' },
      'attributes.0.options.1.id': { value: 'o2' },
      'attributes.0.options.1.value': { value: 'blue' },
    }
    expect(readVariationAttributes(fields)).toEqual([
      { id: 'a', key: 'color', usedForVariation: true, options: [{ id: 'o1', value: 'red' }, { id: 'o2', value: 'blue' }] },
    ])
  })

  it('writes through native row actions and patches only changed fields', () => {
    expect(variationFieldUpdates(mock.fields, [{ index: 0, values: { active: false, price: 1200, id: 'not-written' } }])).toEqual({
      'variations.0.active': { isModified: true, value: false },
    })
    expect(newVariationFields({ id: 'native-id', key: 'manual', active: true })).toEqual({
      key: { isModified: true, value: 'manual' },
      active: { isModified: true, value: true },
    })

    render(<VariationWorkspace schemaPath="products._index-4.variationWorkspace" />)
    fireEvent.click(screen.getAllByRole('button', { name: 'پایین' })[0]!)
    expect(mock.moveFieldRow).toHaveBeenCalledWith({ path: 'variations', moveFromIndex: 0, moveToIndex: 1 })
    fireEvent.click(screen.getAllByRole('button', { name: 'حذف' })[1]!)
    expect(mock.removeFieldRow).toHaveBeenCalledWith({ path: 'variations', rowIndex: 1 })
    expect(mock.setField).toHaveBeenCalledWith('defaultVariationKey', null)
    fireEvent.click(screen.getByRole('button', { name: 'افزودن تنوع دستی' }))
    expect(mock.addFieldRow).toHaveBeenCalledWith(expect.objectContaining({ path: 'variations', rowIndex: 2, schemaPath: 'products._index-4.variations' }))
  })

  it('lets the server clear a deleted default without reviving it from the stored document', async () => {
    const originalDoc = { defaultVariationKey: 'red', variations: [{ key: 'red' }] }
    const args = (data: Record<string, unknown>) => ({ collection: { slug: 'products' }, data, originalDoc, req: {} }) as never
    await expect(validateProductCommerce(args({ defaultVariationKey: null, variations: [] }))).resolves.toEqual({ defaultVariationKey: null, variations: [] })
    await expect(validateProductCommerce(args({ defaultVariationKey: '', variations: [] }))).resolves.toEqual({ defaultVariationKey: '', variations: [] })
    await expect(validateProductCommerce(args({ variations: [] }))).rejects.toThrow('defaultVariationKey')
  })
})
