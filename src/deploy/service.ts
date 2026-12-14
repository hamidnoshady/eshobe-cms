import type { PayloadRequest, Where } from 'payload'

import { normalizeDomain, siteHostnames, verifiedAliasHostnames } from '@/lib/domains'

import {
  encryptDeploySecret,
  decryptDeploySecret,
  generateRevalidateSecret,
} from '@/lib/deploy/crypto'
import { isUuid, idOf } from '@/lib/ids'
import {
  isSafeGitRef,
  parseRepository,
  parseThemeManifest,
  type ThemeManifest,
} from '@/lib/deploy/manifest'
import {
  ACTIVE_DEPLOYMENT_STATUSES,
  STALE_DOMAIN_MESSAGE,
  canTransition,
  holdsApplication,
  isProductionMode,
  applicationHostOf,
  type DeploymentStatus,
  type DomainMode,
} from '@/lib/deploy/status'
import { resolveEntitlement } from '@/platform/entitlements'
import { applyThemeDesignDefaults } from '@/platform/saas-report'
import { emitPlatformEvent } from '@/platform/webhooks'
import { readDeployTargetToken } from '@/collections/hooks/deploySecrets'
import {
  CoolifyClient,
  boundedLabel,
  hostOfDomain,
  scrubDetail,
  type DeployTarget,
} from './coolify'
import { buildEnvironment } from './environment'
import { resolveCommitSha } from './github'
import { requestThemeRoutesRegeneration } from './routing'
import {
  claimBindingProvisioning,
  coolifyTargetForBinding,
  ensureThemeBinding,
  laneForDeployment,
  persistBindingApp,
  releaseBindingProvisioning,
  resolveBindingAppUuid,
} from './bindings'
import { bindingAppName } from '@/lib/deploy/appIdentity'
import { resolveDeployMode, type DeploymentLane } from '@/lib/deploy/lane'
import { deployOrigin } from '@/lib/deploy/previewUrl'
import { artifactByIdForPackage, readyArtifactForCommit } from './artifacts'
import { placementForLane, resolveDeploymentPlan } from './plan'

/**
 * The deploy service — everything between "an operator picked a theme for a site"
 * and "it is serving".
 *
 * ## Why this runs in the jobs queue and not in a request handler
 *
 * A Coolify build takes minutes. `POST /api/platform/sites/:id/deployment` validates,
 * writes a `queued` row and answers 202; `advanceDeployments` (src/deploy/task.ts)
 * picks the row up and walks it through `advanceDeployment` below. An endpoint that
 * waited would time out behind Caddy, and the operator would be left with a spinner
 * and a half-created application nothing in the CMS knows about.
 *
 * ## The invariant every step is arranged around
 *
 * **A failed theme deploy must never take a live site down.** The site keeps being
 * served by whatever served it before — the built-in renderer, or the previous
 * deployment — until a new one has actually answered a health check. `sites.renderedBy`
 * flips at the very end, after verification, and `failed` is a state that touches
 * nothing but this row.
 *
 * The second invariant, cheaper to state and more expensive to miss: **`appUuid` is
 * persisted before anything else can fail.** An orphaned Coolify application with no
 * row pointing at it is the one state that costs a human being an afternoon.
 *
 * ## One application per (site, theme, production|preview)
 *
 * The application name is deterministic (`coolifyAppName`), so a redeploy, a rollback
 * or a retry after a lost create response reuses the application instead of making a
 * second one. Two consequences are handled here rather than left to chance: a reused
 * application is re-pointed at the new commit and hostnames before it is built, and a
 * superseded row that shares the new row's application is marked stopped *without*
 * stopping the application the new row now runs on. Preview deployments get their own
 * application and hostname, so a rehearsal never rebuilds production's container.
 */

export type DeployOutcome = { deploymentId: string; ok: true } | { message: string; ok: false }

/** Truncate and scrub anything on its way to a field an admin will read. */
const logLine = (value: unknown): string => scrubDetail(value, 4000)

const isCommitSha = (value: unknown): value is string => /^[0-9a-f]{40}$/i.test(String(value ?? ''))

/**
 * Write a status, refusing an illegal move.
 *
 * The refusal is logged rather than thrown: a job that crashes mid-transition leaves
 * a row stuck in `building` forever, which is worse than a row whose last legal state
 * is recorded with a warning beside it.
 */
export const setDeploymentStatus = async (
  req: PayloadRequest,
  deploymentId: string,
  status: DeploymentStatus,
  extra: Record<string, unknown> = {},
): Promise<boolean> => {
  const current = await req.payload.findByID({
    collection: 'site-deployments',
    depth: 0,
    disableErrors: true,
    id: deploymentId,
    overrideAccess: true,
    req,
  })

  if (!current) return false

  const from = (current as { status?: unknown }).status

  if (!canTransition(from, status)) {
    req.payload.logger.warn({
      msg: `deployment ${deploymentId}: refused ${String(from)} → ${status}`,
    })
    return false
  }

  try {
    await req.payload.update({
      collection: 'site-deployments',
      data: { ...extra, status },
      depth: 0,
      id: deploymentId,
      overrideAccess: true,
      req,
    })
    return true
  } catch (error) {
    /**
     * The read above proves the row existed a moment ago, not that it still does. A
     * deploy runs for minutes and an operator can delete its row mid-flight; when they
     * do, the remaining status writes have nothing to write to.
     *
     * This is a status *update* — it carries no work of its own, and the deploy that
     * called it is either finishing or already lost. Throwing here would turn a row
     * the operator deliberately removed into an unhandled rejection in the jobs queue,
     * so it is logged and swallowed.
     */
    req.payload.logger.warn({
      err: error,
      msg: `deployment ${deploymentId}: could not record status ${status} (row removed?)`,
    })
    return false
  }
}

const fail = async (
  req: PayloadRequest,
  deploymentId: string,
  message: string,
  detail?: unknown,
): Promise<DeployOutcome> => {
  await setDeploymentStatus(req, deploymentId, 'failed', {
    lastError: logLine(message),
    ...(detail === undefined ? {} : { logTail: logLine(detail) }),
  })
  return { message, ok: false }
}

/** Load a target with its token decrypted. The only caller of `readDeployTargetToken`. */
export const loadTarget = async (
  req: PayloadRequest,
  id: string,
  lane: DeploymentLane = 'production',
): Promise<null | DeployTarget> => {
  if (!isUuid(id)) return null

  const doc = (await req.payload.findByID({
    collection: 'deploy-targets',
    depth: 0,
    disableErrors: true,
    id,
    overrideAccess: true,
    req,
  })) as unknown as null | Record<string, unknown>

  if (!doc) return null

  const apiToken = await readDeployTargetToken(req, id)
  if (!apiToken) return null

  // A Coolify application is created in the project/environment/server this target
  // chooses for the lane. The showcase lane is the dedicated `showcase` environment;
  // tenant deployments use production. Callers that create an application must load
  // the target for the same lane they planned with.
  const placement = placementForLane(doc, lane)

  return {
    apiToken,
    baseUrl: String(doc.baseUrl ?? ''),
    environmentName: placement.environmentName || 'production',
    githubAppUuid: doc.githubAppUuid ? String(doc.githubAppUuid) : null,
    gitSource: (doc.gitSource as DeployTarget['gitSource']) ?? 'public',
    publicGitEnabled: doc.publicGitEnabled !== false || doc.gitSource === 'public',
    githubAppEnabled: doc.githubAppEnabled === true || doc.gitSource === 'githubApp',
    deployKeyEnabled: doc.deployKeyEnabled === true || doc.gitSource === 'deployKey',
    publicRegistryPullEnabled: doc.publicRegistryPullEnabled !== false,
    ghcrEnabled: doc.ghcrEnabled === true,
    ghcrCredentialUuid: doc.ghcrCredentialUuid ? String(doc.ghcrCredentialUuid) : null,
    previewServerUuid: doc.previewServerUuid ? String(doc.previewServerUuid) : null,
    productionServerUuid: doc.productionServerUuid ? String(doc.productionServerUuid) : null,
    previewEnvironmentName: doc.previewEnvironmentName ? String(doc.previewEnvironmentName) : null,
    productionEnvironmentName: doc.productionEnvironmentName
      ? String(doc.productionEnvironmentName)
      : null,
    id,
    name: String(doc.name ?? ''),
    previewProjectUuid: doc.previewProjectUuid ? String(doc.previewProjectUuid) : null,
    privateKeyUuid: doc.privateKeyUuid ? String(doc.privateKeyUuid) : null,
    productionProjectUuid: doc.productionProjectUuid ? String(doc.productionProjectUuid) : null,
    projectUuid: placement.projectUuid,
    serverUuid: placement.serverUuid,
  }
}

/** The manifest a package last synced, re-parsed rather than trusted as stored shape. */
export const manifestOf = (pkg: Record<string, unknown>): null | ThemeManifest => {
  const raw = pkg.manifest
  if (!raw || typeof raw !== 'object') return null
  // Re-validated against *this* deployment's contract version, not the one that was
  // current at sync time: a CMS downgrade must not silently keep deploying a theme
  // whose contract it no longer serves.
  const parsed = parseThemeManifest(raw, Number(pkg.contractVersion ?? 1) || 1)
  return parsed.ok ? parsed.manifest : null
}

/**
 * The ref a new deployment of `pkg` builds, and the one place that decides it.
 *
 * Precedence: an explicit ref beats the package's pin, which beats its default
 * branch. The pin exists so an operator can freeze a theme at a known-good commit
 * without freezing the *branch* for everyone; an explicit ref is how a rollback
 * asks for an older one, and it has to win or a rollback would silently redeploy
 * the pin it is rolling back from.
 */
export const effectiveRefFor = (pkg: Record<string, unknown>, explicit?: null | string): string =>
  String(explicit || pkg.pinnedCommit || pkg.defaultRef || 'main')

/**
 * The commit a new deployment of `pkg` *without* an explicit ref would build, as far
 * as the CMS knows without asking GitHub: the pin, or what the last successful sync
 * resolved the default ref to. `null` when neither is known (never synced, or the
 * default ref was edited after the last sync).
 */
