// @vitest-environment node
//
// The rebrand as a testable property, not a one-off sweep.
//
// The old product name reached users from four places that no other test looks at:
// a Payload field default persisted in the database, hand-written Persian copy in
// collection `admin` blocks, the MCP server's advertised metadata, and the e-mail
// sender name. A grep proves the source is clean *today*; these assertions are what
// keeps it clean, and they pin the two properties the migration depends on — the
// exact legacy string it rewrites, and the fact that it touches the platform global
// and nothing tenant-owned.
import { readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'

import type { Payload } from 'payload'
import { getPayload } from 'payload'
import { beforeAll, describe, expect, it } from 'vitest'

import configPromise from '@/payload.config'
import { PlatformSettings } from '@/globals/PlatformSettings'
import { migrations } from '@/migrations'
import * as rebrandMigration from '@/migrations/20261129_120000_bizamiz_rebrand'

const root = path.resolve(import.meta.dirname, '../..')

/**
 * Brand-shaped legacy strings. Deliberately not a bare `eshobe`: compatibility
 * identifiers (`ESHOBE_*`, `@eshobe/site-runtime`, `eshobe.theme.json`,
 * `x-eshobe-*`, `eshobe_live_`, `eshobe-cms`) are supposed to stay.
 */
const LEGACY_BRAND =
  /(?<![\w./@-])Eshobe(?![\w/@-])|اشوبه|ای‌شوب|اشوب‌سی‌ام‌اس|پلتفرم اشوب|سکوی اشوبه/

/**
 * Files allowed to contain a legacy brand string: the migrations already applied
 * (their SQL is history — editing one changes nothing on a live database) and the
 * forward migration that names the old value it rewrites.
 */
const LEGACY_ALLOWED = [/^src\/migrations\//]

const walk = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) return walk(full)
    if (!/\.(ts|tsx|js|jsx|json|md|scss|css)$/.test(entry.name)) return []
    return [full]
  })

const relative = (file: string) => path.relative(root, file).replaceAll('\\', '/')

const configStrings = (value: unknown, found: string[] = []): string[] => {
  if (typeof value === 'string') found.push(value)
  else if (Array.isArray(value)) value.forEach((item) => configStrings(item, found))
  else if (value && typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) {
      // Labels, descriptions and defaults are what a user reads; `name`/`type`
      // are identifiers and are deliberately not collected.
      if (['label', 'description', 'defaultValue', 'helpText'].includes(key)) {
        configStrings(item, found)
      }
    }
  }
  return found
}

type FieldLike = { defaultValue?: unknown; fields?: FieldLike[]; name?: string; tabs?: FieldLike[] }

const findField = (fields: unknown[], name: string): FieldLike | undefined => {
  for (const field of fields) {
    if (!field || typeof field !== 'object') continue
    const candidate = field as FieldLike
    if (candidate.name === name) return candidate
    for (const nested of [candidate.fields, candidate.tabs]) {
      if (!Array.isArray(nested)) continue
      const found = findField(nested, name)
      if (found) return found
    }
  }
  return undefined
}

describe('Bizamiz CMS branding', () => {
  it('ships the new platform name as the editable default', () => {
    const platformName = findField(PlatformSettings.fields, 'platformName')
    expect(platformName?.defaultValue).toBe('بیزامیز')
  })

  it('has no legacy brand in any user-facing field label, description or default', async () => {
    const config = await configPromise
    const strings = [
      ...configStrings(PlatformSettings.fields),
      ...configStrings(
        (config.collections ?? []).map((collection) => ({
          ...collection.admin,
          labels: collection.labels,
        })),
      ),
    ]

    expect(strings.filter((text) => LEGACY_BRAND.test(text))).toEqual([])
  })

  it('puts the product name in the admin document title', async () => {
    const config = await configPromise
    expect(config.admin.meta?.titleSuffix).toBe('Bizamiz CMS')
    // Persian stays the fallback for admin chrome.
    expect(config.i18n.fallbackLanguage).toBe('fa')
  })

  it('wires the Bizamiz graphics to the admin logo and icon slots', async () => {
    const config = await configPromise
    expect(config.admin.components?.graphics).toMatchObject({
      Icon: '@/admin/BizamizGraphics#Icon',
      Logo: '@/admin/BizamizGraphics#Logo',
    })
  })

  it('sends mail as Bizamiz CMS', () => {
    const source = readFileSync(path.join(root, 'src/payload.config.ts'), 'utf8')
    expect(source.match(/defaultFromName: 'Bizamiz CMS'/g)).toHaveLength(2)
    expect(source).not.toContain("defaultFromName: 'Eshobe CMS'")
  })

  it('advertises the Bizamiz CMS MCP server', () => {
    const source = readFileSync(path.join(root, 'src/plugins/mcp.ts'), 'utf8')
    expect(source).toContain("name: 'Bizamiz CMS MCP'")
    expect(source).toContain('This is the Bizamiz CMS content API.')
    expect(source).not.toMatch(/Eshobe/)
  })

  it('leaves no brand-shaped legacy string in source or docs', () => {
    const offenders = [
      ...walk(path.join(root, 'src')),
      ...walk(path.join(root, 'docs')),
      ...['README.md', 'CLAUDE.md'].map((file) => path.join(root, file)),
    ]
      .map(relative)
      .filter((file) => !LEGACY_ALLOWED.some((pattern) => pattern.test(file)))
      .flatMap((file) => {
        const text = readFileSync(path.join(root, file), 'utf8')
        return text
          .split('\n')
          .map((sourceLine, index) => ({ file, line: index, text: sourceLine }))
          .filter(({ text }) => LEGACY_BRAND.test(text))
      })
      .map(({ file, line, text }) => `${file}:${line + 1} ${text.trim()}`)

    expect(offenders).toEqual([])
  })
})

