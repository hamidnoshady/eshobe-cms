/* THIS FILE WAS GENERATED AUTOMATICALLY BY PAYLOAD.
 * LOCAL ADDITION: the generateMetadata wrapper below is an additive fix for Payload
 * 3.90's missing metadata resolution for custom collection views; see
 * src/admin/customCollectionViewMetadata.ts. Keep the wrapper when regenerating. */
/* DO NOT MODIFY IT BECAUSE IT COULD BE REWRITTEN AT ANY TIME. */
import type { Metadata } from 'next'

import config from '@payload-config'
import { RootPage, generatePageMetadata } from '@payloadcms/next/views'

import { customCollectionViewMetadata } from '@/admin/customCollectionViewMetadata'
import { importMap } from '../importMap'

type Args = {
  params: Promise<{
    segments: string[]
  }>
  searchParams: Promise<{
    [key: string]: string | string[]
  }>
}

export const generateMetadata = async ({ params, searchParams }: Args): Promise<Metadata> =>
  // Payload 3.90 does not resolve metadata for custom collection views (the page
  // itself renders). This wrapper restores the view's own title/breadcrumb metadata
  // for routes such as /collections/storage-connections/infrastructure/storage.
  (await customCollectionViewMetadata({ config, params })) ??
  generatePageMetadata({ config, params, searchParams })

const Page = ({ params, searchParams }: Args) =>
  RootPage({ config, params, searchParams, importMap })

export default Page
