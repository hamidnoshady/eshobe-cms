import type { PayloadRequest } from 'payload'

import { readyArtifactForCommit } from '@/deploy/artifacts'
import {
  CoolifyClient,
  boundedLabel,
  hostOfDomain,
} from '@/deploy/coolify'
import { resolveCommitSha } from '@/deploy/github'
import { resolveDeploymentPlan } from '@/deploy/plan'
import {
  effectiveRefFor,
  latestPackageCommit,
  loadTarget,
  manifestOf,
} from '@/deploy/service'
import { idOf } from '@/lib/ids'
import { isSafeGitRef, parseRepository, type ThemeManifest } from '@/lib/deploy/manifest'
import { deployOrigin } from '@/lib/deploy/previewUrl'
import { activeDatasetFor, datasetMatchesManifest, type ShowcaseDatasetData } from './datasets'
import { buildShowcaseEnvironment } from './env'

type Doc = Record<string, unknown>

const SHOWCASE_DOMAIN = (): string =>
  (process.env.SHOWCASE_DOMAIN || 'demo.bizamiz.ir').replace(/^\.+|\.+$/g, '').toLowerCase()

/**
 * The one Coolify environment every showcase application belongs to. Public and
 * candidate demo apps are not tenant deployments, so they must never be created in a
 * customer site's `production` environment. This is a platform rule, not a target
 * default that a future deploy-target edit may silently change.
 */
export const SHOWCASE_ENVIRONMENT_NAME = 'showcase'

/**
 * Refuse a placement that would put a showcase outside the dedicated env.
 *
 * `productionProjectUuid` is the project the tenant sites deploy to; the showcase env
 * lives in that same project (Coolify UI: customer sites → showcase). A target with no
 * production project falls back to its default project. Exported so the rule is tested
 * without touching Coolify.
 */
export const showcasePlacementProblem = (
  target: Doc,
  placement: { environmentName: string; projectUuid: string },
): null | string => {
  const project = text(target.productionProjectUuid) || text(target.projectUuid)
  if (project && placement.projectUuid !== project) {
    return 'دموهای نمایشگاه باید در همان پروژهٔ سایت‌های مشتری باشند.'
  }
  if (placement.environmentName !== SHOWCASE_ENVIRONMENT_NAME) {
    return `محیط Coolify دموهای نمایشگاه باید «${SHOWCASE_ENVIRONMENT_NAME}» باشد؛ محیط فعلی «${placement.environmentName}» است.`
  }
  return null
}

export const showcaseHostForKey = (key: string): string =>
  `${boundedLabel(key, 60) || 'theme'}.${SHOWCASE_DOMAIN()}`

