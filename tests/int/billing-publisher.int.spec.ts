// @vitest-environment node
import type { PayloadRequest } from 'payload'
import { afterEach, expect, it, vi } from 'vitest'

import { postUsageBatch } from '@/billing/client/publish'
import {
  leaseOutboxBatch,
  markOutboxRetry,
  outboxEventToContract,
  recoverStaleSending,
} from '@/billing/usage/outbox'
import { publishUsageBatch } from '@/billing/usage/publisher'

vi.mock('@/billing/client/publish', () => ({ postUsageBatch: vi.fn() }))
vi.mock('@/billing/usage/outbox', () => ({
  leaseOutboxBatch: vi.fn(),
  markOutboxRetry: vi.fn(),
  markOutboxSent: vi.fn(),
  outboxEventToContract: vi.fn(),
  recoverStaleSending: vi.fn(),
}))

afterEach(() => {
  vi.resetAllMocks()
  vi.unstubAllEnvs()
})

const setup = () => {
  const error = vi.fn()
  const findByID = vi.fn().mockResolvedValue({ id: 'outbox-1' })
  return { error, req: { payload: { findByID, logger: { error } } } as unknown as PayloadRequest }
}

it.each([undefined, '   '])('skips publishing without a billing URL (%s)', async (url) => {
  vi.stubEnv('CENTRAL_BILLING_URL', url)
  const { error, req } = setup()

  await expect(publishUsageBatch(req)).resolves.toMatchObject({ leased: 0, transient: 0 })
  expect(recoverStaleSending).not.toHaveBeenCalled()
  expect(leaseOutboxBatch).not.toHaveBeenCalled()
  expect(postUsageBatch).not.toHaveBeenCalled()
  expect(error).not.toHaveBeenCalled()
})

it('still retries and logs a failure when central billing is configured', async () => {
  vi.stubEnv('CENTRAL_BILLING_URL', 'https://billing.example.test')
  const { error, req } = setup()
  const row = {
    attemptCount: 1,
    eventId: 'event-1',
    id: 'outbox-1',
    kind: 'usage',
    leaseToken: 'lease-1',
    quantity: 1,
    status: 'sending',
  }
  vi.mocked(recoverStaleSending).mockResolvedValue(0)
  vi.mocked(leaseOutboxBatch).mockResolvedValue([row])
  vi.mocked(outboxEventToContract).mockReturnValue({ eventId: row.eventId } as ReturnType<typeof outboxEventToContract>)
  vi.mocked(postUsageBatch).mockResolvedValue({
    error: 'billing ingest HTTP 503',
    ok: false,
    transient: true,
  })

  await expect(publishUsageBatch(req)).resolves.toMatchObject({ leased: 1, transient: 1 })
  expect(markOutboxRetry).toHaveBeenCalledWith(req, row, 'billing ingest HTTP 503', false)
  expect(error).toHaveBeenCalledWith({ msg: 'billing publish transient: billing ingest HTTP 503' })
})