export const latestPackageCommit = (pkg: Record<string, unknown>): null | string => {
  if (isCommitSha(pkg.pinnedCommit)) return String(pkg.pinnedCommit).toLowerCase()
  if (isCommitSha(pkg.syncedCommitSha)) return String(pkg.syncedCommitSha).toLowerCase()
  return null
}

export type UpdateInfo = {
  deployedCommit: null | string
  latestCommit: null | string
  deployedArtifactId: null | string
  deployedDigest: null | string
  latestArtifactId: null | string
  latestDigest: null | string
  sourceUpdateAvailable: boolean
  artifactReady: boolean
  deployableUpdateAvailable: boolean
  /** Backwards-compatible alias of deployableUpdateAvailable. */
  updateAvailable: boolean
  packageRef: string
}

/**
 * Is there a newer version of the theme a deployment runs?
 *
 * Commit shas on both sides, never branch names: `main` today and `main` last month
 * are the same string and different programs. "Newer" means *different from what the
 * package would deploy now* — the CMS cannot order commits without asking GitHub, and
 * an operator who pinned an older commit on purpose is exactly the case where the
 * running deployment and the package disagree and a redeploy is what reconciles them.
 */
export const updateInfoFor = (
  deployment: Record<string, unknown>,
  pkg: null | Record<string, unknown>,
  latestArtifact: null | Record<string, unknown> = null,
): UpdateInfo => {
  const deployedCommit = isCommitSha(deployment.commitSha)
    ? String(deployment.commitSha).toLowerCase()
    : null
  const latestCommit = pkg ? latestPackageCommit(pkg) : null
  const registry = pkg?.deploymentStrategy === 'registry_image'
  const sourceUpdateAvailable = Boolean(
    deployedCommit && latestCommit && deployedCommit !== latestCommit,
  )
  const artifactReady = !registry || Boolean(latestArtifact && latestArtifact.status === 'ready')
  const latestDigest = latestArtifact?.imageDigest ? String(latestArtifact.imageDigest) : null
  const deployedDigest = deployment.imageDigest ? String(deployment.imageDigest) : null
  const deployableUpdateAvailable = registry
    ? Boolean(artifactReady && latestDigest && deployedDigest !== latestDigest)
    : sourceUpdateAvailable
  return {
    deployedCommit,
    latestCommit,
    deployedArtifactId: idOf(deployment.themeArtifact),
    deployedDigest,
    latestArtifactId: latestArtifact ? String(latestArtifact.id) : null,
    latestDigest,
    sourceUpdateAvailable,
    artifactReady,
    deployableUpdateAvailable,
    updateAvailable: deployableUpdateAvailable,
    packageRef: pkg ? effectiveRefFor(pkg) : '',
  }
}

/**
 * The application hostname a deployment gets before any customer DNS moves.
 *
 * `<site-key>-<theme-key>[-<variant>].sites.example.com`, where `<site-key>` is the
 * first 12 hex digits of the site id — the same stable key the Coolify application
 * name uses (`bindingAppName`). The full 36-character UUID made every name long
 * enough that the 50-character bound cut the theme key in half
 * (`…-cms-arch3-the`). Deterministic, so a redeploy of the same pair reuses it. All
 * new deployments use the unsuffixed production name; the historical preview rows are
 * the only ones that passed `'preview'` and got an application of their own.
 */
export const previewHostname = (
  wildcardDomain: null | string | undefined,
  site: Record<string, unknown>,
  themeKey: string,
  variant?: null | string,
): null | string => {
  const base = String(wildcardDomain ?? '')
    .replace(/^\*\./, '')
    .trim()
  if (!base) return null
  const siteKey = String(site.id).replace(/-/g, '').slice(0, 12)
  const label = boundedLabel(`${siteKey}-${themeKey}`, 50, variant)
  return label ? `${label}.${base}` : null
}

/** Historical preview rows get their own application/hostname; production modes share one. */
const variantFor = (mode: DomainMode): null | string => (mode === 'preview' ? 'preview' : null)

export type StartDeploymentInput = {
  artifactRef?: null | string
  domainMode?: DomainMode
  lane?: DeploymentLane
  packageRef: string
  ref?: null | string
  req: PayloadRequest
  site: Record<string, unknown>
  targetRef?: null | string
}

/**
 * Validate everything, create the row, and hand back its id. Fast — no network.
 *
 * Every refusal here is a Persian message and a 4xx, *before* a row exists. The
 * refusals that need a row (Coolify said no) are statuses on it. Mixing the two is
 * how a catalogue of half-created deployment rows accumulates from typos.
 */
export const createDeployment = async (
  input: StartDeploymentInput,
): Promise<
  { deploymentId: string; ok: true; ref: string } | { message: string; ok: false; status: number }
> => {
  const { packageRef, req, site } = input
  const siteId = String(site.id)

  if (site.status !== 'active') {
    return {
      message: 'سایت فعال نیست؛ ابتدا وضعیت آن را به «فعال» تغییر دهید.',
      ok: false,
      status: 409,
    }
  }

  const pkg = await packageByRef(req, packageRef)
  if (!pkg) return { message: `پوستهٔ «${packageRef}» پیدا نشد.`, ok: false, status: 404 }

  if (pkg.status !== 'published') {
    return {
      message: 'این پوسته منتشر نشده است. ابتدا آن را همگام‌سازی و منتشر کنید.',
      ok: false,
      status: 409,
    }
  }

  const manifest = manifestOf(pkg)
  if (!manifest) {
    return {
      message:
        'مانیفست این پوسته خوانده نشده یا نامعتبر است. «همگام‌سازی از گیت‌هاب» را اجرا کنید.',
      ok: false,
      status: 409,
    }
  }

  const siteType = String(site.type ?? 'business')
  /**
   * Both lists have to allow the type, and they are not the same list.
   *
   * `manifest.siteTypes` is the theme author's declaration, frozen at the last sync:
   * a portfolio theme with no product blocks genuinely cannot render a store, and no
   * operator setting should be able to override that.
   *
   * The row's `siteTypes` is the operator's own narrowing — "we bought this one for
   * stores only", "this one is not ready for portfolios yet". Reading only the
   * manifest would make that field decorative, and a field in the admin UI that
   * silently does nothing is worse than no field.
   */
  const rowTypes = (Array.isArray(pkg.siteTypes) ? pkg.siteTypes : []).map(String)
  const allowed =
    manifest.siteTypes.includes(siteType as (typeof manifest.siteTypes)[number]) &&
    (rowTypes.length === 0 || rowTypes.includes(siteType))

  if (!allowed) {
    return {
      message: `این پوسته برای سایت از نوع «${siteType}» ساخته نشده است.`,
      ok: false,
      status: 409,
    }
  }

  // A paid theme is a plan question, answered by the machinery that already answers
  // plan questions — not a second entitlement system living in this file.
  const requiredFeature = String(pkg.requiredFeature ?? '').trim()
  if (requiredFeature) {
    const entitlement = await resolveEntitlement(req, site)
    if (!entitlement?.featureMap?.[requiredFeature]) {
      return {
        message: 'پلن این سایت شامل این پوسته نیست.',
        ok: false,
        status: 402,
      }
    }
  }

  const targetId = await resolveTargetId(req, input.targetRef, pkg)
  if (!targetId) {
    return { message: 'سرور استقرار مشخص یا در دسترس نیست.', ok: false, status: 409 }
  }

  const effectiveRef = effectiveRefFor(pkg, input.ref)
  if (!isSafeGitRef(effectiveRef)) {
    return { message: 'نام شاخه یا تگ نامعتبر است.', ok: false, status: 400 }
  }

  const modeResolved = resolveDeployMode({ domainMode: input.domainMode, lane: input.lane })
  if (!('lane' in modeResolved)) {
    return { message: modeResolved.message, ok: false, status: 409 }
  }
  const { domainMode, lane } = modeResolved

  if (lane === 'production' && site.domainVerified !== true) {
    return {
      message: 'تا وقتی دامنهٔ اصلی تأیید نشده، انتشار روی دامنه ممکن نیست.',
      ok: false,
      status: 409,
    }
  }

  // Coolify-first production requires the theme to proxy reserved API paths when the
  // customer's DNS points at Coolify (`direct`). Legacy `edge` keeps CMS APIs on Caddy.
  if (lane === 'production' && domainMode === 'direct' && !manifest.proxiesApi) {
    return {
      message:
        'این پوسته مسیرهای /api را پراکسی نمی‌کند و برای انتشار مستقیم روی Coolify مناسب نیست.',
      ok: false,
      status: 409,
    }
  }

  const target = await req.payload.findByID({
    collection: 'deploy-targets',
    depth: 0,
    disableErrors: true,
    id: targetId,
    overrideAccess: true,
    req,
  })

  const preview = previewHostname(
    ((target as null | Record<string, unknown>)?.previewWildcardDomain ??
      (target as null | Record<string, unknown>)?.wildcardDomain) as null | string,
    site,
    String(pkg.key ?? 'theme'),
    variantFor(domainMode),
  )

  // Every deployment needs the wildcard hostname for the application and health checks.
  if (!preview) {
    return {
      message: 'سرور استقرار باید دامنهٔ عام Coolify داشته باشد.',
      ok: false,
      status: 409,
    }
  }

  let artifact: null | Record<string, unknown> = null
  if (pkg.deploymentStrategy === 'registry_image') {
    if (input.artifactRef && isUuid(input.artifactRef)) {
      artifact = await artifactByIdForPackage(req, input.artifactRef, String(pkg.id))
    }
    const desiredCommit = isCommitSha(input.ref)
      ? String(input.ref).toLowerCase()
      : artifact?.commitSha
        ? String(artifact.commitSha).toLowerCase()
        : latestPackageCommit(pkg)
    if (!artifact && desiredCommit) {
      artifact = await readyArtifactForCommit(req, String(pkg.id), desiredCommit)
    }
    if (!artifact) {
      return {
        message: desiredCommit
          ? 'کامیت انتخاب‌شده هنوز آرتیفکت immutable آماده ندارد.'
          : 'ابتدا مخزن را همگام و آرتیفکت immutable را ثبت کنید.',
        ok: false,
        status: 409,
      }
    }
    if (desiredCommit && String(artifact.commitSha).toLowerCase() !== desiredCommit) {
      return { message: 'آرتیفکت انتخاب‌شده متعلق به کامیت درخواستی نیست.', ok: false, status: 409 }
    }
  }

  const created = await req.payload.create({
    collection: 'site-deployments',
    data: {
      artifactSource: artifact ? 'registry_image' : 'source_build',
      themeArtifact: artifact ? String(artifact.id) : null,
      imageRepository: artifact?.imageRepository ? String(artifact.imageRepository) : null,
      imageTag: artifact?.imageTag ? String(artifact.imageTag) : null,
      imageDigest: artifact?.imageDigest ? String(artifact.imageDigest) : null,
      commitSha: artifact?.commitSha ? String(artifact.commitSha) : null,
      domain: domainMode === 'preview' ? preview : String(site.domain ?? ''),
      domainMode,
      lane,
      previewDomain: preview,
      ref: effectiveRef,
      site: siteId,
      status: 'queued',
      target: targetId,
      themePackage: String(pkg.id),
    },
    depth: 0,
    overrideAccess: true,
    req,
  })

  return { deploymentId: String((created as { id: unknown }).id), ok: true, ref: effectiveRef }
}

