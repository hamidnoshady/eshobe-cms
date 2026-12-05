import type { TaskConfig } from 'payload'

import { advanceShowcases } from './deploy'

/**
 * Drives in-flight showcase builds. Same once-a-minute schedule and single-replica
 * caveat as `advanceDeployments`; a showcase row is intentionally allowed to take
 * several ticks (build → verify → cut over), and every step is re-entrant.
 */
export const advanceShowcasesTask: TaskConfig<'advanceShowcases'> = {
  slug: 'advanceShowcases',
  handler: async ({ req }) => ({ output: await advanceShowcases(req) }),
  label: 'پیگیری دموهای در حال ساخت',
  outputSchema: [{ name: 'advanced', type: 'number' }],
  retries: 0,
  schedule: [{ cron: '* * * * *', hooks: {}, queue: 'default' }],
}