export const showcaseCandidateHost = (hostname: string): string => {
  const [label, ...rest] = hostname.split('.')
  return `${boundedLabel(`candidate-${label ?? 'theme'}`, 63) || 'candidate'}.${rest.join('.')}`
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * Remove one hostname from a list of Coolify domains, preserving every other entry.
 *
 * A completed showcase cutover leaves the retired slot's application stopped but
 * still configured with the candidate hostname. The next reconcile picks the idle
 * slot, and `createApplication`/`repointApplication` then fails with Coolify's
 * `Domain conflicts detected` because the other application still claims it.
 */
export const domainsWithoutHost = (domains: string[], hostname: string): string[] => {
  const host = hostOfDomain(hostname)
  return domains.filter((domain) => hostOfDomain(domain) !== host)
}

const text = (value: unknown): string => String(value ?? '').trim()

const fail = async (
  req: PayloadRequest,
  id: string,
  message: string,
  extra: Doc = {},
): Promise<void> => {
  await req.payload.update({
    collection: 'theme-showcases',
    data: {
      lastCheckedAt: new Date().toISOString(),
      lastError: message.slice(0, 4000),
      status: 'failed',
      ...extra,
    } as never,
    depth: 0,
    id,
    overrideAccess: true,
    req,
  })
}

const statusOf = (row: Doc): string => text(row.status)

const findPackage = async (req: PayloadRequest, id: string): Promise<null | Doc> =>
  (await req.payload.findByID({
    collection: 'theme-packages',
    depth: 0,
    disableErrors: true,
    id,
    overrideAccess: true,
    req,
  })) as unknown as null | Doc

const resolveDesired = async (
  req: PayloadRequest,
  pkg: Doc,
): Promise<{ artifact: null | Doc; commit: null | string; message?: string }> => {
  const strategy = text(pkg.deploymentStrategy) || 'coolify_build'
  const pinned = text(pkg.pinnedCommit).toLowerCase()
  const synced = text(pkg.syncedCommitSha).toLowerCase()
  const known = pinned || synced || latestPackageCommit(pkg)?.toLowerCase() || null

  if (strategy === 'registry_image') {
    if (known) {
      const artifact = await readyArtifactForCommit(req, String(pkg.id), known)
      if (artifact) return { artifact, commit: known }
      return {
        artifact: null,
        commit: known,
        message: `آرتیفکت immutable برای کامیت ${known.slice(0, 8)} هنوز آماده نیست.`,
      }
    }
    const { docs } = await req.payload.find({
      collection: 'theme-artifacts',
      depth: 0,
      limit: 1,
      overrideAccess: true,
      pagination: false,
      req,
      sort: '-buildFinishedAt',
      where: { and: [{ themePackage: { equals: pkg.id } }, { status: { equals: 'ready' } }] },
    })
    const artifact = (docs[0] as unknown as Doc | undefined) ?? null
    return artifact
      ? { artifact, commit: text(artifact.commitSha).toLowerCase() || null }
      : { artifact: null, commit: null, message: 'هیچ آرتیفکت آماده‌ای برای این پوسته ثبت نشده است.' }
  }

  const ref = effectiveRefFor(pkg)
  if (!isSafeGitRef(ref)) return { artifact: null, commit: null, message: 'شاخه یا تگ پوسته نامعتبر است.' }
  if (known) return { artifact: null, commit: known }
  const repo = parseRepository(pkg.repository)
  if (!repo) return { artifact: null, commit: null, message: 'مخزن پوسته نامعتبر است.' }
  const commit = await resolveCommitSha(String(pkg.repository), ref)
  return commit
    ? { artifact: null, commit: commit.toLowerCase() }
    : { artifact: null, commit: null, message: `کامیت شاخهٔ «${ref}» از گیت‌هاب خوانده نشد.` }
}

export const ensureShowcaseForPackage = async (
  req: PayloadRequest,
  packageId: string,
): Promise<null | string> => {
  const pkg = await findPackage(req, packageId)
  if (!pkg) return null
  const manifest = manifestOf(pkg)
  if (!manifest?.showcase?.dataset) {
    // A theme without a dataset declaration has no automatic demo. Existing rows are
    // left alone; removing them is an explicit operator action.
    return null
  }
  const existing = await req.payload.find({
    collection: 'theme-showcases',
    depth: 0,
    limit: 1,
    overrideAccess: true,
    pagination: false,
    req,
    where: { themePackage: { equals: packageId } },
  })
  const row = existing.docs[0] as unknown as Doc | undefined
  const themeKey = manifest.key || String(pkg.key ?? 'theme')
  const hostname = text(row?.hostname) || showcaseHostForKey(themeKey)
  if (!row) {
    const created = await req.payload.create({
      collection: 'theme-showcases',
      data: {
        candidateHostname: showcaseCandidateHost(hostname),
        datasetKey: manifest.showcase.dataset,
        hostname,
        status: 'draft',
        themeKey,
        themePackage: packageId,
      } as never,
      depth: 0,
      overrideAccess: true,
      req,
    })
    return String((created as { id: unknown }).id)
  }
  if (row.datasetKey !== manifest.showcase.dataset) {
    await req.payload.update({
      collection: 'theme-showcases',
      data: { datasetKey: manifest.showcase.dataset, status: 'draft' },
      depth: 0,
      id: String(row.id),
      overrideAccess: true,
      req,
    })
  }
  return String(row.id)
}

/**
 * Validate the assignment and stage the desired build. The actual Coolify work is
 * done by `advanceShowcase`, which the queue calls once a minute (and an operator
 * action calls immediately).
 */
export const reconcileShowcase = async (
  req: PayloadRequest,
  showcaseId: string,
  options: { force?: boolean } = {},
): Promise<{ message?: string; ok: boolean }> => {
  const row = (await req.payload.findByID({
    collection: 'theme-showcases',
    depth: 0,
    disableErrors: true,
    id: showcaseId,
    overrideAccess: true,
    req,
  })) as unknown as null | Doc
  if (!row) return { message: 'دموی پوسته پیدا نشد.', ok: false }
  if (row.status === 'archived') return { message: 'این دمو بایگانی شده است.', ok: false }

  const pkgId = idOf(row.themePackage)
  if (!pkgId) return { message: 'پوستهٔ این دمو پیدا نشد.', ok: false }
  const pkg = await findPackage(req, pkgId)
  if (!pkg) return { message: 'پوستهٔ این دمو پیدا نشد.', ok: false }
  const manifest = manifestOf(pkg)
  if (!manifest) {
    await fail(req, showcaseId, 'مانیفست پوسته خوانده نشده یا نامعتبر است. ابتدا همگام‌سازی کنید.')
    return { message: 'مانیفست پوسته معتبر نیست.', ok: false }
  }
  if (pkg.status !== 'published') {
    await fail(req, showcaseId, 'پوسته منتشر نشده است؛ دمو فقط برای پوستهٔ منتشرشده ساخته می‌شود.')
    return { message: 'پوسته منتشر نشده است.', ok: false }
  }
  const datasetKey = manifest.showcase?.dataset ?? text(row.datasetKey)
  if (!datasetKey) {
    await fail(req, showcaseId, 'این پوسته showcase.dataset را اعلام نکرده است.')
    return { message: 'دادهٔ نمایشی اعلام نشده است.', ok: false }
  }
  const active = await activeDatasetFor(req.payload, datasetKey)
  if (!active) {
    await fail(req, showcaseId, `دادهٔ نمایشی فعالی با کلید «${datasetKey}» وجود ندارد.`)
    return { message: 'دادهٔ نمایشی فعال نیست.', ok: false }
  }
  const check = datasetMatchesManifest(active.data, manifest)
  if (!check.ok) {
    await fail(req, showcaseId, check.errors.join(' '))
    return { message: check.errors[0] ?? 'دادهٔ نمایشی با پوسته سازگار نیست.', ok: false }
  }

  const desired = await resolveDesired(req, pkg)
  if (!desired.commit) {
    await fail(req, showcaseId, desired.message ?? 'نسخهٔ قابل استقرار پیدا نشد.')
    return { message: desired.message ?? 'نسخهٔ قابل استقرار پیدا نشد.', ok: false }
  }
  if (String(pkg.deploymentStrategy) === 'registry_image' && !desired.artifact) {
    await fail(req, showcaseId, desired.message ?? 'آرتیفکت آماده نیست.')
    return { message: desired.message ?? 'آرتیفکت آماده نیست.', ok: false }
  }

  const sameBuild =
    text(row.liveCommit).toLowerCase() === desired.commit.toLowerCase() &&
    Number(row.liveDatasetRevision ?? 0) === active.data.version &&
    (String(pkg.deploymentStrategy) !== 'registry_image' ||
      idOf(row.liveArtifact) === String(desired.artifact?.id ?? ''))
  if (sameBuild && row.status === 'ready' && !options.force) {
    await req.payload.update({
      collection: 'theme-showcases',
      data: { dataset: String(active.doc.id), lastCheckedAt: new Date().toISOString() },
      depth: 0,
      id: showcaseId,
      overrideAccess: true,
      req,
    })
    return { ok: true }
  }

  await req.payload.update({
    collection: 'theme-showcases',
    data: {
      dataset: String(active.doc.id),
      desiredArtifact: desired.artifact ? String(desired.artifact.id) : null,
      desiredCommit: desired.commit,
      desiredDatasetRevision: active.data.version,
      lastError: null,
      requestedAt: new Date().toISOString(),
      status: 'queued',
    } as never,
    depth: 0,
    id: showcaseId,
    overrideAccess: true,
    req,
  })
  return { ok: true }
}

const appNames = (themeKey: string): { a: string; b: string } => ({
  a: boundedLabel(`showcase-${themeKey}-a`, 60) || 'showcase-a',
  b: boundedLabel(`showcase-${themeKey}-b`, 60) || 'showcase-b',
})

const pickCandidateSlot = (row: Doc, themeKey: string): { name: string } => {
  const names = appNames(themeKey)
  const publicName = text(row.publicAppName)
  return publicName === names.a ? { name: names.b } : { name: names.a }
}

const deriveSource = (
  plan: ReturnType<typeof resolveDeploymentPlan> & { ok: true },
  manifest: ThemeManifest,
  pkg: Doc,
  repo: { name: string; owner: string },
) => {
  const source = plan.plan.source
  if (source.type === 'registry-image') {
    return {
      digest: source.digest,
      image: source.image,
      registryCredentialUuid: plan.plan.access.registryCredentialUuid,
      type: 'registry-image' as const,
    }
  }
  return {
    access: plan.plan.access.gitMethod ?? 'public',
    baseDirectory: manifest.build.baseDirectory,
    branch: source.branch,
    buildCommand: manifest.build.buildCommand,
    buildPack: source.buildPack,
    commitSha: source.commitSha ?? null,
    dockerfileLocation: manifest.build.dockerfileLocation,
    githubAppUuid: plan.plan.access.githubAppUuid,
    installCommand: manifest.build.installCommand,
    isStatic: manifest.build.isStatic,
    privateKeyUuid: plan.plan.access.privateKeyUuid,
    publishDirectory: manifest.build.publishDirectory,
    repository:
      plan.plan.access.gitMethod === 'public'
        ? `https://github.com/${repo.owner}/${repo.name}`
        : `${repo.owner}/${repo.name}`,
    startCommand: manifest.build.startCommand,
    type: 'git' as const,
  }
}

const startBuild = async (req: PayloadRequest, id: string): Promise<void> => {
  const row = (await req.payload.findByID({
    collection: 'theme-showcases',
    depth: 0,
    disableErrors: true,
    id,
    overrideAccess: true,
    req,
  })) as unknown as null | Doc
  if (!row || row.status !== 'queued') return

  // Claim exactly once, even if the queue and an operator action overlap.
  const claimed = await req.payload.update({
    collection: 'theme-showcases',
    data: { lastCheckedAt: new Date().toISOString(), status: 'building' },
    depth: 0,
    overrideAccess: true,
    req,
    where: { and: [{ id: { equals: id } }, { status: { equals: 'queued' } }] },
  })
  if (!claimed.docs.length) return

  const pkgId = idOf(row.themePackage)
  const datasetKey = text(row.datasetKey)
  if (!pkgId || !datasetKey) return fail(req, id, 'پوسته یا دادهٔ نمایشی این ردیف ناقص است.')
  const pkg = await findPackage(req, pkgId)
  if (!pkg) return fail(req, id, 'پوستهٔ این دمو پیدا نشد.')
  const manifest = manifestOf(pkg)
  if (!manifest) return fail(req, id, 'مانیفست پوسته معتبر نیست.')
  const active = await activeDatasetFor(req.payload, datasetKey)
  if (!active) return fail(req, id, 'دادهٔ نمایشی فعال نیست.')
  const check = datasetMatchesManifest(active.data, manifest)
  if (!check.ok) return fail(req, id, check.errors.join(' '))

  const targetId = idOf(pkg.defaultTarget) || idOf(row.target)
  const target = targetId ? await req.payload.findByID({
    collection: 'deploy-targets',
    depth: 0,
    disableErrors: true,
    id: targetId,
    overrideAccess: true,
    req,
  }) as unknown as null | Doc : null
  const targetDoc = target ?? ((await req.payload.find({
    collection: 'deploy-targets',
    depth: 0,
    limit: 1,
    overrideAccess: true,
    req,
    sort: 'createdAt',
    where: { active: { equals: true } },
  })).docs[0] as unknown as Doc | undefined)
  if (!targetDoc) return fail(req, id, 'سرور استقرار فعالی وجود ندارد.')
  const loadedTarget = await loadTarget(req, String(targetDoc.id), 'preview')
  if (!loadedTarget) return fail(req, id, 'توکن Coolify این سرور خوانا نیست.')

  const desired = await resolveDesired(req, pkg)
  if (!desired.commit || (String(pkg.deploymentStrategy) === 'registry_image' && !desired.artifact)) {
    return fail(req, id, desired.message ?? 'نسخهٔ قابل استقرار پیدا نشد.')
  }

  const repo = parseRepository(pkg.repository)
  if (!repo) return fail(req, id, 'مخزن پوسته نامعتبر است.')
  const ref = effectiveRefFor(pkg)
  const branch = desired.commit && /^[0-9a-f]{40}$/i.test(ref) ? String(pkg.defaultRef || 'main') : ref
  const planResult = resolveDeploymentPlan({
    artifact: desired.artifact,
    branch,
    commitSha: desired.commit,
    deployTarget: targetDoc,
    lane: 'preview',
    themePackage: pkg,
  })
  if (!planResult.ok) return fail(req, id, planResult.message)
  const plan = planResult.plan

  const placementProblem = showcasePlacementProblem(targetDoc, plan.placement)
  if (placementProblem) return fail(req, id, placementProblem)

  const client = new CoolifyClient(loadedTarget)
  const hostname = text(row.hostname)
  const candidateHostname = text(row.candidateHostname) || showcaseCandidateHost(hostname)
  const slot = pickCandidateSlot(row, String(manifest.key || pkg.key || 'theme'))
  let appUuid = text(row.candidateAppUuid)
  if (!appUuid) {
    const found = await client.findApplicationScoped({
      name: slot.name,
      projectUuid: plan.placement.projectUuid,
      serverUuid: plan.placement.serverUuid,
    })
    if (!found.ok) return fail(req, id, `خواندن اپلیکیشن‌های Coolify ناموفق بود: ${found.message}`)
    appUuid = found.data?.uuid ?? ''
  }

  const source = deriveSource(planResult, manifest, pkg, repo)
  const candidateOrigin = deployOrigin(candidateHostname)

  // Release the candidate hostname from every other application before we create or
  // re-point ours. The retired slot keeps its domains after a cutover, so without
  // this the next reconcile can never build a candidate.
  const holders = await client.applicationsHoldingHost(candidateHostname)
  if (!holders.ok) return fail(req, id, `بررسی دامنهٔ دمو ناموفق بود: ${holders.message}`)
  for (const holder of holders.data) {
    if (appUuid && holder.uuid === appUuid) continue
    const moved = await client.setDomains(holder.uuid, domainsWithoutHost(holder.domains, candidateHostname))
    if (!moved.ok) return fail(req, id, `آزادسازی دامنهٔ دمو ناموفق بود: ${moved.message}`)
  }

  if (!appUuid) {
    const created = await client.createApplication({
      domains: [candidateOrigin],
      healthCheckPath: manifest.build.healthCheckPath,
      name: slot.name,
      port: manifest.build.port,
      source,
    })
    if (!created.ok) {
      return fail(req, id, `ساخت اپلیکیشن دمو در Coolify ناموفق بود: ${created.message}`, {
        logTail: created.detail ?? null,
      })
    }
    appUuid = String(created.data.uuid ?? '')
    if (!appUuid) return fail(req, id, 'Coolify شناسهٔ اپلیکیشن دمو را برنگرداند.')
  } else {
    const repointed = await client.repointApplication(appUuid, {
      domains: candidateOrigin,
      healthCheckPath: manifest.build.healthCheckPath,
      port: manifest.build.port,
      source:
        plan.source.type === 'registry-image'
          ? { digest: plan.source.digest, image: plan.source.image, type: 'registry-image' }
          : {
              baseDirectory: manifest.build.baseDirectory,
              branch: plan.source.branch,
              buildCommand: manifest.build.buildCommand,
              buildPack: plan.source.buildPack,
              commitSha: plan.source.commitSha ?? null,
              dockerfileLocation: manifest.build.dockerfileLocation,
              installCommand: manifest.build.installCommand,
              publishDirectory: manifest.build.publishDirectory,
              repository:
                plan.access.gitMethod === 'public'
                  ? `https://github.com/${repo.owner}/${repo.name}`
                  : `${repo.owner}/${repo.name}`,
              startCommand: manifest.build.startCommand,
              type: 'git' as const,
            },
    })
    if (!repointed.ok) {
      return fail(req, id, `به‌روزرسانی اپلیکیشن دمو ناموفق بود: ${repointed.message}`, {
        logTail: repointed.detail ?? null,
      })
    }
  }

  await req.payload.update({
    collection: 'theme-showcases',
    data: {
      candidateAppName: slot.name,
      candidateAppUuid: appUuid,
      candidateHostname,
      dataset: String(active.doc.id),
      desiredArtifact: desired.artifact ? String(desired.artifact.id) : null,
      desiredCommit: desired.commit,
      desiredDatasetRevision: active.data.version,
      target: String(targetDoc.id),
    } as never,
    depth: 0,
    id,
    overrideAccess: true,
    req,
  })

  const environment = buildShowcaseEnvironment({
    dataset: active.data,
    hostname,
    manifest,
    showcaseId: id,
  })
  if (environment.errors.length) return fail(req, id, environment.errors.join(' '))
  const envResult = await client.setEnvironment(appUuid, environment.variables)
  if (!envResult.ok) {
    return fail(req, id, `نوشتن متغیرهای محیطی دمو ناموفق بود: ${envResult.message}`, {
      logTail: envResult.detail ?? null,
    })
  }

  const deployed = await client.deploy(appUuid)
  if (!deployed.ok) {
    return fail(req, id, `شروع ساخت دمو ناموفق بود: ${deployed.message}`, {
      logTail: deployed.detail ?? null,
    })
  }
  await req.payload.update({
    collection: 'theme-showcases',
    data: {
      lastDeploymentUuid: deployed.data.deploymentUuid,
      lastError: null,
      status: 'building',
    } as never,
    depth: 0,
    id,
    overrideAccess: true,
    req,
  })
}

const fetchCheck = async (url: string): Promise<{ bodySize: number; contentType: string; status: number }> => {
  let last = { bodySize: 0, contentType: '', status: 0 }
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const response = await fetch(url, {
        headers: { accept: 'text/html,application/xhtml+xml,application/json;q=0.8' },
        redirect: 'follow',
        signal: AbortSignal.timeout(20_000),
      })
      const body = await response.arrayBuffer()
      last = {
        bodySize: body.byteLength,
        contentType: response.headers.get('content-type') ?? '',
        status: response.status,
      }
      if (response.status < 500 && response.status !== 0) return last
    } catch {
      last = { bodySize: 0, contentType: '', status: 0 }
    }
    await sleep(2000)
  }
  return last
}