const packageByRef = async (
  req: PayloadRequest,
  ref: string,
): Promise<null | Record<string, unknown>> => {
  const value = String(ref ?? '').trim()
  if (!value) return null

  if (isUuid(value)) {
    const doc = await req.payload.findByID({
      collection: 'theme-packages',
      depth: 0,
      disableErrors: true,
      id: value,
      overrideAccess: true,
      req,
    })
    return (doc as unknown as null | Record<string, unknown>) ?? null
  }

  const { docs } = await req.payload.find({
    collection: 'theme-packages',
    depth: 0,
    limit: 1,
    overrideAccess: true,
    req,
    where: { key: { equals: value } },
  })
  return (docs[0] as unknown as undefined | Record<string, unknown>) ?? null
}

const resolveTargetId = async (
  req: PayloadRequest,
  requested: null | string | undefined,
  pkg: Record<string, unknown>,
): Promise<null | string> => {
  const wanted = String(requested ?? '').trim()

  if (wanted) {
    if (isUuid(wanted)) return wanted
    const { docs } = await req.payload.find({
      collection: 'deploy-targets',
      depth: 0,
      limit: 1,
      overrideAccess: true,
      req,
      where: { and: [{ key: { equals: wanted } }, { active: { equals: true } }] },
    })
    return docs[0] ? String((docs[0] as { id: unknown }).id) : null
  }

  const fromPackage = idOf(pkg.defaultTarget)
  if (fromPackage) return fromPackage

  const { docs } = await req.payload.find({
    collection: 'deploy-targets',
    depth: 0,
    limit: 1,
    overrideAccess: true,
    req,
    sort: 'createdAt',
    where: { active: { equals: true } },
  })
  return docs[0] ? String((docs[0] as { id: unknown }).id) : null
}

/**
 * Mint the credential this deployment authenticates with.
 *
 * A `role: "site"` key, scoped to exactly this site, one per deployment. Never a
 * platform key: `docs/operations/platform-control-api.md` §1 is explicit that a platform key is
 * the deployment's root credential, and a theme running on a customer's domain is the
 * last process that should hold one.
 *
 * The raw value exists in exactly one place after this returns — the Coolify
 * environment — and in this function's return value on the way there.
 */
export const mintSiteKey = async (
  req: PayloadRequest,
  site: Record<string, unknown>,
  themeName: string,
): Promise<{ id: string; raw: string }> => {
  // The `api-keys` collection mints the key itself (`mintOnCreate`, beforeValidate) and
  // overwrites any hash or prefix passed in. So the raw value that matches the stored
  // hash is the one that hook stashes on `req.context` — generating a second one here
  // hands the theme a credential that authenticates nothing, and fails only when it
  // reads a draft or calls a key-only route, never on a public read.
  delete req.context.bizamizIssuedApiKey

  const doc = await req.payload.create({
    collection: 'api-keys',
    data: {
      name: `پوستهٔ ${themeName} — ${String(site.domain ?? site.id)}`,
      role: 'site',
      site: String(site.id),
    },
    depth: 0,
    overrideAccess: true,
    req,
  })

  const raw = req.context.bizamizIssuedApiKey as string | undefined
  delete req.context.bizamizIssuedApiKey
  if (!raw) throw new Error('api-keys: the minting hook did not stash a raw key')

  return { id: String((doc as { id: unknown }).id), raw }
}

/** Revoke a deployment's key. Called when it is stopped or superseded — a dead deployment's credential is a live one. */
export const revokeDeploymentKey = async (
  req: PayloadRequest,
  deployment: Record<string, unknown>,
): Promise<void> => {
  const keyId = idOf(deployment.apiKey)
  if (!keyId) return

  try {
    await req.payload.update({
      collection: 'api-keys',
      data: { disabledAt: new Date().toISOString() },
      depth: 0,
      id: keyId,
      overrideAccess: true,
      req,
    })
  } catch (error) {
    req.payload.logger.warn({ msg: `could not revoke key ${keyId}: ${(error as Error).message}` })
  }
}

/**
 * Move a `queued` row to `creating`, and say whether this caller won it.
 *
 * The queue task and the console's poll button can both reach the same queued row.
 * Two `runDeployment`s on one row would be two Coolify creates; the conditional
 * update narrows that to whoever's update lands first.
 */
const claimQueued = async (req: PayloadRequest, deploymentId: string): Promise<boolean> => {
  const { docs } = await req.payload.update({
    collection: 'site-deployments',
    data: { lastError: null, status: 'creating' },
    depth: 0,
    overrideAccess: true,
    req,
    where: { and: [{ id: { equals: deploymentId } }, { status: { equals: 'queued' } }] },
  })
  return docs.length > 0
}

/**
 * Run one deployment's Coolify side: create or re-point the application, write its
 * environment, start the build. Returns once the build has *started*; the queue
 * follows it from there (`pollDeployment`, `verifyDeployment`).
 *
 * Long, and deliberately linear: every step is a named failure with a Persian reason
 * written onto the row. Splitting it into a pipeline abstraction would hide exactly
 * the thing an operator reads this for — which step stopped, and what it said.
 */
