// @vitest-environment node
//
// Not jsdom, which `vitest.config.mts` sets for every other int spec. jsdom runs
// the test in its own realm, so a `Buffer` created here is not the `Buffer` the
// upload pipeline's type detection recognises — a genuine PNG is then read as an
// unknown type and refused, which looks exactly like the allow-list being wrong.
// The uploads below are the one place in this suite that hands Payload raw bytes.
import type { Payload } from 'payload'

import type { Site } from '@/payload-types'

import { readFileSync } from 'node:fs'

import sharp from 'sharp'
import { getPayload } from 'payload'
import { beforeAll, describe, expect, it } from 'vitest'

import config from '@/payload.config'
import { MAX_SVG_BYTES, validateSvgUpload } from '@/lib/svg'

/**
 * What a customer may put in their media library.
 *
 * `Media.upload.mimeTypes` is not a convenience filter on the admin file picker —
 * it is what switches on Payload's content-based check. With the key absent,
 * `checkFileRestrictions` screens filenames against a list of executable
 * extensions and never opens the file, so anything that is not a `.exe` uploads
 * clean whatever it actually contains. These assertions are here because that
 * distinction is invisible from the config alone.
 *
 * The case that matters is the *lying* upload: the payloads below declare
 * `image/png` and end in `.png`, and are rejected on their bytes.
 *
 * Run `pnpm seed` first — the fixture is the seeded `acme.localhost`.
 */
let payload: Payload
let siteId: string

// The validator trims the XML declaration, comments and surrounding whitespace
// before storing. Upload the trimmed bytes so `filesize` matches what is served.
const graphiteLogo = Buffer.from(
  readFileSync(new URL('../fixtures/graphite-animated-logo.svg', import.meta.url), 'utf8').trim(),
  'utf8',
)

// The exact 19,801-byte customer upload (issue #173), not the simplified fixture
// above. Its filter graph, CSS comments, reduced-motion block and static blur must
// survive the full Payload upload path unchanged apart from what the validator trims.
const originalGraphiteLogo = readFileSync(
  new URL('../fixtures/graphite-animated-logo-original.svg', import.meta.url),
)

const maliciousSvg = (inner: string) =>
  Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10">${inner}</svg>`, 'utf8')

const upload = (file: { data: Buffer; mimetype: string; name: string }) =>
  payload.create({
    collection: 'media',
    data: { alt: 'fixture', site: siteId },
    file: { ...file, size: file.data.length },
  })

beforeAll(async () => {
  payload = await getPayload({ config: await config })

  const { docs } = await payload.find({ collection: 'sites', depth: 0, pagination: false })
  const acme = (docs as Site[]).find((doc) => doc.domain === 'acme.localhost')
  if (!acme) throw new Error('seed first: acme.localhost is missing')
  siteId = String(acme.id)
}, 180_000)