const waitForHost = async (
  hostname: string,
  dataset: ShowcaseDatasetData,
  attempts = 12,
): Promise<{ failures: string[]; ok: boolean }> => {
  let result = await verifyHost(hostname, dataset)
  for (let attempt = 1; attempt < attempts && !result.ok; attempt += 1) {
    await sleep(5000)
    result = await verifyHost(hostname, dataset)
  }
  return result
}

const verifyHost = async (
  hostname: string,
  dataset: ShowcaseDatasetData,
): Promise<{ failures: string[]; ok: boolean }> => {
  const failures: string[] = []
  const base = deployOrigin(hostname)
  for (const path of ['/', ...dataset.verifyPaths.filter((entry) => entry !== '/')]) {
    const result = await fetchCheck(`${base}${path}`)
    if (result.status < 200 || result.status >= 400 || result.bodySize < 200) {
      failures.push(`${path} → ${result.status || 'network'}`)
    }
  }
  const firstMedia = Object.keys(dataset.media).find((file) => file !== 'logo.svg')
  if (firstMedia) {
    const media = await fetchCheck(`${base}/api/media/file/${encodeURIComponent(firstMedia)}`)
    if (media.status !== 200 || !media.contentType.startsWith('image/')) {
      failures.push(`media ${firstMedia} → ${media.status || 'network'}`)
    }
  }
  return { failures, ok: failures.length === 0 }
}