export const runDeployment = async (
  req: PayloadRequest,
  deploymentId: string,
): Promise<DeployOutcome> => {
  // `let`, not `const`: the repair step below rewrites an incomplete row and keeps
  // this copy in sync with what was persisted, so the rest of the run reads the
  // repaired values rather than the ones that arrived.
  let deployment = (await req.payload.findByID({
    collection: 'site-deployments',
    depth: 0,
    disableErrors: true,
    id: deploymentId,
    overrideAccess: true,
    req,
  })) as unknown as null | Record<string, unknown>

  if (!deployment) return { message: 'استقرار پیدا نشد.', ok: false }

  if (deployment.status !== 'queued') {
    return {
      message: `استقرار در وضعیت «${String(deployment.status)}» است و اجرا نمی‌شود.`,
      ok: false,
    }
  }
  if (!(await claimQueued(req, deploymentId))) {
    return { message: 'این استقرار را فرایند دیگری آغاز کرده است.', ok: false }
  }

  const siteId = idOf(deployment.site)
  const site = siteId
    ? ((await req.payload.findByID({
        collection: 'sites',
        depth: 0,
        disableErrors: true,
        id: siteId,
        overrideAccess: true,
        req,
      })) as unknown as null | Record<string, unknown>)
    : null

  if (!site) return fail(req, deploymentId, 'سایت این استقرار پیدا نشد.')

  // Re-checked at run time, not only at create: a site suspended while its deploy sat
  // in the queue must not get a running application a minute later.
  if (site.status !== 'active') return fail(req, deploymentId, 'سایت فعال نیست؛ استقرار انجام نشد.')

  const pkg = (await req.payload.findByID({
    collection: 'theme-packages',
    depth: 0,
    disableErrors: true,
    id: String(idOf(deployment.themePackage)),
    overrideAccess: true,
    req,
  })) as unknown as null | Record<string, unknown>

  if (!pkg) return fail(req, deploymentId, 'پوستهٔ این استقرار پیدا نشد.')

  const manifest = manifestOf(pkg)
  if (!manifest) return fail(req, deploymentId, 'مانیفست پوسته نامعتبر است.')

  const target = await loadTarget(req, String(idOf(deployment.target)))
  if (!target) {
    return fail(req, deploymentId, 'سرور استقرار در دسترس نیست یا توکن آن خوانا نیست.')
  }

  const targetDoc = (await req.payload.findByID({
    collection: 'deploy-targets',
    depth: 0,
    disableErrors: true,
    id: String(idOf(deployment.target)),
    overrideAccess: true,
    req,
  })) as unknown as null | Record<string, unknown>

  if (!targetDoc) return fail(req, deploymentId, 'سرور استقرار پیدا نشد.')

  const repo = parseRepository(pkg.repository)
  if (!repo) return fail(req, deploymentId, 'نشانی مخزن پوسته نامعتبر است.')

  const domainMode = String(deployment.domainMode ?? 'preview') as DomainMode
  const lane = laneForDeployment(deployment)
  const siteDomain = String(site.domain ?? '')

  // The customer's domain is read now, not copied from create time: the row must
  // describe the hostname this build will actually be attached to.
  if (lane === 'production' && site.domainVerified !== true) {
    return fail(req, deploymentId, 'دامنهٔ اصلی سایت تأیید نشده است؛ انتشار روی دامنه ممکن نیست.')
  }

  const themeKey = String(pkg.key ?? 'theme')

  // An empty `ref` is not the package's default — `''` is a value, not a gap. Rows
  // written by hand (or by an older writer) have reached the queue with it.
  const ref = String(deployment.ref ?? '') || effectiveRefFor(pkg)

  // ---------------------------------------------------------------------------
  // 0. Repair an incomplete row before anything else reads it.
  //
  // Rows have reached the queue without their artifact fields and without a
  // preview hostname — written by hand from «انتشارها» before `access.create`
  // closed that door, or by an older writer. A registry row in that state failed
  // below with «برای این کامیت هنوز تصویر آماده و تأییدشده‌ای وجود ندارد» even
  // while GHCR and `theme_artifacts` were both ready, because the plan only sees
  // the row. Both values are re-derived exactly as `createDeployment` derives
  // them and persisted, so a repaired row is indistinguishable from a
  // well-formed one — and the srv1 database trigger that used to paper over this
  // can be dropped.
  // ---------------------------------------------------------------------------
  const repair: Record<string, unknown> = {}

  if (!String(deployment.ref ?? '').trim()) repair.ref = ref

  if (!deployment.previewDomain) {
    const wildcard = String(targetDoc.previewWildcardDomain ?? targetDoc.wildcardDomain ?? '')
    const hostname = previewHostname(wildcard, site, themeKey, variantFor(domainMode))
    if (hostname) {
      repair.previewDomain = hostname
      if (domainMode === 'preview' && !deployment.domain) repair.domain = hostname
    }
  }

  const registryStrategy = pkg.deploymentStrategy === 'registry_image'
  const linkedArtifactId = idOf(deployment.themeArtifact)
  let artifact: null | Record<string, unknown> = null
  if (linkedArtifactId) {
    artifact = (await req.payload.findByID({
      collection: 'theme-artifacts',
      depth: 0,
      disableErrors: true,
      id: String(linkedArtifactId),
      overrideAccess: true,
      req,
    })) as null | Record<string, unknown>
  }
  if (!artifact && registryStrategy) {
    // A registry row that arrived with no artifact — or whose linked one has since
    // been deleted — resolves what the package would run now: its own ref when that
    // is a sha, else the package's pinned/synced commit. An operator's explicit
    // artifact choice is respected while it still exists — this lookup never
    // overrides it, and an unready chosen artifact still refuses below.
    const desiredCommit = isCommitSha(ref) ? ref.toLowerCase() : latestPackageCommit(pkg)
    if (desiredCommit) {
      artifact = await readyArtifactForCommit(req, String(pkg.id), desiredCommit)
    }
  }

  if (artifact && String(artifact.id) !== String(linkedArtifactId ?? '')) {
    Object.assign(repair, {
      artifactSource: 'registry_image',
      themeArtifact: String(artifact.id),
      imageRepository: artifact.imageRepository ? String(artifact.imageRepository) : null,
      imageTag: artifact.imageTag ? String(artifact.imageTag) : null,
      imageDigest: artifact.imageDigest ? String(artifact.imageDigest) : null,
      commitSha: artifact.commitSha ? String(artifact.commitSha).toLowerCase() : null,
    })
  }

  if (Object.keys(repair).length) {
    await req.payload.update({
      collection: 'site-deployments',
      data: repair,
      depth: 0,
      id: deploymentId,
      overrideAccess: true,
      req,
    })
    deployment = { ...deployment, ...repair }
  }

  const previewDomain = deployment.previewDomain ? String(deployment.previewDomain) : null

  const bindingResult = await ensureThemeBinding({
    applicationHostname: previewDomain,
    domainMode,
    lane,
    req,
    site,
    siteId: String(site.id),
    targetDoc,
    themeKey,
    themePackageId: String(pkg.id),
  })
  if (!bindingResult.ok) return fail(req, deploymentId, bindingResult.message)

  const binding = bindingResult.binding
  const bindingId = String(binding.id)

  await req.payload.update({
    collection: 'site-deployments',
    data: { themeBinding: bindingId },
    depth: 0,
    id: deploymentId,
    overrideAccess: true,
    req,
  })

  const pinnedTarget = coolifyTargetForBinding(target, binding)
  const client = new CoolifyClient(pinnedTarget)
  const appName = String(binding.appName ?? bindingAppName(String(site.id), themeKey, lane))
  // A sha is a commit, not a branch: Coolify clones `git_branch` and then checks out
  // `git_commit_sha`, so a pinned or rolled-back deployment clones the default branch.
  const branch = isCommitSha(ref) ? String(pkg.defaultRef || 'main') : ref
  // A registry row's commit is its artifact's commit; GitHub is only asked when a
  // source build genuinely needs the ref resolved.
  const sourceCommitSha =
    artifact && registryStrategy
      ? null
      : isCommitSha(ref)
        ? ref.toLowerCase()
        : await resolveCommitSha(String(pkg.repository), ref)
  const commitSha = artifact?.commitSha ? String(artifact.commitSha).toLowerCase() : sourceCommitSha
  const planResult = resolveDeploymentPlan({
    artifact,
    binding,
    branch,
    commitSha,
    deployTarget: targetDoc,
    lane,
    themePackage: pkg,
  })
  if (!planResult.ok) return fail(req, deploymentId, planResult.message)
  const plan = planResult.plan

  /**
   * Which hostnames the application answers on.
   *
   * In `edge` mode Caddy holds the customer's domain and proxies to this app, so the
   * app must *not* also claim the domain in Coolify — two certificate authorities
   * racing for one hostname is a rate limit and an outage. It gets the preview name
   * only, and Caddy points at it.
   *
   * A production (`direct`) application is built and health-checked on its own
   * hostname **only**. The customer's domain is usually still held by the theme it is
   * replacing, and Coolify refuses a hostname two applications claim (`Domain
   * conflicts detected`) — so the domain is moved over only once this build has proven
   * healthy (`moveSiteDomain`, from `verifyDeployment`). A redeploy of the theme that
   * already holds the domain keeps it. The health check probes the application's own
   * hostname on purpose (see `applicationHostOf`), so that name is always routed.
   */
  const stagingDomains = [previewDomain].filter(Boolean).map((host) => deployOrigin(String(host)))

  if (!stagingDomains.length) {
    return fail(req, deploymentId, 'هیچ میزبانی برای این استقرار مشخص نشده است.')
  }

  // The public origin: what the row is for, and what the theme builds links from.
  const rowDomain = domainMode === 'preview' ? previewDomain! : siteDomain

  // ---------------------------------------------------------------------------
  // 1. The application. Reconcile first: a create whose response was lost must not
  //    produce a second one on retry, and a redeploy reuses its application.
  // ---------------------------------------------------------------------------
  let appUuid = deployment.appUuid ? String(deployment.appUuid) : ''

  if (!appUuid) {
    const resolved = await resolveBindingAppUuid(req, {
      binding,
      client,
      domainMode,
      site,
      themeKey,
    })
    if (!resolved.ok) return fail(req, deploymentId, resolved.message)
    appUuid = resolved.appUuid
  }

  if (!appUuid) {
    const claimed = await claimBindingProvisioning(req, bindingId, deploymentId)
    if (!claimed) {
      return fail(req, deploymentId, 'استقرار دیگری در حال ایجاد اپلیکیشن برای همین مسیر است.')
    }

    const applicationSource =
      plan.source.type === 'registry-image'
        ? {
            type: 'registry-image' as const,
            image: plan.source.image,
            digest: plan.source.digest,
            registryCredentialUuid: plan.access.registryCredentialUuid,
          }
        : {
            type: 'git' as const,
            repository:
              plan.access.gitMethod === 'public'
                ? `https://github.com/${repo.owner}/${repo.name}`
                : `${repo.owner}/${repo.name}`,
            branch: plan.source.branch,
            commitSha: plan.source.commitSha ?? null,
            buildPack: plan.source.buildPack,
            access: plan.access.gitMethod!,
            githubAppUuid: plan.access.githubAppUuid,
            privateKeyUuid: plan.access.privateKeyUuid,
            baseDirectory: manifest.build.baseDirectory,
            buildCommand: manifest.build.buildCommand,
            dockerfileLocation: manifest.build.dockerfileLocation,
            installCommand: manifest.build.installCommand,
            isStatic: manifest.build.isStatic,
            publishDirectory: manifest.build.publishDirectory,
            startCommand: manifest.build.startCommand,
          }
    const created = await client.createApplication({
      source: applicationSource,
      domains: stagingDomains,
      healthCheckPath: manifest.build.healthCheckPath,
      name: appName,
      port: manifest.build.port,
    })

    // Every exit between the claim and `persistBindingApp` releases the claim. A
    // failed create that kept it blocked every later deploy of this pair.
    if (!created.ok) {
      await releaseBindingProvisioning(req, bindingId)
      return fail(
        req,
        deploymentId,
        `ساخت اپلیکیشن در Coolify ناموفق بود: ${created.message}`,
        created.detail,
      )
    }

    appUuid = String(created.data.uuid ?? '')
    if (!appUuid) {
      await releaseBindingProvisioning(req, bindingId)
      return fail(req, deploymentId, 'Coolify شناسهٔ اپلیکیشن برنگرداند.')
    }

    await persistBindingApp(req, bindingId, { appUuid, applicationHostname: previewDomain })

    // Before anything else can fail. An application Coolify holds and the CMS does not
    // know about is the one state nothing here can clean up.
    await req.payload.update({
      collection: 'site-deployments',
      data: { appUuid, commitSha: commitSha ?? null, domain: rowDomain },
      depth: 0,
      id: deploymentId,
      overrideAccess: true,
      req,
    })
  } else {
    // Recorded first for the same reason as above, then re-pointed. Without the
    // patch, an existing application keeps building the commit and hostnames it was
    // created with — a redeploy that silently ships the old version, or a direct-mode
    // redeploy after a domain change that still answers on the old domain.
    await req.payload.update({
      collection: 'site-deployments',
      data: { appUuid, commitSha: commitSha ?? null, domain: rowDomain },
      depth: 0,
      id: deploymentId,
      overrideAccess: true,
      req,
    })

    if (!binding.appUuid) {
      await persistBindingApp(req, bindingId, { appUuid, applicationHostname: previewDomain })
    }

    // Only PATCH-accepted fields, built by the client — `repointApplication`
    // documents why placement and credential fields are absent here. The registry
    // digest travels in the stored shape (`repo@sha256` name + bare-hash tag);
    // anything richer is a 422 `Validation failed` from Coolify's PATCH allowlist.
    let domains = stagingDomains
    if (lane === 'production' && domainMode === 'direct' && siteDomain) {
      const holders = await client.applicationsHoldingHost(siteDomain)
      if (!holders.ok) {
        return fail(
          req,
          deploymentId,
          `خواندن دامنه‌های Coolify ناموفق بود: ${holders.message}`,
          holders.detail,
        )
      }
      if (holders.data.some((holder) => holder.uuid === appUuid)) {
        const aliases = await directBindingAliases(req, site, deployment)
        domains = [
          deployOrigin(siteDomain),
          ...aliases.map((alias) => deployOrigin(alias)),
          ...stagingDomains,
        ]
      }
    }

    const repointed = await client.repointApplication(appUuid, {
      domains: domains.join(','),
      healthCheckPath: manifest.build.healthCheckPath,
      port: manifest.build.port,
      source:
        plan.source.type === 'registry-image'
          ? {
              type: 'registry-image',
              image: plan.source.image,
              digest: plan.source.digest,
            }
          : {
              type: 'git',
              repository:
                plan.access.gitMethod === 'public'
                  ? `https://github.com/${repo.owner}/${repo.name}`
                  : `${repo.owner}/${repo.name}`,
              branch: plan.source.branch,
              commitSha: plan.source.commitSha ?? null,
              buildPack: plan.source.buildPack,
              baseDirectory: manifest.build.baseDirectory,
              buildCommand: manifest.build.buildCommand,
              dockerfileLocation: manifest.build.dockerfileLocation,
              installCommand: manifest.build.installCommand,
              publishDirectory: manifest.build.publishDirectory,
              startCommand: manifest.build.startCommand,
            },
    })
    if (!repointed.ok) {
      return fail(
        req,
        deploymentId,
        `به‌روزرسانی اپلیکیشن در Coolify ناموفق بود: ${repointed.message}`,
        repointed.detail,
      )
    }

    // The application now answers on this row's hostname, so the binding records that
    // one. It used to be written only when the application was created, and kept a
    // hostname format the deployments had long since stopped using.
    if (previewDomain && String(binding.applicationHostname ?? '') !== previewDomain) {
      await req.payload.update({
        collection: 'theme-bindings',
        data: { applicationHostname: previewDomain },
        depth: 0,
        id: bindingId,
        overrideAccess: true,
        req,
      })
    }
  }

  // ---------------------------------------------------------------------------
  // 2. Credentials and environment.
  // ---------------------------------------------------------------------------
  let apiKeyId = idOf(deployment.apiKey)
  let apiKeyRaw: null | string = null

  if (!apiKeyId) {
    const minted = await mintSiteKey(req, site, String(pkg.name ?? themeKey))
    apiKeyId = minted.id
    apiKeyRaw = minted.raw
  }

  const revalidateSecret =
    decryptDeploySecret(deployment.revalidateSecret as null | string) ?? generateRevalidateSecret()

  const environment = await buildEnvironment({
    apiKey: apiKeyRaw,
    manifest,
    req,
    revalidateSecret,
    serviceDomain: rowDomain,
    site,
    themePackageId: String(pkg.id),
  })

  if (environment.errors.length) {
    return fail(req, deploymentId, `تنظیمات پوسته کامل نیست: ${environment.errors.join(' ')}`)
  }

  const envResult = await client.setEnvironment(appUuid, environment.variables)
  if (!envResult.ok) {
    return fail(
      req,
      deploymentId,
      `نوشتن متغیرهای محیطی ناموفق بود: ${envResult.message}`,
      envResult.detail,
    )
  }

  await req.payload.update({
    collection: 'site-deployments',
    data: {
      apiKey: apiKeyId,
      // What the application's platform env was built from; a later change to it
      // (DEPLOY_CMS_URL, the site's locales …) shows the row as needing a redeploy.
      platformEnvFingerprint: environment.platformFingerprint,
      revalidateSecret: encryptDeploySecret(revalidateSecret),
    },
    depth: 0,
    id: deploymentId,
    overrideAccess: true,
    req,
  })

  // ---------------------------------------------------------------------------
  // 3. Build.
  // ---------------------------------------------------------------------------
  const deployStarted = await client.deploy(appUuid)
  if (!deployStarted.ok) {
    return fail(
      req,
      deploymentId,
      `شروع استقرار ناموفق بود: ${deployStarted.message}`,
      deployStarted.detail,
    )
  }

  await setDeploymentStatus(req, deploymentId, 'building', {
    lastDeploymentUuid: deployStarted.data.deploymentUuid,
    logTail: `استقرار در Coolify آغاز شد (${appName}).`,
  })

  await emitPlatformEvent(req, {
    data: { deployment: deploymentId, package: themeKey, ref, target: target.name },
    event: 'deployment.started',
    message: `استقرار پوستهٔ «${String(pkg.name ?? themeKey)}» روی ${rowDomain} آغاز شد.`,
    site,
    targetCollection: 'site-deployments',
    targetId: deploymentId,
  })

  return { deploymentId, ok: true }
}

