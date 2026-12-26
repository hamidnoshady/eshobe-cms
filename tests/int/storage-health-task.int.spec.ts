// @vitest-environment node
import type { PayloadRequest } from 'payload'
import { afterEach, expect, it, vi } from 'vitest'

import { STORAGE_HEALTH_PATCH_CONTEXT_KEY } from '@/collections/hooks/storageConnectionSecrets'
import { freshStorageClient, getActiveConnection } from '@/storage/connection'
import { runQuickStorageTest, type StorageTestResult } from '@/storage/health'
import { storageHealthCheck } from '@/storage/task'

vi.mock('@/collections/hooks/storageConnectionSecrets', () => ({
  STORAGE_HEALTH_PATCH_CONTEXT_KEY: 'bizamizStorageHealthPatch',
  STORAGE_HEALTH_WRITE_CONTEXT_KEY: 'bizamizStorageHealthWrite',
}))
vi.mock('@/storage/connection', () => ({
  clearStorageConnectionCache: vi.fn(),
  freshStorageClient: vi.fn(),
  getActiveConnection: vi.fn(),
}))
vi.mock('@/storage/health', () => ({ runQuickStorageTest: vi.fn() }))

afterEach(() => {
  vi.resetAllMocks()
})

const connection = {
  accessKeyId: 'fixture-key',
  bucket: 'fixture-bucket',
  endpoint: 'https://storage.example.test',
  forcePathStyle: true,
  id: 'connection-1',
  name: 'Test connection',
  provider: 'arvancloud',
  region: 'default',
  secretAccessKey: 'fixture-secret',
  storageMode: 'object_storage',
  fullTestPassed: true,
} as const

const setup = () => {
  const error = vi.fn()
  const update = vi.fn()
  return { error, update, req: { payload: { logger: { error }, update } } as unknown as PayloadRequest }
}

it.each([null, { ...connection, fullTestPassed: false }])(
  'skips storage with no active, fully tested connection',
  async (resolvedConnection) => {
    vi.mocked(getActiveConnection).mockResolvedValue(resolvedConnection)
    const { error, req, update } = setup()

    await expect(storageHealthCheck(req)).resolves.toEqual({ checked: false })
    expect(freshStorageClient).not.toHaveBeenCalled()
    expect(update).not.toHaveBeenCalled()
    expect(error).not.toHaveBeenCalled()
  },
)

const quickResult: StorageTestResult = {
  authenticationOk: true,
  bucketAccessible: true,
  deleteAccessOk: false,
  endpointReachable: true,
  healthStatus: 'healthy',
  latencyMs: 20,
  mode: 'quick',
  ok: true,
  readAccessOk: false,
  steps: [],
  writeAccessOk: false,
}

it.each([true, false])('records a quick check for fully tested storage (ok=%s)', async (ok) => {
  vi.mocked(getActiveConnection).mockResolvedValue(connection)
  vi.mocked(runQuickStorageTest).mockResolvedValue(ok ? quickResult : {
    ...quickResult,
    bucketAccessible: false,
    errorCategory: 'TIMEOUT',
    errorCode: 'TimeoutError',
    healthStatus: 'failed',
    ok: false,
  })
  const { error, req, update } = setup()

  await expect(storageHealthCheck(req)).resolves.toEqual({ checked: true })
  const patch = update.mock.calls[0]?.[0].context[STORAGE_HEALTH_PATCH_CONTEXT_KEY]
  expect(patch).toMatchObject({ healthStatus: ok ? 'healthy' : 'degraded' })
  expect(patch).not.toHaveProperty('writeAccessOk')
  if (ok) expect(error).not.toHaveBeenCalled()
  else expect(error).toHaveBeenCalledWith(expect.objectContaining({ errorCode: 'TimeoutError' }))
})

it('does not silently skip a failed connection lookup', async () => {
  const failure = new Error('storage lookup failed')
  vi.mocked(getActiveConnection).mockRejectedValue(failure)
  await expect(storageHealthCheck(setup().req)).rejects.toBe(failure)
})
