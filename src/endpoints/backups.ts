import { randomUUID } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { Endpoint, PayloadRequest } from 'payload'

import { isPlatformAdmin } from '@/access/platformAdmin'

const BACKUP_ROOT = process.env.BACKUP_ROOT ?? '/app/backups'
const DUMP_ID = /^db-[0-9A-Za-zT-]+$/

const json = (body: unknown, status = 200): Response =>
  Response.json(body, { headers: { 'cache-control': 'no-store' }, status })

const bodyOf = async (req: PayloadRequest): Promise<Record<string, unknown>> => {
  try {
    const body = await req.json?.()
    return body && typeof body === 'object' ? (body as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

/**
 * Queue a host backup request. The web container cannot see the Docker socket and
 * must not try to; the host timer owns `pg_dump` and the isolated restore drill.
 * This endpoint only writes a request file into the mounted queue, so a compromised
 * web process can ask for a backup but cannot execute shell commands.
 */
export const requestBackup: Endpoint = {
  path: '/backups/request',
  method: 'post',
  handler: async (req) => {
    if (!isPlatformAdmin(req.user)) {
      return json(
        { message: 'فقط کارکنان سکو می‌توانند پشتیبان‌گیری را درخواست کنند.', ok: false },
        403,
      )
    }

    const body = await bodyOf(req)
    const kind = body.kind === 'drill' ? 'drill' : 'backup'
    const requestedBy = String((req.user as { email?: unknown }).email ?? 'platform-admin')
    const id = randomUUID()

    let dumpId: string | undefined
    if (kind === 'drill') {
      const candidate = typeof body.dumpId === 'string' ? body.dumpId : ''
      if (!DUMP_ID.test(candidate)) {
        return json({ message: 'شناسهٔ نسخهٔ پشتیبان معتبر نیست.', ok: false }, 400)
      }
      dumpId = candidate
    }

    try {
      const requests = path.join(BACKUP_ROOT, 'requests')
      await mkdir(requests, { recursive: true })
      await writeFile(
        path.join(requests, `${id}.json`),
        JSON.stringify(
          {
            dumpId,
            id,
            kind,
            requestedAt: new Date().toISOString(),
            requestedBy,
          },
          null,
          2,
        ),
        { encoding: 'utf8', mode: 0o640 },
      )
    } catch (error) {
      req.payload.logger.error({ err: error as Error, msg: 'backup request write failed' })
      return json(
        {
          message: 'نوشتن درخواست پشتیبان‌گیری ممکن نشد؛ مسیر پشتیبان روی سرور را بررسی کنید.',
          ok: false,
        },
        503,
      )
    }

    return json({
      message:
        kind === 'drill'
          ? 'درخواست آزمون بازیابی ثبت شد؛ نتیجه در همین صفحه به‌روز می‌شود.'
          : 'درخواست پشتیبان‌گیری ثبت شد؛ نتیجه در همین صفحه به‌روز می‌شود.',
      ok: true,
      requestId: id,
    })
  },
}

export const backupEndpoints: Endpoint[] = [requestBackup]