/**
 * Poll one building deployment and advance it.
 *
 * Separate from `runDeployment` so the queue can call it on a schedule without
 * re-running the create path — and so a CMS restart mid-build picks the deployment
 * back up instead of leaving it `building` forever.
 */
export const pollDeployment = async (
  req: PayloadRequest,
  deploymentId: string,
): Promise<{ changed: boolean; status: string }> => {
  const deployment = (await req.payload.findByID({
    collection: 'site-deployments',
    depth: 0,
    disableErrors: true,
    id: deploymentId,
    overrideAccess: true,
    req,
  })) as unknown as null | Record<string, unknown>

  if (!deployment) return { changed: false, status: 'missing' }

  const status = String(deployment.status ?? '')
  if (status !== 'building' && status !== 'creating') return { changed: false, status }

  const target = await loadTarget(req, String(idOf(deployment.target)))
  if (!target) return { changed: false, status }

  const client = new CoolifyClient(target)
  const buildUuid = deployment.lastDeploymentUuid ? String(deployment.lastDeploymentUuid) : ''

  if (!buildUuid) return { changed: false, status }

  const result = await client.deploymentStatus(buildUuid)
  if (!result.ok) return { changed: false, status }

  if (result.data.status === 'failed') {
    await setDeploymentStatus(req, deploymentId, 'failed', {
      lastError: `Coolify گزارش داد: ${result.data.raw}`,
    })
    // A restart that failed mid cut-over must not leave the domain on this app.
    await returnSiteDomain(req, deploymentId)
    return { changed: true, status: 'failed' }
  }

  if (result.data.status === 'succeeded') {
    await setDeploymentStatus(req, deploymentId, 'verifying', {
      logTail: `بیلد کامل شد (${result.data.raw}).`,
    })
    return { changed: true, status: 'verifying' }
  }

  return { changed: false, status }
}

/**
 * Why this deployment may not become the site's renderer right now, or `null`.
 *
 * Checked at the moment of promotion, against the site as it is *now*: a site
 * suspended during the build must not come back to life through its theme, and an
 * `edge`/`direct` build made for a hostname the site has since left must not take
 * over — it would be attached to the old hostname while the operator believes the
 * new one is themed.
 */
export const promotionBlocker = (
  deployment: Record<string, unknown>,
  site: null | Record<string, unknown>,
): null | string => {
  if (!site) return 'سایت این استقرار پیدا نشد.'
  if (site.status !== 'active') return 'سایت فعال نیست؛ پوسته فعال نشد.'
  if (!isProductionMode(deployment.domainMode)) return null
  if (String(deployment.domain ?? '') !== String(site.domain ?? '')) return STALE_DOMAIN_MESSAGE
  if (site.domainVerified !== true) return 'دامنهٔ اصلی سایت تأیید نشده است؛ پوسته روی آن فعال نشد.'
  return null
}

/**
 * Statuses that mean "the proxy has not learned about this container yet", not "the
 * theme is broken". Coolify reports the build finished a beat before Traefik has loaded
 * the new router, so the first request for a fresh hostname is a 404 from the proxy —
 * failing the deployment on it turns every first publish into a coin flip.
 */
const NOT_ROUTED_YET = new Set([404, 502, 503, 504])

/**
 * The in-tick probe budget and the overall "still not answering" deadline, read per
 * call so a test (or a slow machine) can tune them.
 *
 * The budget exists because the probe runs inside the jobs-queue tick, one row after
 * another, on the same `default` queue as scheduled publishing: six attempts with a
 * 10 s timeout each used to hold a tick for ~85 s *per verifying row*. Anything that is
 * still not answering when the budget runs out is retried by the next tick instead,
 * until the deadline — measured from the first unanswered probe — fails the row.
 */
const healthAttempts = (): number => Math.max(1, Number(process.env.DEPLOY_HEALTH_ATTEMPTS || 6))
const healthRetryMs = (): number => Math.max(0, Number(process.env.DEPLOY_HEALTH_RETRY_MS || 5_000))
const healthBudgetMs = (): number =>
  Math.max(1_000, Number(process.env.DEPLOY_HEALTH_BUDGET_MS || 30_000))
const healthDeadlineMs = (): number => {
  const raw = process.env.DEPLOY_HEALTH_DEADLINE_MS
  return Math.max(0, raw === undefined || raw === '' ? 10 * 60_000 : Number(raw))
}

type HealthProbe = { error?: string; status?: number }

/**
 * One health probe, retried while the answer looks like propagation delay — a proxy
 * status, or no answer at all (DNS, refused, timeout) — and never past the budget.
 */
