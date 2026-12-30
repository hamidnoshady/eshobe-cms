import { expect, test } from '@playwright/test'
import { join } from 'node:path'

const viewports = [
  { width: 360, height: 640 },
  { width: 768, height: 1024 },
  { width: 1440, height: 900 },
]

const productEditor = '/admin/collections/products/create'

test('RTL Product editor restores Sale Start focus on Escape from either month arrow', async ({ context, page, baseURL }) => {
  // The smoke uses only the local editor and never writes a Product. Block external
  // requests and non-read browser requests except the synthetic login itself.
  await context.route('**/*', (route) => {
    const request = route.request()
    const url = new URL(request.url())
    const login = request.method() === 'POST' && url.pathname === '/api/users/login'
    const read = ['GET', 'HEAD', 'OPTIONS'].includes(request.method())
    return url.origin === baseURL && (read || login) ? route.continue() : route.abort()
  })

  await page.goto('/admin/login')
  await page.locator('#field-email').fill(process.env.FOCUS_USER_EMAIL)
  await page.locator('#field-password').fill(process.env.FOCUS_USER_PASSWORD)
  await page.locator('button[type="submit"]').click()
  await page.waitForURL((url) => url.origin === baseURL && url.pathname === '/admin', { timeout: 60_000 })

  for (const viewport of viewports) {
    const size = `${viewport.width}x${viewport.height}`
    await test.step(size, async () => {
      await page.setViewportSize(viewport)
      await page.goto(productEditor)
      await expect(page).toHaveURL(new URL(productEditor, baseURL).href)
      await expect(page.locator('html')).toHaveAttribute('dir', /^rtl$/i)

      // Payload lazy-renders the date row as the sale price enters the viewport.
      await page.locator('input[name="salePrice"]').scrollIntoViewIfNeeded({ timeout: 30_000 })
      const trigger = page.locator('#field-saleStart .jdp__input')
      const saleEnd = page.locator('#field-saleEnd .jdp__input')
      const calendar = page.getByRole('dialog', { name: 'تقویم' })
      await expect(trigger).toHaveText('انتخاب تاریخ')
      await trigger.scrollIntoViewIfNeeded()

      for (const name of ['قبلی', 'بعدی']) {
        await trigger.press('Enter')
        await expect(calendar).toBeVisible()
        const monthTitle = calendar.locator('.jdp__title')
        await expect(monthTitle).toBeVisible()
        const month = await monthTitle.innerText()
        const arrow = calendar.getByRole('button', { name, exact: true })
        await arrow.press('Enter')
        await expect(monthTitle).not.toHaveText(month)
        await expect(arrow).toBeFocused()
        await page.keyboard.press('Escape')
        await expect(calendar).toHaveCount(0)
        await expect(trigger).toBeFocused()
        await expect(trigger).toHaveText('انتخاب تاریخ')
        if (name === 'بعدی') {
          await expect(trigger).toBeInViewport()
          await page.screenshot({
            path: join(process.env.FOCUS_EVIDENCE_DIR, `focus-${size}.png`),
            animations: 'disabled',
          })
        }
        await page.keyboard.press('Tab')
        await expect(saleEnd).toBeFocused()
      }
    })
  }
})