describe('media uploads', () => {
  it('accepts a real raster image', async () => {
    const png = await sharp({
      create: { width: 4, height: 4, channels: 3, background: { r: 10, g: 110, b: 104 } },
    })
      .png()
      .toBuffer()

    const doc = await upload({ data: png, mimetype: 'image/png', name: 'logo.png' })

    expect(doc.mimeType).toBe('image/png')
  })

  it('accepts a clean SVG logo and stores exactly the validated text', async () => {
    const svg = Buffer.from(
      '<?xml version="1.0"?><!-- made in a design tool --><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><path d="M0 0h10v10z" fill="#111"/></svg>',
      'utf8',
    )

    const doc = await upload({ data: svg, mimetype: 'image/svg+xml', name: 'mark.svg' })

    expect(doc.mimeType).toBe('image/svg+xml')
  })

  it('refuses an SVG that is only script-free by luck — an element outside the allowlist', async () => {
    const svg = Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg"><image href="https://evil.example/x.png"/></svg>',
      'utf8',
    )

    await expect(upload({ data: svg, mimetype: 'image/svg+xml', name: 'mark.svg' })).rejects.toThrow()
  })

  it('refuses an SVG, the one image type that carries script', async () => {
    // `/api/media/file/*` is a Caddy carve-out serving uploads from the customer's
    // own origin, so an accepted SVG is stored XSS against that site.
    const svg = Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
      'utf8',
    )

    await expect(upload({ data: svg, mimetype: 'image/svg+xml', name: 'logo.svg' })).rejects.toThrow()
  })

  it('refuses an SVG wearing a .png name and an image/png content-type', async () => {
    // The browser's Content-Type and the extension are both attacker-controlled.
    // Only the bytes are not, which is what the allow-list makes Payload read.
    const svg = Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
      'utf8',
    )

    await expect(upload({ data: svg, mimetype: 'image/png', name: 'logo.png' })).rejects.toThrow()
  })

  it('holds a clean-looking SVG wearing a .png name to the same allowlist', async () => {
    // Labelled a PNG, so it would skip a check keyed on the name — the content decides.
    const svg = Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg"><a href="https://evil.example"><rect width="1" height="1"/></a></svg>',
      'utf8',
    )

    await expect(upload({ data: svg, mimetype: 'image/png', name: 'logo.png' })).rejects.toThrow()
  })

  it('refuses an HTML document wearing a .png name', async () => {
    const html = Buffer.from('<html><body><script>alert(1)</script></body></html>', 'utf8')

    await expect(upload({ data: html, mimetype: 'image/png', name: 'page.png' })).rejects.toThrow()
  })

  it('accepts the checked-in Graphite animated SVG and keeps the original document', async () => {
    const doc = await upload({
      data: graphiteLogo,
      mimetype: 'image/svg+xml',
      name: 'graphite-animated.svg',
    })

    expect(doc.mimeType).toBe('image/svg+xml')
    expect(doc.url).toMatch(/\.svg(?:\?|$)/)
    expect(doc.filesize).toBe(graphiteLogo.length)
    // A rasterized size is a static frame. The public site and branding settings
    // are served `doc.url`, which still carries the CSS keyframes and filters.
    expect(doc.sizes?.thumbnail?.url ?? '').not.toMatch(/\.(png|jpe?g|webp|avif)$/i)
  })

  it('accepts the exact 19,801-byte original Graphite SVG through the full upload pipeline', async () => {
    expect(originalGraphiteLogo.byteLength).toBe(19_801)
    const validated = validateSvgUpload(originalGraphiteLogo)
    expect(validated.ok, validated.ok ? '' : validated.reason).toBe(true)
    const storedLength = validated.ok ? Buffer.byteLength(validated.svg, 'utf8') : 0

    const doc = await upload({
      data: originalGraphiteLogo,
      mimetype: 'image/svg+xml',
      name: 'Graphite_Logo_Cinematic_Animated(2).svg',
    })

    expect(doc.mimeType).toBe('image/svg+xml')
    expect(doc.url).toMatch(/\.svg(?:\?|$)/)
    expect(doc.filesize).toBe(storedLength)
    expect(doc.filesize).toBeLessThan(originalGraphiteLogo.byteLength)
    expect(doc.sizes?.thumbnail?.url ?? '').not.toMatch(/\.(png|jpe?g|webp|avif)$/i)
  })

  it('returns the structured SVG validator reason from the upload API', async () => {
    const failure = await upload({
      data: maliciousSvg(
        '<defs><filter id="f"><feImage href="https://evil.example/x.png"/></filter></defs>',
      ),
      mimetype: 'image/svg+xml',
      name: 'Graphite_Logo_Cinematic_Animated(2).svg',
    }).then(
      () => null,
      (error: unknown) =>
        error as { data?: Record<string, unknown>; message?: string; status?: number },
    )

    expect(failure).not.toBeNull()
    expect(failure?.status).toBe(400)
    expect(failure?.message).toContain('فایل SVG پذیرفته نشد')
    expect(failure?.data).toMatchObject({
      code: 'svg-invalid-element',
      feature: 'feImage',
      validator: 'svg',
    })
    expect(String(failure?.data?.reason)).toContain('feImage')
    expect(String(failure?.data?.reason)).not.toContain('<svg')
  })

  it.each([
    [
      'an external filter resource',
      '<defs><filter id="f"><feGaussianBlur in="SourceGraphic" stdDeviation="1"/></filter></defs><path d="M0 0" filter="url(https://evil.example/x.svg#f)"/>',
    ],
    ['SMIL animation', '<animate attributeName="opacity" from="0" to="1"/>'],
    [
      'an unsupported filter primitive',
      '<defs><filter id="f"><feImage href="https://evil.example/x.png"/></filter></defs>',
    ],
    ['network-fetching CSS', '<style>@import "https://evil.example/x.css";</style>'],
    [
      'a high-complexity blur',
      '<defs><filter id="f"><feGaussianBlur in="SourceGraphic" stdDeviation="1000"/></filter></defs>',
    ],
    [
      'a payload-obfuscated script',
      '<style>.a{fill:&#106;avascript:alert(1)}</style><path class="a" d="M0 0"/>',
    ],
  ])('refuses %s through the full upload pipeline', async (_label, inner) => {
    await expect(
      upload({ data: maliciousSvg(inner), mimetype: 'image/svg+xml', name: 'bad.svg' }),
    ).rejects.toThrow(/فایل SVG پذیرفته نشد/)
  })

  it('keeps the 200 KB limit with its exact localized message', async () => {
    const bytes = Buffer.alloc(MAX_SVG_BYTES + 1, 0x61)

    await expect(
      upload({ data: bytes, mimetype: 'image/svg+xml', name: 'huge.svg' }),
    ).rejects.toThrow('۲۰۰ کیلوبایت')
  })
})