const probeHealth = async (url: string): Promise<HealthProbe> => {
  const attempts = healthAttempts()
  const delayMs = healthRetryMs()
  const budgetMs = healthBudgetMs()
  const startedAt = Date.now()
  let result: HealthProbe = {}

  for (let attempt = 1; attempt <= attempts; attempt++) {
    const remaining = budgetMs - (Date.now() - startedAt)
    try {
      const response = await fetch(url, {
        headers: { 'user-agent': 'bizamiz-cms-healthcheck' },
        redirect: 'manual',
        signal: AbortSignal.timeout(Math.min(10_000, Math.max(1_000, remaining))),
      })
      result = { status: response.status }
      if (!NOT_ROUTED_YET.has(response.status)) break
    } catch (error) {
      result = { error: (error as Error)?.message ?? 'unreachable' }
    }
    if (attempt === attempts || Date.now() - startedAt + delayMs >= budgetMs) break
    if (delayMs) await new Promise((resolve) => setTimeout(resolve, delayMs))
  }

  return result
}

/**
 * The last gate: does it actually answer?
 *
 * A build that succeeded is not a site that works — a theme can compile perfectly and
 * 500 on its first request because an env var it needed is absent. Nothing flips to
 * `live`, and no site's `renderedBy` changes, until this has had a 2xx.
 */
/**
 * Every Coolify application this site's deployments and bindings have used — the
 * applications the domain cut-over may take the customer's domain from. One it does
 * not know (another site's, or one made by hand) is never touched.
 */
const siteApplicationUuids = async (req: PayloadRequest, siteId: string): Promise<Set<string>> => {
  const owned = new Set<string>()
  for (const collection of ['site-deployments', 'theme-bindings'] as const) {
    const { docs } = await req.payload.find({
      collection,
      depth: 0,
      limit: 500,
      overrideAccess: true,
      pagination: false,
      req,
      where: { site: { equals: siteId } },
    })
    for (const doc of docs as unknown as Record<string, unknown>[]) {
      if (doc.appUuid) owned.add(String(doc.appUuid))
    }
  }
  return owned
}

const withoutHosts = (domains: string[], hosts: string[]): string[] =>
  domains.filter((domain) => !hosts.includes(hostOfDomain(domain)))

/**
 * Verified alias hostnames a direct-mode application may also answer on.
 *
 * Derived from the site's persisted state at the moment of the write — never from a
 * request — and only while the site is active, its canonical primary is verified
 * and this deployment was built for that primary. An alias persisted on any other
 * site (a legacy duplicate or a cross-tenant row) is dropped: alias binding fails
 * closed rather than guessing an owner.
 */
export const directBindingAliases = async (
  req: PayloadRequest,
  site: Record<string, unknown>,
  deployment: Record<string, unknown>,
): Promise<string[]> => {
  if (String(site.status ?? '') !== 'active') return []
  if (site.domainVerified !== true) return []

  const primary = normalizeDomain(String(site.domain ?? ''))
  if (!primary) return []
  if (normalizeDomain(String(deployment.domain ?? '')) !== primary) return []

  const aliases = verifiedAliasHostnames(
    site as unknown as Parameters<typeof verifiedAliasHostnames>[0],
  )
  if (!aliases.length) return []

  const { docs } = await req.payload.find({
    collection: 'sites',
    depth: 0,
    limit: 100,
    overrideAccess: true,
    pagination: false,
    req,
    where: {
      and: [
        { id: { not_equals: String(site.id) } },
        {
          or: aliases.flatMap((hostname) => [
            { domain: { equals: hostname } },
            { 'domains.hostname': { equals: hostname } },
          ]) as unknown as Where[],
        },
      ],
    },
  })

  const taken = new Set<string>()
  for (const other of docs as unknown as Parameters<typeof siteHostnames>[0][]) {
    for (const hostname of siteHostnames(other)) taken.add(hostname)
  }

  return aliases.filter((hostname) => !taken.has(hostname))
}

export type DomainMove =
  | { state: 'held' }
  | { deploymentUuid: string; state: 'moving' }
  | { message: string; state: 'refused' }

/**
 * Give the customer's domain to a production application that has just proven healthy
 * on its own hostname — how a site changes theme without downtime, every time.
 *
 * 1. The domain is removed from the configuration of whichever of the site's
 *    applications holds it. Its *running* container keeps the routing labels it was
 *    started with, so the old theme goes on answering the customer meanwhile.
 * 2. The domain is added to this application, which is restarted (no rebuild) so its
 *    container picks the domain up. The row goes back to `building` to follow that
 *    restart, then through the health check again.
 * 3. `promoteDeployment` then stops — never deletes — the old application.
 *
 * `held` means this application already has the domain (a redeploy of the serving
 * theme, or step 2 done): promote. Every refusal puts back whatever it changed.
 */
export const moveSiteDomain = async (
  req: PayloadRequest,
  deployment: Record<string, unknown>,
  site: Record<string, unknown>,
  client: CoolifyClient,
): Promise<DomainMove> => {
  const siteDomain = String(site.domain ?? '').trim()
  const appUuid = String(deployment.appUuid ?? '')
  const ownHost = applicationHostOf(deployment)
  if (!siteDomain || !appUuid) {
    return { message: 'دامنهٔ سایت یا اپلیکیشن این استقرار مشخص نیست.', state: 'refused' }
  }
  const host = hostOfDomain(siteDomain)
  const aliases = await directBindingAliases(req, site, deployment)
  const hosts = [host, ...aliases]

  const holdersByHost = new Map<string, { domains: string[]; name: string; uuid: string }[]>()
  for (const candidate of hosts) {
    const holders = await client.applicationsHoldingHost(candidate)
    if (!holders.ok) {
      return {
        message: `خواندن دامنه‌های Coolify ناموفق بود: ${holders.message}`,
        state: 'refused',
      }
    }
    holdersByHost.set(candidate, holders.data)
  }

  const owned = await siteApplicationUuids(req, String(site.id))
  for (const candidate of hosts) {
    const foreign = (holdersByHost.get(candidate) ?? []).filter((holder) => !owned.has(holder.uuid))
    if (foreign.length) {
      return {
        message: `دامنهٔ ${candidate} در Coolify به اپلیکیشن «${foreign
          .map((holder) => holder.name || holder.uuid)
          .join('، ')}» تعلق دارد که متعلق به این سایت نیست؛ انتقال خودکار انجام نشد.`,
        state: 'refused',
      }
    }
  }

  const missing = hosts.filter(
    (candidate) => !(holdersByHost.get(candidate) ?? []).some((holder) => holder.uuid === appUuid),
  )
  if (!missing.length) return { state: 'held' }

  const existingApp = await client.applicationDomains(appUuid)
  if (!existingApp.ok) {
    return {
      message: `خواندن دامنه‌های اپلیکیشن ناموفق بود: ${existingApp.message}`,
      state: 'refused',
    }
  }

  const released: { domains: string[]; uuid: string }[] = []
  const putBack = async (): Promise<void> => {
    for (const holder of released) await client.setDomains(holder.uuid, holder.domains)
  }

  // Release only the hostnames this application does not hold yet from the site's
  // other applications.
  const holdersToRelease = new Map<string, { domains: string[]; uuid: string }>()
  for (const candidate of missing) {
    for (const holder of holdersByHost.get(candidate) ?? []) {
      if (holder.uuid === appUuid || holdersToRelease.has(holder.uuid)) continue
      holdersToRelease.set(holder.uuid, { domains: holder.domains, uuid: holder.uuid })
    }
  }
  for (const holder of holdersToRelease.values()) {
    const result = await client.setDomains(holder.uuid, withoutHosts(holder.domains, missing))
    if (!result.ok) {
      await putBack()
      return {
        message: `برداشتن دامنه از پوستهٔ قبلی ناموفق بود: ${result.message}`,
        state: 'refused',
      }
    }
    released.push(holder)
  }

  const ownDomains = [
    ...hosts.map((candidate) => deployOrigin(candidate)),
    ...(ownHost && !hosts.includes(ownHost) ? [deployOrigin(ownHost)] : []),
  ]
  const assigned = await client.setDomains(appUuid, ownDomains)
  if (!assigned.ok) {
    await putBack()
    return {
      message: `افزودن دامنه به پوستهٔ جدید ناموفق بود: ${assigned.message}`,
      state: 'refused',
    }
  }

  const restarted = await client.restart(appUuid)
  if (!restarted.ok) {
    await client.setDomains(appUuid, existingApp.data)
    await putBack()
    return {
      message: `راه‌اندازی مجدد پوسته روی دامنه ناموفق بود: ${restarted.message}`,
      state: 'refused',
    }
  }

  return { deploymentUuid: restarted.data.deploymentUuid, state: 'moving' }
}

/**
 * Undo a cut-over whose deployment then failed: the customer's domain goes back to
 * the site's serving application, and the failed application — whose container may
 * still carry routing labels for the domain — is stopped so it cannot answer for it.
 *
 * The serving application was never restarted during the cut-over, so its container
 * still routes the domain; this only makes its configuration say so again, so a later
 * restart of it keeps the domain. A no-op unless this deployment's application holds
 * the domain and a *different* deployment is the site's active one.
 */