const cutover = async (req: PayloadRequest, id: string): Promise<void> => {
  const row = (await req.payload.findByID({
    collection: 'theme-showcases',
    depth: 0,
    disableErrors: true,
    id,
    overrideAccess: true,
    req,
  })) as unknown as null | Doc
  if (!row || row.status !== 'verifying') return
  const pkgId = idOf(row.themePackage)
  const datasetKey = text(row.datasetKey)
  if (!pkgId || !datasetKey) return fail(req, id, 'ردیف دمو ناقص است.')
  const pkg = await findPackage(req, pkgId)
  if (!pkg) return fail(req, id, 'پوسته پیدا نشد.')
  const targetId = idOf(row.target)
  if (!targetId) return fail(req, id, 'سرور استقرار دمو مشخص نیست.')
  const loadedTarget = await loadTarget(req, String(targetId))
  if (!loadedTarget) return fail(req, id, 'توکن Coolify این سرور خوانا نیست.')
  const active = await activeDatasetFor(req.payload, datasetKey)
  if (!active) return fail(req, id, 'دادهٔ نمایشی فعال نیست.')

  const client = new CoolifyClient(loadedTarget)
  const hostname = text(row.hostname)
  const candidateHostname = text(row.candidateHostname)
  const candidateUuid = text(row.candidateAppUuid)
  const publicUuid = text(row.publicAppUuid)
  if (!candidateUuid) return fail(req, id, 'اسلات کاندید دمو مشخص نیست.')

  const candidate = await waitForHost(candidateHostname, active.data)
  if (!candidate.ok) {
    return fail(req, id, `دموی جدید سلامت نداد: ${candidate.failures.join('، ')}`, {
      logTail: 'candidate verification failed; public demo was not changed.',
    })
  }

  // Release the public hostname from any app that still holds it, then give it to
  // the verified candidate. The old application keeps serving until this succeeds.
  const holders = await client.applicationsHoldingHost(hostname)
  if (!holders.ok) return fail(req, id, `خواندن دارندهٔ دامنه ناموفق بود: ${holders.message}`)
  for (const holder of holders.data) {
    if (holder.uuid === candidateUuid) continue
    if (publicUuid && holder.uuid !== publicUuid) continue
    const next = holder.domains.filter((domain) => domain !== deployOrigin(hostname))
    const written = await client.setDomains(holder.uuid, next)
    if (!written.ok) return fail(req, id, `آزادکردن دامنه از اپلیکیشن قبلی ناموفق بود: ${written.message}`)
  }

  const assigned = await client.setDomains(candidateUuid, [deployOrigin(hostname), deployOrigin(candidateHostname)])
  if (!assigned.ok) return fail(req, id, `انتقال دامنه به کاندید ناموفق بود: ${assigned.message}`)

  const restarted = await client.restart(candidateUuid)
  if (restarted.ok && restarted.data.deploymentUuid) {
    for (let attempt = 0; attempt < 12; attempt += 1) {
      await sleep(5000)
      const status = await client.deploymentStatus(restarted.data.deploymentUuid)
      if (status.ok && status.data.status === 'succeeded') break
      if (status.ok && status.data.status === 'failed') break
    }
  }

  const live = await waitForHost(hostname, active.data)
  if (!live.ok) {
    // Rollback: take the public hostname off the candidate and put it back on the
    // last healthy application, then re-verify. The row records the failure.
    await client.setDomains(candidateUuid, [deployOrigin(candidateHostname)])
    if (publicUuid) {
      await client.setDomains(publicUuid, [deployOrigin(hostname)])
      const restore = await client.restart(publicUuid)
      if (restore.ok && restore.data.deploymentUuid) {
        for (let attempt = 0; attempt < 8; attempt += 1) {
          await sleep(4000)
          const status = await client.deploymentStatus(restore.data.deploymentUuid)
          if (status.ok && ['succeeded', 'failed'].includes(status.data.status)) break
        }
      }
    }
    return fail(req, id, `دموی منتشرشده سلامت نداد و به نسخهٔ قبلی برگشت: ${live.failures.join('، ')}`, {
      logTail: 'cutover verification failed; previous public application restored.',
    })
  }

  const now = new Date().toISOString()
  const previousArtifact = idOf(row.liveArtifact) ? String(idOf(row.liveArtifact)) : null
  await req.payload.update({
    collection: 'theme-showcases',
    data: {
      candidateAppName: text(row.publicAppName) || null,
      candidateAppUuid: publicUuid || null,
      cutoverAt: now,
      dataset: String(active.doc.id),
      lastCheckedAt: now,
      lastError: null,
      lastHealthyAt: now,
      liveArtifact: row.desiredArtifact ?? null,
      liveCommit: text(row.desiredCommit) || null,
      liveDatasetRevision: Number(row.desiredDatasetRevision ?? active.data.version),
      previousArtifact: previousArtifact,
      previousCommit: text(row.liveCommit) || null,
      previousDatasetRevision: Number(row.liveDatasetRevision ?? 0) || null,
      publicAppName: text(row.candidateAppName) || null,
      publicAppUuid: candidateUuid,
      status: 'ready',
    } as never,
    depth: 0,
    id,
    overrideAccess: true,
    req,
  })

  // Stop the superseded application, never delete it: it is the rollback target and
  // its build history is evidence.
  if (publicUuid && publicUuid !== candidateUuid) {
    await client.stop(publicUuid)
  }
}

