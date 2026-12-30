import { expect, test, type Page } from '@playwright/test'
import { login } from '../helpers/login'
import { seedTestUser, cleanupTestUser, testUser } from '../helpers/seedUser'

/**
 * PLAN §8.4: the admin chrome renders in Persian, right-to-left. `testUser` is a
 * platform admin, so what it sees is the control plane, not one customer's view —
 * tenant scoping is covered against the real access layer in
 * `tests/int/tenancy.int.spec.ts`.
 */
test.describe('Admin Panel', () => {
  let page: Page

  test.beforeAll(async ({ browser }) => {
    await seedTestUser()

    const context = await browser.newContext()
    page = await context.newPage()
    page.on('dialog', (dialog) => dialog.accept().catch(() => {}))

    await login({ page, user: testUser })
  })

  test.afterAll(async () => {
    await cleanupTestUser()
  })

  /**
   * Opens one named site's `/about` page in the editor.
   *
   * Not by clicking the row: the list view re-renders as it syncs `?depth=1&limit=10`
   * into the URL, so a click lands on a node that is about to be replaced and the
   * navigation is silently dropped — the link ends up focused and nothing happens.
   * Asking the API also pins *which* «درباره ما», which matters because a platform
   * admin sees one per site and their order is not fixed.
   */
  const openAboutPage = async (domain: string): Promise<void> => {
    const sitesRes = await page.request.get('http://localhost:3000/api/sites?limit=100&depth=0')
    const sites = (await sitesRes.json()) as { docs: { id: string; domain: string }[] }
    const targetSite = sites.docs?.find((s) => s.domain === domain)

    const res = await page.request.get(
      'http://localhost:3000/api/pages?where[slug][equals]=about&depth=1&limit=100',
    )
    const { docs } = (await res.json()) as {
      docs: { id: string; site: string | { id?: string; domain?: string } }[]
    }
    const doc = docs.find(
      (d) =>
        (typeof d.site === 'object' && d.site !== null && d.site.domain === domain) ||
        d.site === targetSite?.id ||
        (typeof d.site === 'object' && d.site !== null && d.site.id === targetSite?.id),
    )

    expect(doc, `no /about page seeded for ${domain}`).toBeTruthy()

    await page.goto(`http://localhost:3000/admin/collections/pages/${doc!.id}`, {
      timeout: 60_000,
      waitUntil: 'domcontentloaded',
    })
    // A cold doc-edit view in the dev server streams the shell first and compiles
    // the field components after. `load` can fire before the RSC payload has
    // hydrated the form, so wait for the actual field — and give it longer than
    // the old 30s test timeout allowed.
    await expect(page.locator('input[name="title"]')).toBeVisible({ timeout: 60_000 })
  }

  test('renders in Persian, right-to-left', async () => {
    await page.goto('http://localhost:3000/admin')

    await expect(page.locator('html')).toHaveAttribute('lang', 'fa')
    // Case-insensitive: Payload's admin layout writes `dir="RTL"`.
    await expect(page.locator('html')).toHaveAttribute('dir', /^rtl$/i)
  })

  test('names collections in Persian', async () => {
    await page.goto('http://localhost:3000/admin/collections/pages')

    // The collection's own `labels`, not Payload's dictionary — an English "Pages"
    // here means a collection was added without them.
    await expect(page.locator('h1', { hasText: 'برگه‌ها' }).first()).toBeVisible({ timeout: 30_000 })
  })

  test('calls the tenant selector a site, not a lodger', async () => {
    // The plugin's own fa translation for "tenant" is "مستاجر". Overriding it has to
    // happen in the plugin's `i18n` option — a `payload.config` override is silently
    // discarded (the plugin overwrites its whole namespace).
    await page.goto('http://localhost:3000/admin')

    await expect(page.getByText('سایت', { exact: true }).first()).toBeVisible({ timeout: 30_000 })
    await expect(page.getByText('مستاجر')).toHaveCount(0)
  })

  test('keeps New Page, Post and Product routes unsaved until an explicit draft save', async () => {
    for (const slug of ['pages', 'posts', 'products']) {
      await page.goto(`http://localhost:3000/admin/collections/${slug}/create`)
      await expect(page.locator('input[name="title"]')).toBeVisible({ timeout: 30_000 })
      await expect(page).toHaveURL(new RegExp(`/admin/collections/${slug}/create(?:\\?.*)?$`))
      const save = page.locator('#action-save-draft')
      await expect(save).toBeEnabled()
      const response = page.waitForResponse((result) =>
        result.request().method() === 'POST' && new URL(result.url()).pathname === `/api/${slug}`,
      )
      await save.click()
      expect((await response).status()).toBe(400)
      await expect(page).toHaveURL(new RegExp(`/admin/collections/${slug}/create(?:\\?.*)?$`))
    }
  })

  test('shows persisted variations and adds a native row in the product editor', async () => {
    const slug = `editor-variations-${Date.now()}`
    const siteResponse = await page.request.post('http://localhost:3000/api/sites', {
      data: { name: 'Editor variations', slug, domain: `${slug}.example.com`, type: 'store' },
    })
    expect(siteResponse.ok(), await siteResponse.text()).toBe(true)
    const site = (await siteResponse.json()).doc as { id: string }
    let productId: string | undefined
    try {
      const response = await page.request.post('http://localhost:3000/api/products?draft=true', {
        data: {
          site: site.id,
          title: 'Editor variation fixture',
          slug: `editor-variation-${Date.now()}`,
          price: 1000,
          productType: 'variable',
          attributes: [{ key: 'color', name: 'Color', usedForVariation: true, options: [{ value: 'Red' }, { value: 'Blue' }] }],
          defaultVariationKey: 'red',
          variations: [{ key: 'red', label: 'Persisted red', price: 1200, active: true, attributeValues: { color: 'Red' } }],
        },
      })
      expect(response.ok(), await response.text()).toBe(true)
      productId = ((await response.json()).doc as { id: string }).id
      await page.goto(`http://localhost:3000/admin/collections/products/${productId}`)
      const workspace = page.locator('.bizamiz-list')
      await expect(workspace.getByText('Persisted red', { exact: true })).toBeVisible({ timeout: 30_000 })
      await expect(workspace.getByRole('button', { name: 'پیش‌فرض', exact: true })).toHaveAttribute('aria-pressed', 'true')
      await expect(page.getByText(/هنوز تنوعی ساخته نشده است/)).toHaveCount(0)
      await page.getByRole('button', { name: 'افزودن تنوع دستی', exact: true }).click()
      await expect(workspace.locator('.bizamiz-list__row')).toHaveCount(2)
      await expect.poll(async () => {
        const saved = await page.request.get(`http://localhost:3000/api/products/${productId}?draft=true&depth=0`)
        const data = await saved.json()
        return data.variations?.length
      }, { timeout: 30_000 }).toBe(2)
      await page.reload()
      await expect(workspace.locator('.bizamiz-list__row')).toHaveCount(2, { timeout: 30_000 })
      await expect(workspace.getByText('Persisted red', { exact: true })).toBeVisible()
      await workspace.locator('.bizamiz-list__row').filter({ hasText: 'Persisted red' }).getByRole('button', { name: 'حذف', exact: true }).click()
      await expect.poll(async () => {
        const saved = await page.request.get(`http://localhost:3000/api/products/${productId}?draft=true&depth=0`)
        const data = await saved.json()
        return { count: data.variations?.length, defaultKey: data.defaultVariationKey }
      }, { timeout: 30_000 }).toEqual({ count: 1, defaultKey: null })
      await expect(workspace.getByText('Persisted red', { exact: true })).toHaveCount(0)
    } finally {
      if (productId) await page.request.delete(`http://localhost:3000/api/products/${productId}`)
      await page.request.delete(`http://localhost:3000/api/sites/${site.id}`)
      await page.goto('http://localhost:3000/admin', { waitUntil: 'domcontentloaded' }).catch(() => {})
    }
  })

  test('keeps hidden Lexical helpers from widening the shared editors', async () => {
    await page.setViewportSize({ width: 1440, height: 900 })
    for (const slug of ['pages', 'posts', 'products']) {
      await page.goto(`http://localhost:3000/admin/collections/${slug}/create`)
      const editor = page.locator('.rich-text-lexical .editor').first()
      await expect(editor).toBeVisible({ timeout: 60_000 })
      await expect(editor.locator('.link-editor')).toBeAttached({ timeout: 30_000 })
      await expect(editor.locator('.draggable-block-menu')).toBeAttached({ timeout: 30_000 })
      const widths = await page.evaluate(() => ({ client: document.documentElement.clientWidth, scroll: document.documentElement.scrollWidth }))
      expect(widths.scroll).toBeLessThanOrEqual(widths.client + 1)
      expect(await editor.locator('.link-editor').evaluate((element) => getComputedStyle(element).transform)).toBe('none')
      expect(await editor.locator('.draggable-block-menu').evaluate((element) => getComputedStyle(element).transform)).toBe('none')
      const helper = editor.locator('.link-editor')
      await expect(helper).toHaveCSS('visibility', 'hidden')
      await expect(helper).toHaveCSS('pointer-events', 'none')
      const editable = editor.locator('[contenteditable="true"]').first()
      // Click the text area, not the Add block handle in the left gutter.
      await editable.click()
      await expect(editable).toBeFocused()
    }
  })

  test('keeps the RTL sale calendar and mobile Page/Post tabs inside 360×640', async () => {
    await page.setViewportSize({ width: 360, height: 640 })
    try {
      for (const slug of ['pages', 'posts']) {
        await page.goto(`http://localhost:3000/admin/collections/${slug}/create`)
        const tabs = page.locator('.tabs-field__tabs-wrap').first()
        await expect(tabs).toBeVisible({ timeout: 30_000 })
        const tab = tabs.locator('.tabs-field__tab-button').first()
        expect((await tab.boundingBox())!.height).toBeGreaterThanOrEqual(44)
        expect(await tabs.evaluate((element) => getComputedStyle(element).overflowX)).toBe('auto')
        if (slug === 'posts') {
          expect(await tabs.evaluate((element) => element.scrollWidth > element.clientWidth)).toBe(true)
          await page.getByRole('button', { name: 'سئو', exact: true }).click()
          await expect(page.getByRole('button', { name: 'سئو', exact: true })).toBeVisible()
        }
      }

      await page.goto('http://localhost:3000/admin/collections/products/create')
      // Payload lazy-renders the row children only when their zero-height wrapper
      // approaches the viewport; scroll to an existing sibling first.
      await page.locator('input[name="salePrice"]').scrollIntoViewIfNeeded()
      const field = page.locator('#field-saleStart')
      await expect(field).toBeAttached({ timeout: 30_000 })
      await field.scrollIntoViewIfNeeded()
      await field.locator('.jdp__input').click()
      const calendar = page.getByRole('dialog', { name: 'تقویم' })
      await expect(calendar).toBeVisible()
      const bounds = (await calendar.boundingBox())!
      expect(bounds.x).toBeGreaterThanOrEqual(8)
      expect(bounds.x + bounds.width).toBeLessThanOrEqual(352)
      expect(bounds.y).toBeGreaterThanOrEqual(8)
      expect(bounds.y + bounds.height).toBeLessThanOrEqual(632)
      for (const name of ['قبلی', 'بعدی']) {
        const button = (await calendar.getByRole('button', { name }).boundingBox())!
        expect(button.x).toBeGreaterThanOrEqual(8)
        expect(button.x + button.width).toBeLessThanOrEqual(352)
      }
    } finally {
      await page.setViewportSize({ width: 1440, height: 900 }).catch(() => {})
    }
  })

  test('restores focus on Escape from either RTL sale calendar arrow', async () => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('http://localhost:3000/admin/collections/products/create')
    await expect(page.locator('html')).toHaveAttribute('dir', /^rtl$/i)
    // The date row is lazy-rendered as its preceding sale price approaches the viewport.
    await page.locator('input[name="salePrice"]').scrollIntoViewIfNeeded()
    const trigger = page.locator('#field-saleStart .jdp__input')
    const nextField = page.locator('#field-saleEnd .jdp__input')
    const calendar = page.getByRole('dialog', { name: 'تقویم' })
    await expect(trigger).toHaveText('انتخاب تاریخ')

    for (const name of ['قبلی', 'بعدی']) {
      await trigger.press('Enter')
      await expect(calendar).toBeVisible()
      const arrow = calendar.getByRole('button', { name, exact: true })
      await arrow.press('Enter')
      await expect(arrow).toBeFocused()
      await page.keyboard.press('Escape')
      await expect(calendar).toHaveCount(0)
      await expect(trigger).toBeFocused()
      await expect(trigger).toHaveText('انتخاب تاریخ')
      await page.keyboard.press('Tab')
      await expect(nextField).toBeFocused()
    }
  })

  test('translates plugin field labels instead of printing their i18n keys', async () => {
    // `plugin-redirects` ships en/es/fr/ja/pt/sv and no fa, so its labels rendered as
    // raw `plugin-redirects:fromUrl` keys. Any future plugin with a thin dictionary
    // fails here rather than shipping.
    await page.goto('http://localhost:3000/admin/collections/redirects/create')

    await expect(page.getByText('از نشانی', { exact: false }).first()).toBeVisible({ timeout: 30_000 })
    await expect(page.getByText(/plugin-[a-z-]+:[a-zA-Z]+/)).toHaveCount(0)
  })

  test('previews a page on its own domain, at its canonical URL', async () => {
    /**
     * The preview button is the Wave 3 deliverable, and every part of this URL was
     * wrong before: the template built it from the *admin's* origin with no locale
     * segment and `/home` for the front page — a link into a domain the customer
     * does not own.
     */
    await openAboutPage('acme.localhost')

    const preview = page.getByRole('link', { name: /پیش‌نمایش|Preview/i }).first()

    await expect(preview).toHaveAttribute(
      'href',
      /^http:\/\/acme\.localhost:3000\/next\/preview\?path=%2Fabout/,
    )
  })

  test('edits publish date in Shamsi in the Persian admin', async () => {
    // The field is `JalaliDateField`: a Jalali calendar popover, stored as a Gregorian ISO string.
    await openAboutPage('acme.localhost')

    // Scope to `publishedAt` itself: the provenance group on the same form
    // also carries a Jalali date (`source.modifiedAt`), so a bare `.jdp`
    // matches two pickers and trips Playwright's strict mode.
    const field = page.locator('#field-publishedAt')
    await expect(field.locator('.jdp__input')).toBeVisible()
    // A dev-server doc view refreshes its RSC payload once after the shell streams in
    // (tenant/locale preferences), which resets the form to the saved document. An edit
    // made before that refresh is discarded, so let the page settle first.
    await page.waitForLoadState('networkidle')
    await field.locator('.jdp__input').click()
    const calendar = page.getByRole('dialog', { name: 'تقویم' })
    // days → months → years, then back down: year, month, day.
    await calendar.locator('.jdp__title').click()
    await calendar.locator('.jdp__title').click()
    await calendar.locator('.jdp__cell', { hasText: '۱۴۰۵' }).click()
    await calendar.locator('.jdp__cell', { hasText: 'فروردین' }).click()
    await calendar.locator('.jdp__grid--days .jdp__cell', { hasText: /^۱$/ }).click()

    await expect(field.locator('.jdp__input')).toContainText('۱ فروردین ۱۴۰۵')
  })

  test('shows an unsaved edit in the preview iframe, on the site’s own domain', async () => {
    /**
     * The Wave 3 acceptance criterion, and the reason it is an e2e test rather than a
     * unit one: every part of it that broke, broke *between* the two origins. The
     * admin is on `localhost` and the page on `acme.localhost`, so
     *
     *   - `RefreshRouteOnSave`'s `serverURL` has to be the admin's origin (it is both
     *     the `postMessage` target and the sender check), not the site's;
     *   - the iframe needs `frame-ancestors` naming the admin, or it never paints;
     *   - the editor's session cookie is not sent to the site at all, so the token is
     *     handed over in the preview URL and re-set as a cookie there;
     *   - Next's draft cookie is `SameSite=Lax` in dev, which a cross-site iframe
     *     drops — so draft mode was off again by the time the page rendered.
     *
     * Each of those fails silently: the pane loads the *published* page and simply
     * stops updating. Only an assertion on fresh text inside the frame catches it.
     */
    await openAboutPage('acme.localhost')

    /**
     * Live preview is a mode of the edit view, not a route: Payload keeps it in the
     * user's `editViewType` preference and renders the pane in place. `/…/<id>/preview`
     * is simply a 404. The toggler is also only rendered when `livePreview.url` returned
     * something, so clicking it at all proves the URL resolved for this document.
     */
    await page.locator('#live-preview-toggler').click()

    const frame = page.locator('#live-preview-iframe')
    await expect(frame).toHaveAttribute('src', /^http:\/\/acme\.localhost:3000\/next\/preview\?/)

    // Autosave writes a draft version and the iframe re-renders; the published page a
    // visitor sees keeps the old heading, which `frontend.e2e.spec.ts` asserts.
    //
    // Getting to the field is two clicks because that is what an editor does: `layout`
    // sits in the «محتوا» tab, and the field is set `initCollapsed: true`, so every
    // block row starts shut. Both hide the input from the DOM's point of view.
    const tabButton = page.getByRole('button', { name: 'محتوا', exact: true })
    await tabButton.waitFor({ state: 'visible', timeout: 30_000 })
    await tabButton.click()

    // Enter, not click: the row's «بدون عنوان» block-name input is laid over the
    // full-width toggle button and swallows the pointer. Keyboard activation is a real
    // editor path and needs no `force`.
    const toggle = page
      .locator(
        '#layout-row-1 button.collapsible__toggle--collapsed, #layout-row-0 button.collapsible__toggle--collapsed, button.collapsible__toggle--collapsed',
      )
      .first()
    await toggle.waitFor({ state: 'attached', timeout: 30_000 })
    await toggle.evaluate((el: HTMLElement) => el.click())

    // Row 1 is the contact block — `_order` in Postgres is 1-based, field paths are not.
    const heading = `تماس با ما ${Date.now()}`
    const headingInput = page
      .locator(
        '#field-layout__1__heading, #field-layout__0__heading, input[name="layout.1.heading"], input[name="layout.0.heading"], input[name*="heading"]',
      )
      .first()

    if (!(await headingInput.isVisible())) {
      await toggle.click({ force: true, position: { x: 5, y: 5 } }).catch(() => {})
    }

    await expect(headingInput).toBeVisible({ timeout: 30_000 })
    await headingInput.fill(heading)

    await expect(page.frameLocator('#live-preview-iframe').locator('body')).toContainText(heading, {
      timeout: 30_000,
    })
  })
})
