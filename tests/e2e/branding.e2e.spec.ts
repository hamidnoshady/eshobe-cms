import { expect, test } from '@playwright/test'

import { login } from '../helpers/login'

/**
 * The rebrand where a user actually meets it: the admin panel.
 *
 * `tests/int/branding.int.spec.ts` pins the config, the source and the migration.
 * What it cannot see is the rendered surface — the document title Payload builds
 * from `admin.meta.titleSuffix`, and the value an operator sees in the brand field
 * on a database that was never branded before. Both are checked here, in the two
 * roles that read the panel: a platform admin (who owns the brand default) and a
 * tenant owner (who must never be shown the old name, and whose own site name is
 * not touched).
 *
 * Run `pnpm seed` first. The seed users live on `@bizamiz.test`.
 */
const base = 'http://localhost:3000'

test.describe('CMS brand in the admin panel', () => {
  test('a platform admin sees Bizamiz CMS, and the brand default is the new name', async ({
    page,
  }) => {
    await login({ page, user: { email: 'admin@bizamiz.test', password: 'test1234' } })

    await expect(page).toHaveTitle(/Bizamiz CMS/)

    await page.goto(`${base}/admin/globals/platform-settings`)
    await expect(page.locator('#field-platformName')).toHaveValue('بیزامیز', {
      timeout: 60_000,
    })

    // The old brand is gone from every rendered string, including help text.
    await expect(page.locator('body')).not.toContainText('اشوبه')
  })

  test('a tenant owner sees the product name and their own site, not the old brand', async ({
    page,
  }) => {
    await login({ page, user: { email: 'acme@bizamiz.test', password: 'test1234' } })

    await expect(page).toHaveTitle(/Bizamiz CMS/)
    await expect(page.locator('body')).not.toContainText('اشوبه')
    // Tenant branding is theirs: the seeded site name is untouched by the rebrand.
    await expect(page.locator('body')).toContainText('آکمه')
  })

  test('the English admin shows the same product name', async ({ page, context }) => {
    // Persian is seeded when the cookie is absent; the account's own language
    // selector writes this cookie, so setting it is what an English editor has.
    await context.addCookies([{ name: 'payload-lng', value: 'en', url: base }])

    await login({ page, user: { email: 'admin@bizamiz.test', password: 'test1234' } })

    await expect(page.locator('html')).toHaveAttribute('lang', 'en')
    await expect(page).toHaveTitle(/Bizamiz CMS/)
    await expect(page.locator('body')).not.toContainText(/Eshobe/i)
  })
})