export const returnSiteDomain = async (
  req: PayloadRequest,
  deploymentId: string,
): Promise<void> => {
  const deployment = (await req.payload.findByID({
    collection: 'site-deployments',
    depth: 0,
    disableErrors: true,
    id: deploymentId,
    overrideAccess: true,
    req,
  })) as unknown as null | Record<string, unknown>
  if (!deployment || deployment.domainMode !== 'direct' || !deployment.appUuid) return

  const site = (await req.payload.findByID({
    collection: 'sites',
    depth: 0,
    disableErrors: true,
    id: String(idOf(deployment.site)),
    overrideAccess: true,
    req,
  })) as unknown as null | Record<string, unknown>
  const activeId = idOf(site?.activeDeployment)
  if (!site || !site.domain || !activeId || activeId === deploymentId) return

  const active = (await req.payload.findByID({
    collection: 'site-deployments',
    depth: 0,
    disableErrors: true,
    id: activeId,
    overrideAccess: true,
    req,
  })) as unknown as null | Record<string, unknown>
  const servingApp = String(active?.appUuid ?? '')
  const failedApp = String(deployment.appUuid)
  if (!servingApp || servingApp === failedApp) return

  const target = await loadTarget(req, String(idOf(deployment.target)))
  if (!target) return
  const client = new CoolifyClient(target)
  const host = hostOfDomain(String(site.domain))
  const aliases = await directBindingAliases(req, site, deployment)
  const hosts = [host, ...aliases]

  const failed = await client.applicationDomains(failedApp)
  if (!failed.ok) return
  const failedDomains = failed.data
  if (!failedDomains.some((domain) => hostOfDomain(domain) === host)) return
  const movedHosts = hosts.filter((candidate) =>
    failedDomains.some((domain) => hostOfDomain(domain) === candidate),
  )

  const serving = await client.applicationDomains(servingApp)
  if (!serving.ok) return
  const servingDomains = serving.data

  await client.setDomains(failedApp, withoutHosts(failedDomains, movedHosts))
  await client.setDomains(servingApp, [
    ...movedHosts.map((candidate) => deployOrigin(candidate)),
    ...withoutHosts(servingDomains, movedHosts),
  ])
  await client.stop(failedApp)

  req.payload.logger.warn({
    msg: `deployment ${deploymentId}: failed after domain cut-over; ${movedHosts.join(', ')} returned to ${servingApp}`,
  })
}

export const verifyDeployment = async (
  req: PayloadRequest,
  deploymentId: string,
): Promise<{ message: string; ok: boolean }> => {
  const deployment = (await req.payload.findByID({
    collection: 'site-deployments',
    depth: 0,
    disableErrors: true,
    id: deploymentId,
    overrideAccess: true,
    req,
  })) as unknown as null | Record<string, unknown>

  if (!deployment) return { message: 'استقرار پیدا نشد.', ok: false }
  if (deployment.status !== 'verifying') {
    return {
      message: `استقرار در وضعیت «${String(deployment.status)}» است، نه «در حال بررسی سلامت».`,
      ok: false,
    }
  }

  const site = (await req.payload.findByID({
    collection: 'sites',
    depth: 0,
    disableErrors: true,
    id: String(idOf(deployment.site)),
    overrideAccess: true,
    req,
  })) as unknown as null | Record<string, unknown>

  const blocker = promotionBlocker(deployment, site)
  if (blocker) {
    await setDeploymentStatus(req, deploymentId, 'failed', { lastError: blocker })
    await returnSiteDomain(req, deploymentId)
    return { message: blocker, ok: false }
  }

  // The application itself, never the customer's domain (see `applicationHostOf`).
  const host = applicationHostOf(deployment)
  if (!host) return { message: 'میزبانی برای بررسی وجود ندارد.', ok: false }

  const pkg = (await req.payload.findByID({
    collection: 'theme-packages',
    depth: 0,
    disableErrors: true,
    id: String(idOf(deployment.themePackage)),
    overrideAccess: true,
    req,
  })) as unknown as null | Record<string, unknown>

  const declaredPath = String(pkg?.healthCheckPath ?? '')
  const probe = await probeHealth(`${deployOrigin(host)}${declaredPath || '/'}`)
  const status = probe.status

  /**
   * A declared health path is the theme's own promise to answer 200; Coolify's container
   * check holds it to the same. A redirect there means the container answers something
   * other than the endpoint it declared. Only the `/` fallback (no path declared) may
   * redirect — a site root sending `/` to `/fa` is normal.
   */
  const healthy =
    status !== undefined &&
    ((status >= 200 && status < 300) || (!declaredPath && status >= 300 && status < 400))

  if (!healthy) {
    const reason =
      status === undefined
        ? `پوسته پاسخ نداد: ${logLine(probe.error)}`
        : `بررسی سلامت پاسخ ${status} گرفت.`
    const notReady = status === undefined || NOT_ROUTED_YET.has(status)

    if (notReady) {
      /**
       * Not answering yet is retried by the next tick, until a deadline measured from the
       * *first* unanswered probe. `healthCheckedAt` holds that moment while the row is
       * `verifying` and is never moved forward by a retry: every retry still writes
       * `lastError`, which refreshes `updatedAt`, so the queue's one-hour staleness guard
       * alone would never fire and the row would be probed every minute forever.
       */
      const firstMiss = Date.parse(String(deployment.healthCheckedAt ?? ''))
      const deadline = healthDeadlineMs()
      const expired = Number.isFinite(firstMiss)
        ? Date.now() - firstMiss >= deadline
        : deadline <= 0

      if (!expired) {
        await req.payload.update({
          collection: 'site-deployments',
          data: {
            ...(Number.isFinite(firstMiss) ? {} : { healthCheckedAt: new Date().toISOString() }),
            lastError: reason,
          },
          depth: 0,
          id: deploymentId,
          overrideAccess: true,
          req,
        })
        return { message: 'پوسته هنوز پاسخ نداده است؛ دوباره بررسی می‌شود.', ok: false }
      }
    }

    await setDeploymentStatus(req, deploymentId, 'failed', {
      healthCheckedAt: new Date().toISOString(),
      lastError: reason,
    })
    await returnSiteDomain(req, deploymentId)
    return { message: reason, ok: false }
  }

  // A production build proven healthy on its own hostname takes the customer's domain
  // only now — see `moveSiteDomain`. Until it holds the domain it is not promoted.
  if (deployment.domainMode === 'direct' && site) {
    const target = await loadTarget(req, String(idOf(deployment.target)))
    if (!target) {
      await setDeploymentStatus(req, deploymentId, 'failed', {
        lastError: 'سرور استقرار در دسترس نیست یا توکن آن خوانا نیست.',
      })
      return { message: 'سرور استقرار در دسترس نیست.', ok: false }
    }

    const move = await moveSiteDomain(req, deployment, site, new CoolifyClient(target))
    if (move.state === 'refused') {
      await setDeploymentStatus(req, deploymentId, 'failed', {
        healthCheckedAt: new Date().toISOString(),
        lastError: move.message,
      })
      return { message: move.message, ok: false }
    }
    if (move.state === 'moving') {
      const message = `پوسته سالم است؛ دامنهٔ ${String(site.domain)} به آن منتقل شد و اپلیکیشن دوباره راه‌اندازی می‌شود.`
      await setDeploymentStatus(req, deploymentId, 'building', {
        healthCheckedAt: null,
        lastDeploymentUuid: move.deploymentUuid,
        lastError: null,
        logTail: message,
      })
      return { message, ok: true }
    }
  }

  await promoteDeployment(req, deployment)
  return { message: 'پوسته در حال سرویس‌دهی است.', ok: true }
}

/**
 * Make this deployment the site's renderer, and retire whatever it replaces.
 *
 * Order matters and is the opposite of intuition: the new row is marked `live`
 * *first*, then the old ones are stopped. Stopping first would leave a window in
 * which the site has no live deployment and `renderedBy` points at nothing.
 *
 * What it replaces depends on the mode. A production (`edge`/`direct`) deployment
 * replaces every other row of the site. A `preview` deployment replaces only other
 * previews: a rehearsal succeeding must never stop the deployment serving the
 * customer's domain, and never moves `renderedBy`.
 */
export const promoteDeployment = async (
  req: PayloadRequest,
  deployment: Record<string, unknown>,
): Promise<void> => {
  const deploymentId = String(deployment.id)
  const siteId = String(idOf(deployment.site))
  const mode = String(deployment.domainMode ?? 'preview')
  const appUuid = deployment.appUuid ? String(deployment.appUuid) : ''

  const promoted = await setDeploymentStatus(req, deploymentId, 'live', {
    deployedAt: new Date().toISOString(),
    healthCheckedAt: new Date().toISOString(),
    lastError: null,
  })
  if (!promoted) return

  try {
    const { recordDeploymentUsage } = await import('@/billing/usage/deployment-record')
    await recordDeploymentUsage(req, {
      commitSha: typeof deployment.commitSha === 'string' ? deployment.commitSha : null,
      deploymentId,
      mode,
      siteId,
    })
  } catch (error) {
    req.payload.logger.error({
      err: error as Error,
      msg: `deployment ${deploymentId}: usage measurement failed`,
    })
  }

  const siteBeforePromotion = (await req.payload.findByID({
    collection: 'sites',
    depth: 0,
    disableErrors: true,
    id: siteId,
    overrideAccess: true,
    req,
  })) as unknown as null | Record<string, unknown>

  /**
   * Capture the currently serving theme before superseding rows. `stopDeployment`
   * deliberately moves a site back to the built-in renderer when it stops the active
   * row; using the site after that would make every redeploy look like a first
   * adoption and would repaint customer branding with package defaults.
   */
  const previousActiveDeployment =
    siteBeforePromotion && idOf(siteBeforePromotion.activeDeployment)
      ? ((await req.payload.findByID({
          collection: 'site-deployments',
          depth: 0,
          disableErrors: true,
          id: String(idOf(siteBeforePromotion.activeDeployment)),
          overrideAccess: true,
          req,
        })) as unknown as null | Record<string, unknown>)
      : null
  const previousThemePackageId = idOf(previousActiveDeployment?.themePackage)
  const nextThemePackageId = idOf(deployment.themePackage)

  const { docs: candidates } = await req.payload.find({
    collection: 'site-deployments',
    depth: 0,
    limit: 50,
    overrideAccess: true,
    pagination: false,
    req,
    where: {
      and: [
        { site: { equals: siteId } },
        { id: { not_equals: deploymentId } },
        { status: { in: ['live', 'verifying', 'building', 'creating'] } },
      ],
    },
  })

  /**
   * Only the promoted row's own lane is superseded. A production promotion — a
   * re-run of the current version included — used to stop every other live row of
   * the site, so the preview lane's row was marked «جایگزین شد» and its application
   * stopped. The lanes are independent: a preview never stops production and a
   * production deploy never stops the preview. `laneForDeployment` reads `lane` and
   * falls back to the `domainMode` mapping for rows written before the column.
   */
  const lane = laneForDeployment(deployment)
  const previous = (candidates as unknown as Record<string, unknown>[]).filter(
    (row) => laneForDeployment(row) === lane,
  )

  for (const row of previous) {
    await stopDeployment(req, String(row.id), 'جایگزین شد با استقرار تازه.', {
      // Same application: the new row is running on it now.
      stopApplication: !appUuid || String(row.appUuid ?? '') !== appUuid,
    })
  }

  if (isProductionMode(mode)) {
    // Copy only on first successful adoption of a different theme. Redeploying the
    // same package or upgrading its commit must never reset customer branding.
    if (
      siteBeforePromotion &&
      nextThemePackageId &&
      previousThemePackageId !== nextThemePackageId
    ) {
      await applyThemeDesignDefaults(req, siteBeforePromotion, nextThemePackageId)
    }

    await req.payload.update({
      collection: 'sites',
      data: { activeDeployment: deploymentId, renderedBy: 'deployment' },
      depth: 0,
      id: siteId,
      overrideAccess: true,
      req,
    })
  }

  const site =
    (siteBeforePromotion &&
      ((await req.payload.findByID({
        collection: 'sites',
        depth: 0,
        disableErrors: true,
        id: siteId,
        overrideAccess: true,
        req,
      })) as unknown as null | Record<string, unknown>)) ??
    siteBeforePromotion

  if (mode === 'edge') requestThemeRoutesRegeneration(req, `deployment ${deploymentId} live (edge)`)

  await emitPlatformEvent(req, {
    data: { deployment: deploymentId, domainMode: mode },
    event: 'deployment.live',
    message: `پوسته روی ${String(deployment.domain ?? '')} در حال سرویس‌دهی است.`,
    site: site ?? siteId,
    targetCollection: 'site-deployments',
    targetId: deploymentId,
  })
}

