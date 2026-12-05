/**
 * `pnpm seed:showcase` — idempotent seed of `showcase-datasets/`.
 *
 * The same function runs from `onInit`; this command is for a database that was
 * restored, a dataset version added while the app stayed up, or a rollout that wants
 * the result printed before traffic arrives.
 */
import config from '@payload-config'
import { getPayload } from 'payload'

import { seedShowcaseDatasets } from '@/showcase/datasets'

const payload = await getPayload({ config })
const summary = await seedShowcaseDatasets(payload)
payload.logger.info({ ...summary, msg: 'showcase datasets seeded' })
process.exit(0)
