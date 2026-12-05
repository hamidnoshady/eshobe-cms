import type { ThemeManifest } from '@/lib/deploy/manifest'
import { deployOrigin } from '@/lib/deploy/previewUrl'
import { showcaseToken } from './token'

export type ShowcaseEnvVariable = { isBuildTime?: boolean; key: string; value: string }

/**
 * The environment a showcase theme receives.
 *
 * Deliberately different from a tenant deployment: no site key, no receipt secret,
 * no revalidate secret, no POS/Woo credentials. The only credential is a signed
 * showcase token that the proxy turns into read-only dataset requests.
 */
export const buildShowcaseEnvironment = (input: {
  dataset: { currency: string; defaultLocale: string; key: string; locales: string[]; siteType: string; version: number }
  hostname: string
  manifest: ThemeManifest
  showcaseId: string
}): { errors: string[]; variables: ShowcaseEnvVariable[] } => {
  const { dataset, hostname, manifest, showcaseId } = input
  const errors: string[] = []
  const cmsUrl = (process.env.DEPLOY_CMS_URL || process.env.NEXT_PUBLIC_SERVER_URL || '').replace(/\/+$/, '')
  if (!cmsUrl) errors.push('نشانی CMS برای اجرای دمو مشخص نیست (DEPLOY_CMS_URL / NEXT_PUBLIC_SERVER_URL).')
  if (!showcaseId) errors.push('شناسهٔ دمو مشخص نیست.')
  if (!manifest.build.port) errors.push('پورت پوسته در مانیفست مشخص نیست.')

  const variables: ShowcaseEnvVariable[] = [
    { key: 'ESHOBE_CMS_URL', value: cmsUrl },
    { key: 'ESHOBE_SITE_DOMAIN', value: hostname },
    { key: 'ESHOBE_PUBLIC_ORIGIN', value: deployOrigin(hostname) },
    { key: 'ESHOBE_SITE_ID', value: `showcase:${showcaseId}` },
    { key: 'ESHOBE_SITE_TYPE', value: dataset.siteType },
    { key: 'ESHOBE_DEFAULT_LOCALE', value: dataset.defaultLocale },
    { key: 'ESHOBE_LOCALES', value: dataset.locales.join(',') },
    { key: 'ESHOBE_CURRENCY', value: dataset.currency },
    { key: 'ESHOBE_CONTRACT_VERSION', value: '1' },
    { key: 'ESHOBE_SHOWCASE', value: 'true' },
    { key: 'ESHOBE_SHOWCASE_DATASET', value: dataset.key },
    { key: 'ESHOBE_SHOWCASE_REVISION', value: String(dataset.version) },
    // Runtime-only, exactly like a site key: a token baked into a build layer
    // outlives the showcase it names.
    { isBuildTime: false, key: 'ESHOBE_API_KEY', value: showcaseToken(showcaseId, dataset.key) },
  ]

  // A theme that declares optional env keys gets a harmless empty value instead of
  // inheriting a platform secret. The manifest remains the allowlist.
  for (const entry of manifest.env) {
    if (entry.source !== 'platform') continue
    if (variables.some((variable) => variable.key === entry.key)) continue
    variables.push({ key: entry.key, value: '' })
  }

  return { errors, variables }
}
