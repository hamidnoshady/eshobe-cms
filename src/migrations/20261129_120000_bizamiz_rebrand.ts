import { MigrateDownArgs, MigrateUpArgs, sql } from '@payloadcms/db-postgres'

/**
 * Eshobe CMS → Bizamiz CMS: the operator's own brand default.
 *
 * `platform-settings.platformName` shipped with the default `'اشوبه'`, and the
 * column carries that default too, so a fresh install and an upgraded install
 * disagree unless both are moved. The field default changes in
 * `src/globals/PlatformSettings.ts`; this migration moves what a database
 * already holds.
 *
 * Provenance: the tenant is not involved at all — `platform-settings` is a
 * Payload global with one row for the deployment, written only by a platform
 * admin. The `WHERE` matches the exact legacy string and nothing else, so a
 * name an operator typed is preserved; a value that happens to be `'اشوبه'`
 * because somebody deliberately chose it is indistinguishable from the default
 * and is migrated, which is the intended one-time behaviour. Running this
 * migration twice changes nothing on the second run.
 */
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    ALTER TABLE "platform_settings" ALTER COLUMN "platform_name" SET DEFAULT 'بیزامیز';
    UPDATE "platform_settings"
       SET "platform_name" = 'بیزامیز'
     WHERE "platform_name" = 'اشوبه';
  `)
}

/**
 * Rolling back restores the shipped default and renames rows this migration
 * branded. It cannot tell an operator who typed `'بیزامیز'` from one this
 * migration wrote; a rollback is a deliberate return to the old brand.
 */
export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
    ALTER TABLE "platform_settings" ALTER COLUMN "platform_name" SET DEFAULT 'اشوبه';
    UPDATE "platform_settings"
       SET "platform_name" = 'اشوبه'
     WHERE "platform_name" = 'بیزامیز';
  `)
}
