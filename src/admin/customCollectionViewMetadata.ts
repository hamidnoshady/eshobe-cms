import type { Metadata } from 'next'
import type { SanitizedConfig } from 'payload'

type Args = {
  config: Promise<SanitizedConfig>
  params: Promise<{ segments: string[] }>
}

type CustomCollectionView = {
  Component?: unknown
  meta?: {
    description?: string
    title?: string
  }
  path?: string
}

const stripTrailingSlash = (value: string): string =>
  value.length > 1 ? value.replace(/\/+$/, '') : value

/**
 * Payload 3.90 resolves metadata for custom **top-level** views but not for custom
 * views registered on a collection: `generatePageMetadata` falls through to the
 * document-view branch and serves the framework's 404 title. The page itself
 * renders correctly (`getRouteData` does understand these views), which is the
 * worst combination — a working screen that claims it was not found.
 *
 * This additive wrapper runs before Payload's resolver and returns the view's own
 * `meta` when the current route matches a collection view's `path`. It is kept in
 * app code, not in the generated page, so `payload generate:importmap` does not
 * need to know about it. Keep the comparison in step with
 * `getCustomCollectionViewByRoute` if a view ever uses dynamic segments.
 */
export const customCollectionViewMetadata = async ({
  config: configPromise,
  params: paramsPromise,
}: Args): Promise<Metadata | undefined> => {
  const config = await configPromise
  const { segments = [] } = await paramsPromise

  if (segments[0] !== 'collections' || !segments[1]) return undefined

  const collection = config.collections.find((candidate) => candidate.slug === segments[1])
  const views = collection?.admin?.components?.views
  if (!views || typeof views !== 'object') return undefined

  const currentRoute = stripTrailingSlash(`/${segments.join('/')}`)

  for (const [key, rawView] of Object.entries(views)) {
    if (key === 'edit' || key === 'list') continue
    const view = rawView as CustomCollectionView
    if (typeof view?.path !== 'string' || !view.Component) continue

    const viewRoute = stripTrailingSlash(`/collections/${collection.slug}${view.path}`)
    if (viewRoute !== currentRoute) continue

    const title = view.meta?.title
    if (!title) return undefined

    const suffix = config.admin.meta?.titleSuffix
    const fullTitle = suffix ? `${title} ${suffix}` : title

    return {
      description: view.meta?.description,
      openGraph: { title: fullTitle },
      title: fullTitle,
    }
  }

  return undefined
}
