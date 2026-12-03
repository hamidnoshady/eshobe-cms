/**
 * Seed the IRPOWER TLD catalogue: `pnpm seed:domain-tlds`.
 *
 * Idempotent. Existing rows (for example the negotiated `.com` cost already in
 * production) are left untouched by default; pass `--update-existing` to replace
 * their costs with the list below. Prices are wholesale, in Toman, per year.
 */
import config from '@payload-config'
import { createLocalReq, getPayload } from 'payload'

import { DOMAIN_TLD_SEED } from './domain-tlds'

const payload = await getPayload({ config })
const req = await createLocalReq({}, payload)
const updateExisting = process.argv.includes('--update-existing')

let created = 0
let updated = 0
let skipped = 0

for (const product of DOMAIN_TLD_SEED) {
  const found = await payload.find({
    collection: 'domain-reseller-products',
    depth: 0,
    limit: 1,
    overrideAccess: true,
    pagination: false,
    req,
    where: { tld: { equals: product.tld } },
  })

  const existing = found.docs[0]
  if (existing) {
    if (!updateExisting) {
      skipped += 1
      continue
    }
    await payload.update({
      id: existing.id,
      collection: 'domain-reseller-products',
      data: { ...product, currency: 'IRT' },
      depth: 0,
      overrideAccess: true,
      req,
    })
    updated += 1
    continue
  }

  await payload.create({
    collection: 'domain-reseller-products',
    data: { ...product, currency: 'IRT' },
    depth: 0,
    overrideAccess: true,
    req,
  })
  created += 1
}

payload.logger.info(
  `Domain TLD catalogue: ${created} created, ${updated} updated, ${skipped} skipped.`,
)
process.exit(0)
