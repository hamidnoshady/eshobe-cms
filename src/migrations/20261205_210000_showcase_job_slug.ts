import { MigrateDownArgs, MigrateUpArgs, sql } from '@payloadcms/db-postgres'

/**
 * `advanceShowcases` is a new scheduled task, so both Payload job enums need the
 * value before the scheduler can create a tick or write its log row. Postgres has no
 * `DROP VALUE`, so down is intentionally a no-op; an unused enum value is harmless.
 */
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    ALTER TYPE "enum_payload_jobs_task_slug" ADD VALUE IF NOT EXISTS 'advanceShowcases';
    ALTER TYPE "enum_payload_jobs_log_task_slug" ADD VALUE IF NOT EXISTS 'advanceShowcases';
  `)
}

export async function down(_args: MigrateDownArgs): Promise<void> {
  // Enum values cannot be removed safely in Postgres.
}
