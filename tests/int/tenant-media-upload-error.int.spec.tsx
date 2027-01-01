import type { UploadFieldClientProps } from 'payload'

import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { TenantMediaUploadField } from '@/admin/fields/TenantMediaUploadField'

const ui = vi.hoisted(() => ({
  closeModal: vi.fn(),
  openModal: vi.fn(),
  setValue: vi.fn(),
  value: null as unknown,
}))

vi.mock('@payloadcms/ui', () => ({
  Banner: ({ children }: { children?: React.ReactNode; type?: string }) => (
    <div data-testid="banner">{children}</div>
  ),
  BulkUploadProvider: ({ children }: { children?: React.ReactNode }) => <>{children}</>,
  Button: ({
    children,
    disabled,
    extraButtonProps,
    onClick,
  }: {
    children?: React.ReactNode
    disabled?: boolean
    extraButtonProps?: Record<string, unknown>
    onClick?: () => void
  }) => (
    <button disabled={disabled} onClick={onClick} type="button" {...extraButtonProps}>
      {children}
    </button>
  ),
  CheckboxInput: () => null,
  Drawer: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
  SelectInput: () => null,
  TextInput: () => null,
  UploadInput: () => null,
  useAuth: () => ({ permissions: { collections: { media: { create: true } } } }),
  useConfig: () => ({ config: { routes: { api: '/api' }, serverURL: '' } }),
  useDocumentForm: () => ({
    getDataByPath: (path: string) => (path === 'site' ? 'site-1' : undefined),
  }),
  useDrawerSlug: (prefix: string) => prefix,
  useField: () => ({
    customComponents: {},
    disabled: false,
    filterOptions: undefined,
    path: 'logo',
    setValue: ui.setValue,
    showError: false,
    value: ui.value,
  }),
  useLocale: () => ({ code: 'fa' }),
  useModal: () => ({
    closeModal: ui.closeModal,
    isModalOpen: (slug: string) => slug === 'tenant-media-logo',
    openModal: ui.openModal,
  }),
}))

vi.mock('payload/shared', () => ({
  formatAdminURL: ({ apiRoute, path }: { apiRoute: string; path: string }) =>
    `${apiRoute}${path}`,
}))

const fieldProps = {
  field: { admin: {}, label: 'لوگو', name: 'logo', relationTo: 'media', type: 'upload' },
  path: 'logo',
} as unknown as UploadFieldClientProps

const uploadResponse = (body: unknown, status: number) =>
  new Response(JSON.stringify(body), {
    headers: { 'content-type': 'application/json' },
    status,
  })

beforeEach(() => {
  vi.clearAllMocks()
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('TenantMediaUploadField — real server error in the picker', () => {
  it('shows the validator reason for the rejected SVG and the failed filename', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (init?.method === 'POST' && url.endsWith('/api/media')) {
        return uploadResponse(
          {
            errors: [
              {
                data: {
                  code: 'svg-invalid-element',
                  feature: 'filter',
                  reason: 'عنصر «filter» در SVG مجاز نیست.',
                  validator: 'svg',
                },
                message: 'فایل SVG پذیرفته نشد: عنصر «filter» در SVG مجاز نیست.',
                name: 'APIError',
              },
            ],
          },
          400,
        )
      }
      return uploadResponse({ docs: [], totalPages: 1 }, 200)
    })
    vi.stubGlobal('fetch', fetchMock)

    render(<TenantMediaUploadField {...fieldProps} />)

    const input = await screen.findByLabelText('بارگذاری در این پوشه')
    const file = new File(['<svg xmlns="http://www.w3.org/2000/svg"/>'], 'Graphite_Logo(2).svg', {
      type: 'image/svg+xml',
    })
    Object.defineProperty(input, 'files', { configurable: true, value: [file] })
    fireEvent.change(input)

    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('فایل SVG پذیرفته نشد:')
    expect(alert.textContent).toContain('filter')
    expect(alert.textContent).toContain('Graphite_Logo(2).svg')
    expect(alert.textContent).not.toContain('نوع و اندازهٔ فایل')

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/media',
        expect.objectContaining({ credentials: 'include', method: 'POST' }),
      )
    })
  })

  it('shows the localized network message when the upload request fails', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (init?.method === 'POST' && url.endsWith('/api/media')) {
        throw new TypeError('Failed to fetch')
      }
      return uploadResponse({ docs: [], totalPages: 1 }, 200)
    })
    vi.stubGlobal('fetch', fetchMock)

    render(<TenantMediaUploadField {...fieldProps} />)

    const input = await screen.findByLabelText('بارگذاری در این پوشه')
    const file = new File(['<svg xmlns="http://www.w3.org/2000/svg"/>'], 'offline.svg', {
      type: 'image/svg+xml',
    })
    Object.defineProperty(input, 'files', { configurable: true, value: [file] })
    fireEvent.change(input)

    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('ارتباط با سرور برقرار نشد')
    expect(alert.textContent).toContain('offline.svg')
  })
})