export const advanceShowcase = async (req: PayloadRequest, id: string): Promise<void> => {
  const row = (await req.payload.findByID({
    collection: 'theme-showcases',
    depth: 0,
    disableErrors: true,
    id,
    overrideAccess: true,
    req,
  })) as unknown as null | Doc
  if (!row) return
  const status = statusOf(row)

  if (status === 'queued') {
    await startBuild(req, id)
    return
  }

  if (status === 'building') {
    const updatedAt = Date.parse(String(row.updatedAt ?? ''))
    if (Number.isFinite(updatedAt) && Date.now() - updatedAt > 30 * 60_000) {
      return fail(req, id, 'ساخت دمو بیش از ۳۰ دقیقه بدون تغییر ماند.')
    }
    const targetId = idOf(row.target)
    if (!targetId) return fail(req, id, 'سرور استقرار مشخص نیست.')
    const loadedTarget = await loadTarget(req, String(targetId))
    if (!loadedTarget) return fail(req, id, 'توکن Coolify خوانا نیست.')
    const client = new CoolifyClient(loadedTarget)
    const deploymentUuid = text(row.lastDeploymentUuid)
    if (!deploymentUuid) return fail(req, id, 'شناسهٔ استقرار Coolify ثبت نشده است.')
    for (let attempt = 0; attempt < 18; attempt += 1) {
      const result = await client.deploymentStatus(deploymentUuid)
      if (!result.ok) {
        // A proxy hiccup is not a build failure. Leave the row building; the next
        // queue tick polls again instead of turning a transient outage into a red
        // demo that needs a manual retry.
        if (result.status === 0 || result.status >= 500) return
        return fail(req, id, `خواندن وضعیت ساخت ناموفق بود: ${result.message}`)
      }
      if (result.data.status === 'succeeded') {
        await req.payload.update({
          collection: 'theme-showcases',
          data: { lastCheckedAt: new Date().toISOString(), status: 'verifying' },
          depth: 0,
          id,
          overrideAccess: true,
          req,
        })
        return cutover(req, id)
      }
      if (result.data.status === 'failed') {
        return fail(req, id, `ساخت دمو در Coolify ناموفق شد (${result.data.raw}).`)
      }
      await sleep(5000)
    }
    return
  }

  if (status === 'verifying') return cutover(req, id)
}