export type StopOutcome = { applicationStopped: boolean; message: string; ok: boolean }

/**
 * Stop an application without deleting it.
 *
 * The same reasoning as "do not delete a site": Coolify keeps the application, its
 * volumes and its build history, and starting it again is one call. Deleting throws
 * away the only copy of what was running when something broke.
 *
 * Idempotent. Stopping a row that is already `stopped` asks Coolify to stop the
 * application again (the one step that can fail on a flaky network, so repeating it
 * is how an operator retries) but does not re-revoke, re-emit or touch the site.
 *
 * A Coolify failure does not make the row lie: it is still marked `stopped` — its key
 * is revoked and routing drops it either way — and the failure is written onto the
 * row so the operator knows the container may still be running.
 */
export const stopDeployment = async (
  req: PayloadRequest,
  deploymentId: string,
  reason: string,
  options: { stopApplication?: boolean } = {},
): Promise<StopOutcome> => {
  const deployment = (await req.payload.findByID({
    collection: 'site-deployments',
    depth: 0,
    disableErrors: true,
    id: deploymentId,
    overrideAccess: true,
    req,
  })) as unknown as null | Record<string, unknown>

  if (!deployment) return { applicationStopped: false, message: 'استقرار پیدا نشد.', ok: false }

  const status = String(deployment.status ?? '')
  if (status === 'removed') {
    return { applicationStopped: false, message: 'اپلیکیشن این استقرار حذف شده است.', ok: true }
  }

  // `failed` keeps its status and its reason — `failed → stopped` is not a legal move
  // — but a row that failed its health check can still have a container running on
  // its preview hostname, so the application is stopped all the same.
  const alreadyStopped = status === 'stopped' || status === 'failed'
  let applicationStopped = false
  let stopProblem: null | string = null

  if (options.stopApplication !== false && holdsApplication(status) && deployment.appUuid) {
    const target = await loadTarget(req, String(idOf(deployment.target)))
    if (!target) {
      stopProblem = 'سرور استقرار در دسترس نیست؛ اپلیکیشن در Coolify متوقف نشد.'
    } else {
      const result = await new CoolifyClient(target).stop(String(deployment.appUuid))
      if (result.ok) applicationStopped = true
      else stopProblem = `توقف اپلیکیشن در Coolify ناموفق بود: ${result.message}`
    }
    if (stopProblem) {
      req.payload.logger.error({
        msg: `deployment ${deploymentId}: ${stopProblem} — the container may still be serving; retry the stop.`,
      })
    }
  }

  const lastError = logLine(stopProblem ? `${reason} — ${stopProblem}` : reason)

  if (alreadyStopped) {
    if (status === 'stopped' && (stopProblem || applicationStopped)) {
      await req.payload.update({
        collection: 'site-deployments',
        data: { lastError },
        depth: 0,
        id: deploymentId,
        overrideAccess: true,
        req,
      })
    }
    return {
      applicationStopped,
      message: stopProblem ?? 'استقرار از قبل متوقف بود.',
      ok: true,
    }
  }

  await setDeploymentStatus(req, deploymentId, 'stopped', { lastError })
  await revokeDeploymentKey(req, deployment)

  const siteId = String(idOf(deployment.site))
  const site = (await req.payload.findByID({
    collection: 'sites',
    depth: 0,
    disableErrors: true,
    id: siteId,
    overrideAccess: true,
    req,
  })) as unknown as null | Record<string, unknown>

  // If this was the site's renderer, hand traffic back to the built-in one. A
  // suspended or stopped deployment must not leave a site pointing at a dead
  // container — `SiteHolding` and the platform renderer are the safe floor.
  if (site && String(idOf(site.activeDeployment)) === deploymentId) {
    await req.payload.update({
      collection: 'sites',
      data: { activeDeployment: null, renderedBy: 'platform' },
      depth: 0,
      id: siteId,
      overrideAccess: true,
      req,
    })
  }

  if (status === 'live' && deployment.domainMode === 'edge') {
    requestThemeRoutesRegeneration(req, `deployment ${deploymentId} stopped (edge)`)
  }

  await emitPlatformEvent(req, {
    data: { deployment: deploymentId, reason },
    event: 'deployment.stopped',
    message: `استقرار روی ${String(deployment.domain ?? '')} متوقف شد: ${reason}`,
    site: site ?? siteId,
    targetCollection: 'site-deployments',
    targetId: deploymentId,
  })

  return {
    applicationStopped,
    message: stopProblem ?? 'استقرار متوقف شد.',
    ok: true,
  }
}

/**
 * Stop every deployment of a site that holds, or is about to hold, a running
 * application — what suspension, archival and "revert to the built-in renderer" do.
 *
 * Each row is stopped independently: one Coolify call failing must not leave the
 * site's other applications running, and must not fail the caller. Nothing is
 * deleted and nothing is restarted later; resuming a site restores its eligibility
 * to be deployed, not its old containers.
 */
export const stopSiteDeployments = async (
  req: PayloadRequest,
  siteId: string,
  reason: string,
): Promise<{ failed: string[]; stopped: string[] }> => {
  const { docs } = await req.payload.find({
    collection: 'site-deployments',
    depth: 0,
    limit: 100,
    overrideAccess: true,
    pagination: false,
    req,
    where: {
      and: [
        { site: { equals: siteId } },
        {
          or: [
            { status: { in: [...ACTIVE_DEPLOYMENT_STATUSES] } },
            { and: [{ status: { equals: 'failed' } }, { appUuid: { exists: true } }] },
          ],
        },
      ],
    },
  })

  const stopped: string[] = []
  const failed: string[] = []
  const stoppedApps = new Set<string>()

  for (const row of docs as unknown as Record<string, unknown>[]) {
    const id = String(row.id)
    const appUuid = row.appUuid ? String(row.appUuid) : ''
    try {
      const outcome = await stopDeployment(req, id, reason, {
        stopApplication: !appUuid || !stoppedApps.has(appUuid),
      })
      if (appUuid && outcome.applicationStopped) stoppedApps.add(appUuid)
      ;(outcome.ok ? stopped : failed).push(id)
    } catch (error) {
      failed.push(id)
      req.payload.logger.error({
        err: error as Error,
        msg: `deployment ${id}: stop failed (${reason})`,
      })
    }
  }

  return { failed, stopped }
}

/**
 * Take one in-flight deployment one step further — the unit of work the queue task
 * and the console's «بررسی وضعیت» button share.
 *
 * `queued` runs the Coolify side, `creating`/`building` asks Coolify how the build is
 * going, and `verifying` health-checks and promotes. A build that just finished is
 * verified in the same call: the gap between "built" and "serving" is the part a
 * watching operator experiences as the feature being slow.
 */
export const advanceDeployment = async (
  req: PayloadRequest,
  deploymentId: string,
): Promise<{ changed: boolean; message?: string; status: string }> => {
  const row = (await req.payload.findByID({
    collection: 'site-deployments',
    depth: 0,
    disableErrors: true,
    id: deploymentId,
    overrideAccess: true,
    req,
  })) as unknown as null | Record<string, unknown>

  if (!row) return { changed: false, status: 'missing' }

  const status = String(row.status ?? '')

  const statusNow = async (): Promise<string> => {
    const after = await req.payload.findByID({
      collection: 'site-deployments',
      depth: 0,
      disableErrors: true,
      id: deploymentId,
      overrideAccess: true,
      req,
    })
    return String((after as null | { status?: unknown })?.status ?? 'missing')
  }

  if (status === 'queued') {
    const outcome = await runDeployment(req, deploymentId)
    const now = await statusNow()
    return {
      changed: now !== status,
      message: outcome.ok ? undefined : outcome.message,
      status: now,
    }
  }

  if (status === 'verifying') {
    const verified = await verifyDeployment(req, deploymentId)
    const now = await statusNow()
    return { changed: now !== status, message: verified.message, status: now }
  }

  const polled = await pollDeployment(req, deploymentId)
  if (polled.status === 'verifying') {
    const verified = await verifyDeployment(req, deploymentId)
    return { changed: true, message: verified.message, status: await statusNow() }
  }
  return polled
}
