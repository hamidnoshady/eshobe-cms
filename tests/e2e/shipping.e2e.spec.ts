import { expect, test, type Page } from '@playwright/test'

import { login } from '../helpers/login'
import { cleanupTestUser, seedTestUser, testUser } from '../helpers/seedUser'

/**
 * Shipping is an owner surface first: the list and edit screens must live inside the
 * native Payload shell, and the public quote must be reachable by a deployed theme's
 * site key. The deeper pricing matrix and tenant isolation live in
 * `tests/int/shipping.int.spec.ts`; this spec is the browser-level smoke that the
 * collection is really in the admin, the custom preview field really renders, and the
 * quote endpoint is really reachable over HTTP.
 */
test.describe('Retail shipping', () => {
  let page: Page
  let siteId = ''
  let methodId = ''
  const methodName = `پست آزمایشی ${Date.now().toString().slice(-6)}`

  test.beforeAll(async ({ browser }) => {
    await seedTestUser()
    const context = await browser.newContext()
    page = await context.newPage()
    await login({ page, user: testUser })

    const sites = await page.request.get(
      'http://localhost:3000/api/sites?where[domain][equals]=shop.localhost&limit=1&depth=0',
    )
    const body = (await sites.json()) as { docs?: { id: string }[] }
    siteId = String(body.docs?.[0]?.id ?? '')
    expect(siteId).toBeTruthy()
  })

  test.afterAll(async () => {
    if (methodId) {
      await page.request.patch(`http://localhost:3000/api/shipping-methods/${methodId}`, {
        data: { active: false, archived: true },
      })
    }
    const stores = await page.request.get(
      `http://localhost:3000/api/store?where[site][equals]=${siteId}&limit=1&depth=0`,
    )
    const store = (await stores.json()) as { docs?: { id: string }[] }
    if (store.docs?.[0]?.id) {
      await page.request.patch(`http://localhost:3000/api/store/${store.docs[0].id}`, {
        data: { shipping: { enabled: false } },
      })
    }
    await cleanupTestUser()
  })

  test('renders the native Payload list and edit views with the preview field', async () => {
    const created = await page.request.post('http://localhost:3000/api/shipping-methods', {
      data: {
        availabilityMode: 'all',
        freeShippingPolicy: 'threshold',
        freeShippingThreshold: 2000000,
        name: methodName,
        packagingFee: 30000,
        shippingFee: 80000,
        site: siteId,
      },
    })
    expect(created.status()).toBe(201)
    const doc = (await created.json()) as { doc?: { active?: boolean; id?: string } }
    methodId = String(doc.doc?.id ?? '')
    expect(methodId).toBeTruthy()
    // The hook, not the client, is the rule: a new method starts inactive.
    expect(doc.doc?.active).toBe(false)

    await page.goto('http://localhost:3000/admin/collections/shipping-methods', {
      timeout: 60_000,
      waitUntil: 'domcontentloaded',
    })
    await expect(page.getByText(methodName).first()).toBeVisible({ timeout: 60_000 })

    await page.goto(`http://localhost:3000/admin/collections/shipping-methods/${methodId}`, {
      timeout: 60_000,
      waitUntil: 'domcontentloaded',
    })
    await expect(page.locator('input[name="name"]')).toHaveValue(methodName, {
      timeout: 60_000,
    })
    await expect(page.getByText('پیش‌نمایش با مقصد و سبد نمونه')).toBeVisible({
      timeout: 60_000,
    })
    await expect(page.getByRole('button', { name: 'تکثیر' })).toBeVisible({ timeout: 60_000 })
  })

  test('enables shipping and quotes it through a site key without a Host header', async () => {
    await page.request.patch(`http://localhost:3000/api/shipping-methods/${methodId}`, {
      data: { active: true },
    })

    const stores = await page.request.get(
      `http://localhost:3000/api/store?where[site][equals]=${siteId}&limit=1&depth=0`,
    )
    const storeBody = (await stores.json()) as { docs?: { id: string }[] }
    const storeId = storeBody.docs?.[0]?.id
    expect(storeId).toBeTruthy()
    const enabled = await page.request.patch(
      `http://localhost:3000/api/store/${storeId}`,
      { data: { shipping: { enabled: true } } },
    )
    expect(enabled.ok()).toBe(true)

    const keyResponse = await page.request.post('http://localhost:3000/api/api-keys/issue', {
      data: { name: 'shipping-e2e', role: 'site', siteId },
    })
    expect(keyResponse.status()).toBe(201)
    const keyBody = (await keyResponse.json()) as { key?: string }
    expect(keyBody.key).toBeTruthy()

    const products = await page.request.get(
      'http://localhost:3000/api/products?where[site][equals]=' +
        siteId +
        '&limit=20&depth=0',
    )
    const productBody = (await products.json()) as {
      docs?: { _status?: string; id: string; inventory?: number; trackInventory?: boolean }[]
    }
    const product = productBody.docs?.find(
      (row) =>
        row._status === 'published' &&
        (row.trackInventory !== true || (row.inventory ?? 0) > 0),
    )
    const productId = String(product?.id ?? '')
    expect(productId).toBeTruthy()

    const quote = await page.request.post(
      'http://localhost:3000/api/checkout/shipping-quote',
      {
        data: {
          cityId: 'te-10',
          items: [{ product: productId, quantity: 1 }],
          provinceId: 'te',
        },
        headers: { Authorization: `Bearer ${keyBody.key}` },
      },
    )
    expect(quote.status()).toBe(200)
    const quoteBody = (await quote.json()) as {
      methods?: { methodId: string; shippingFee: number }[]
      shippingEnabled?: boolean
    }
    expect(quoteBody.shippingEnabled).toBe(true)
    expect(quoteBody.methods?.some((row) => row.methodId === methodId)).toBe(true)
    expect(quoteBody.methods?.find((row) => row.methodId === methodId)?.shippingFee).toBe(80000)
  })
})