export const advanceShowcases = async (req: PayloadRequest): Promise<{ advanced: number }> => {
  const { docs } = await req.payload.find({
    collection: 'theme-showcases',
    depth: 0,
    limit: 5,
    overrideAccess: true,
    pagination: false,
    req,
    sort: 'updatedAt',
    where: { status: { in: ['queued', 'building', 'verifying'] } },
  })
  let advanced = 0
  for (const row of docs as unknown as Doc[]) {
    try {
      await advanceShowcase(req, String(row.id))
      advanced += 1
    } catch (error) {
      req.payload.logger.error({ err: error as Error, msg: `showcase ${String(row.id)} advance failed` })
    }
  }
  return { advanced }
}

export const archiveShowcase = async (req: PayloadRequest, id: string): Promise<void> => {
  const row = (await req.payload.findByID({
    collection: 'theme-showcases',
    depth: 0,
    disableErrors: true,
    id,
    overrideAccess: true,
    req,
  })) as unknown as null | Doc
  if (!row) return
  const targetId = idOf(row.target)
  if (targetId) {
    const loadedTarget = await loadTarget(req, String(targetId))
    if (loadedTarget) {
      const client = new CoolifyClient(loadedTarget)
      for (const key of ['publicAppUuid', 'candidateAppUuid']) {
        const uuid = text(row[key])
        if (uuid) {
          await client.setDomains(uuid, [])
          await client.stop(uuid)
        }
      }
    }
  }
  await req.payload.update({
    collection: 'theme-showcases',
    data: { archivedAt: new Date().toISOString(), status: 'archived' },
    depth: 0,
    id,
    overrideAccess: true,
    req,
  })
}

export const rollbackShowcase = async (req: PayloadRequest, id: string): Promise<{ message?: string; ok: boolean }> => {
  const row = (await req.payload.findByID({
    collection: 'theme-showcases',
    depth: 0,
    disableErrors: true,
    id,
    overrideAccess: true,
    req,
  })) as unknown as null | Doc
  if (!row) return { message: 'دمو پیدا نشد.', ok: false }
  const previousCommit = text(row.previousCommit)
  const previousArtifact = idOf(row.previousArtifact)
  if (!previousCommit && !previousArtifact) {
    return { message: 'نسخهٔ سالم قبلی برای بازگشت ثبت نشده است.', ok: false }
  }
  await req.payload.update({
    collection: 'theme-showcases',
    data: {
      desiredArtifact: previousArtifact,
      desiredCommit: previousCommit || null,
      desiredDatasetRevision: Number(row.previousDatasetRevision ?? 0) || null,
      lastError: null,
      requestedAt: new Date().toISOString(),
      status: 'queued',
    } as never,
    depth: 0,
    id,
    overrideAccess: true,
    req,
  })
  return { ok: true }
}