describe('the brand default migration', () => {
  const name = '20261129_120000_bizamiz_rebrand'
  const source = readFileSync(path.join(root, `src/migrations/${name}.ts`), 'utf8')

  let payload: Payload

  beforeAll(async () => {
    payload = await getPayload({ config: await configPromise })
  }, 120_000)

  it('is registered in order', () => {
    const names = migrations.map((migration) => migration.name)
    expect(names).toContain(name)
    // Newer migrations may follow; registration order is what matters.
    expect(names.indexOf(name)).toBeGreaterThan(0)
  })

  it('moves the column default as well as existing rows', () => {
    expect(source).toContain(
      `ALTER TABLE "platform_settings" ALTER COLUMN "platform_name" SET DEFAULT 'بیزامیز'`,
    )
    expect(source).toContain(`SET "platform_name" = 'بیزامیز'`)
    expect(source).toContain(`WHERE "platform_name" = 'اشوبه'`)
  })

  it('only ever touches the platform global, never tenant-owned rows', () => {
    expect(new Set(source.match(/UPDATE\s+"?[\w"]+/g))).toEqual(
      new Set(['UPDATE "platform_settings"']),
    )
    expect(source).not.toMatch(/UPDATE\s+"(sites|users|theme|site_branding|pages|posts|products)"/)
  })

  it('is a no-op on a second run', () => {
    // The rewrite is keyed on the legacy value: once rows hold the new name the
    // WHERE matches nothing, and SET DEFAULT to the same value is idempotent.
    const up = source.slice(
      source.indexOf('export async function up'),
      source.indexOf('export async function down'),
    )
    expect(up.match(/'اشوبه'/g)).toHaveLength(1)
    expect(up).toContain(`WHERE "platform_name" = 'اشوبه'`)
  })

  it('rewrites only the shipped default on a real database, exactly once', async () => {
    const db = payload.db.drizzle
    // The migration never reads `req`; the runner passes one, so the test does too.
    const up = () => rebrandMigration.up({ db, payload, req: undefined as never })
    const currentName = async () =>
      (await payload.findGlobal({ slug: 'platform-settings', depth: 0 })).platformName

    // An operator's own choice is not the shipped default and must survive.
    await payload.updateGlobal({
      slug: 'platform-settings',
      data: { platformName: 'نام انتخابی اپراتور' },
      depth: 0,
      overrideAccess: true,
    })
    await up()
    expect(await currentName()).toBe('نام انتخابی اپراتور')

    // The shipped default is migrated, and a second run changes nothing.
    await payload.updateGlobal({
      slug: 'platform-settings',
      data: { platformName: 'اشوبه' },
      depth: 0,
      overrideAccess: true,
    })
    await up()
    expect(await currentName()).toBe('بیزامیز')
    await up()
    expect(await currentName()).toBe('بیزامیز')

    // The column default moves with the rows, so the next fresh row agrees.
    const { rows } = await payload.db.pool.query(
      `SELECT column_default FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'platform_settings'
          AND column_name = 'platform_name'`,
    )
    expect(String(rows[0]?.column_default)).toContain('بیزامیز')
  })
})
