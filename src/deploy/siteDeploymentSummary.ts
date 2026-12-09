import type { PayloadRequest } from 'payload'

import { platformEnvOutdated } from '@/deploy/environment'
import { updateInfoFor, latestPackageCommit } from '@/deploy/service'
import { readyArtifactForCommit } from '@/deploy/artifacts'
import { idOf } from '@/lib/ids'
import { isProductionMode, needsRedeploy } from '@/lib/deploy/status'

const laneOf = (row: Record<string, unknown>): 'preview' | 'production' =>
  row.lane === 'preview' || row.lane === 'production'
    ? row.lane
    : row.domainMode === 'preview'
      ? 'preview'
      : 'production'

/**
 * The deployment a redeploy starts from: the one serving the customer's domain, else the
 * most recent attempt (a first deploy that failed is the case a "try again" button
 * exists for).
 *
 * With a `lane`, that lane's own rows come first; without it the unscoped order applies.
 * Production is the only lane new rows may use; preview rows are history and are filtered
 * out by the callers that render or redeploy them.
 */
export const redeploySource = (
  site: Record<string, unknown>,
  rows: Record<string, unknown>[],
  lane?: 'preview' | 'production',
): null | Record<string, unknown> => {
  if (lane) {
    const inLane = rows.filter((row) => laneOf(row) === lane)
    const active = idOf(site.activeDeployment)
    const scoped =
      inLane.find((row) => active && String(row.id) === active) ??
      inLane.find((row) => row.status === 'live') ??
      inLane.find((row) => row.status !== 'removed')
    if (scoped) return scoped
  }
  const active = idOf(site.activeDeployment)
  return (
    rows.find((row) => active && String(row.id) === active) ??
    rows.find((row) => row.status === 'live' && isProductionMode(row.domainMode)) ??
    rows.find((row) => row.status === 'live') ??
    rows.find((row) => row.status !== 'removed') ??
    null
  )
}

export type SiteDeploymentSummary = {
  activeCommit: null | string
  activePackageKey: null | string
  activePackageName: null | string
  activeStatus: null | string
  domainMode: null | string
  needsRedeploy: boolean
  /** A live row's application env differs from what a deploy would write now. */
  platformEnvOutdated: boolean
  previewCommit: null | string
  previewOpenUrl: null | string
  previewStatus: null | string
  renderedBy: string
  repository: null | string
  updateAvailable: boolean
  updateLatestCommit: null | string
}

/**
 * The site's recent production rows, newest first. Preview rows are retired history:
 * they are excluded here so no console, summary or redeploy can see one, even on a
 * site whose last 25 deployments were all previews.
 */
export const recentDeployments = async (
  req: PayloadRequest,
  siteId: string,
  limit = 25,
): Promise<Record<string, unknown>[]> => {
  const { docs } = await req.payload.find({
    collection: 'site-deployments',
    depth: 0,
    limit,
    overrideAccess: true,
    req,
    sort: '-createdAt',
    where: {
      and: [
        { site: { equals: siteId } },
        { or: [{ lane: { not_equals: 'preview' } }, { lane: { exists: false } }] },
        { or: [{ domainMode: { not_equals: 'preview' } }, { domainMode: { exists: false } }] },
      ],
    },
  })
  return docs as unknown as Record<string, unknown>[]
}

/** Operator-facing deployment snapshot for Customer 360 — no secrets. */
export const siteDeploymentSummaryFor = async (
  req: PayloadRequest,
  site: Record<string, unknown>,
): Promise<SiteDeploymentSummary> => {
  const siteId = String(site.id)
  const docs = await recentDeployments(req, siteId)
  const source = redeploySource(site, docs)

  const productionLive =
    docs.find(
      (row) =>
        row.status === 'live' &&
        isProductionMode(row.domainMode) &&
        String(row.id) === String(idOf(site.activeDeployment)),
    ) ??
    docs.find((row) => row.status === 'live' && isProductionMode(row.domainMode)) ??
    null

  let packageDoc: null | Record<string, unknown> = null
  const themePackageId = idOf(productionLive?.themePackage ?? source?.themePackage)
  if (themePackageId) {
    packageDoc = (await req.payload.findByID({
      collection: 'theme-packages',
      depth: 0,
      disableErrors: true,
      id: themePackageId,
      overrideAccess: true,
      req,
    })) as null | Record<string, unknown>
  }

  const desiredCommit = packageDoc ? latestPackageCommit(packageDoc) : null
  const latestArtifact =
    packageDoc?.deploymentStrategy === 'registry_image' && desiredCommit
      ? await readyArtifactForCommit(req, String(packageDoc.id), desiredCommit)
      : null
  const update =
    productionLive && packageDoc ? updateInfoFor(productionLive, packageDoc, latestArtifact) : null

  return {
    activeCommit: productionLive?.commitSha ? String(productionLive.commitSha) : null,
    activePackageKey: packageDoc ? String(packageDoc.key ?? '') : null,
    activePackageName: packageDoc ? String(packageDoc.name ?? packageDoc.key ?? '') : null,
    activeStatus: productionLive ? String(productionLive.status ?? '') : null,
    domainMode: productionLive ? String(productionLive.domainMode ?? '') : null,
    needsRedeploy: productionLive ? needsRedeploy(productionLive, site) : false,
    platformEnvOutdated: productionLive ? platformEnvOutdated(productionLive, site) : false,
    previewCommit: null,
    previewOpenUrl: null,
    previewStatus: null,
    renderedBy: String(site.renderedBy ?? 'platform'),
    repository: packageDoc?.repository ? String(packageDoc.repository) : null,
    updateAvailable: update?.updateAvailable === true,
    updateLatestCommit: update?.latestCommit ?? null,
  }
}
