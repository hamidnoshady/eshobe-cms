import { MigrateDownArgs, MigrateUpArgs, sql } from '@payloadcms/db-postgres'

/**
 * Automatic theme showcases.
 *
 * Two platform-owned collections (`showcase-datasets`, `theme-showcases`) and the
 * package's read-only `showcase.dataset` projection. Nothing here touches a tenant
 * table: a showcase is not a `sites` row and must never become one.
 *
 * Written by hand rather than generated because the schema history has unrelated
 * drift; a generated migration would have carried changes outside this feature.
 * Every statement is re-runnable so a partially applied migration can be repaired.
 */
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    DO $$ BEGIN CREATE TYPE "public"."enum_showcase_datasets_site_type" AS ENUM('business', 'portfolio', 'store'); EXCEPTION WHEN duplicate_object THEN null; END $$;
    DO $$ BEGIN CREATE TYPE "public"."enum_showcase_datasets_currency" AS ENUM('IRT', 'IRR', 'USD', 'EUR'); EXCEPTION WHEN duplicate_object THEN null; END $$;
    DO $$ BEGIN CREATE TYPE "public"."enum_showcase_datasets_default_locale" AS ENUM('fa', 'en'); EXCEPTION WHEN duplicate_object THEN null; END $$;
    DO $$ BEGIN CREATE TYPE "public"."enum_showcase_datasets_status" AS ENUM('draft', 'active', 'retired'); EXCEPTION WHEN duplicate_object THEN null; END $$;
    DO $$ BEGIN CREATE TYPE "public"."enum_theme_showcases_status" AS ENUM('draft', 'queued', 'building', 'verifying', 'ready', 'failed', 'archived'); EXCEPTION WHEN duplicate_object THEN null; END $$;

    ALTER TABLE "theme_packages" ADD COLUMN IF NOT EXISTS "showcase_dataset" varchar;
    CREATE INDEX IF NOT EXISTS "theme_packages_showcase_dataset_idx" ON "theme_packages" USING btree ("showcase_dataset");

    CREATE TABLE IF NOT EXISTS "showcase_datasets" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
      "immutable_key" varchar NOT NULL,
      "key" varchar NOT NULL,
      "version" numeric NOT NULL,
      "site_type" "enum_showcase_datasets_site_type" NOT NULL,
      "locales" jsonb NOT NULL,
      "currency" "enum_showcase_datasets_currency" DEFAULT 'IRT' NOT NULL,
      "default_locale" "enum_showcase_datasets_default_locale" DEFAULT 'fa' NOT NULL,
      "status" "enum_showcase_datasets_status" DEFAULT 'draft' NOT NULL,
      "checksum" varchar,
      "data" jsonb NOT NULL,
      "media_manifest" jsonb,
      "verify_paths" jsonb,
      "activated_at" timestamp (3) with time zone,
      "notes" varchar,
      "updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
      "created_at" timestamp (3) with time zone DEFAULT now() NOT NULL
    );

    CREATE INDEX IF NOT EXISTS "showcase_datasets_immutable_key_idx" ON "showcase_datasets" USING btree ("immutable_key");
    CREATE INDEX IF NOT EXISTS "showcase_datasets_key_idx" ON "showcase_datasets" USING btree ("key");
    CREATE INDEX IF NOT EXISTS "showcase_datasets_site_type_idx" ON "showcase_datasets" USING btree ("site_type");
    CREATE INDEX IF NOT EXISTS "showcase_datasets_status_idx" ON "showcase_datasets" USING btree ("status");
    CREATE INDEX IF NOT EXISTS "showcase_datasets_checksum_idx" ON "showcase_datasets" USING btree ("checksum");
    CREATE INDEX IF NOT EXISTS "showcase_datasets_updated_at_idx" ON "showcase_datasets" USING btree ("updated_at");
    CREATE INDEX IF NOT EXISTS "showcase_datasets_created_at_idx" ON "showcase_datasets" USING btree ("created_at");

    CREATE TABLE IF NOT EXISTS "theme_showcases" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
      "theme_package_id" uuid NOT NULL,
      "theme_key" varchar NOT NULL,
      "hostname" varchar NOT NULL,
      "status" "enum_theme_showcases_status" DEFAULT 'draft' NOT NULL,
      "dataset_key" varchar NOT NULL,
      "dataset_id" uuid,
      "desired_commit" varchar,
      "desired_artifact_id" uuid,
      "desired_dataset_revision" numeric,
      "requested_at" timestamp (3) with time zone,
      "live_commit" varchar,
      "live_artifact_id" uuid,
      "live_dataset_revision" numeric,
      "last_healthy_at" timestamp (3) with time zone,
      "last_checked_at" timestamp (3) with time zone,
      "previous_commit" varchar,
      "previous_artifact_id" uuid,
      "previous_dataset_revision" numeric,
      "target_id" uuid,
      "public_app_uuid" varchar,
      "public_app_name" varchar,
      "candidate_app_uuid" varchar,
      "candidate_app_name" varchar,
      "candidate_hostname" varchar,
      "last_deployment_uuid" varchar,
      "cutover_at" timestamp (3) with time zone,
      "last_error" varchar,
      "log_tail" varchar,
      "archived_at" timestamp (3) with time zone,
      "updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
      "created_at" timestamp (3) with time zone DEFAULT now() NOT NULL
    );

    ALTER TABLE "theme_showcases" DROP CONSTRAINT IF EXISTS "theme_showcases_theme_package_id_theme_packages_id_fk";
    ALTER TABLE "theme_showcases" ADD CONSTRAINT "theme_showcases_theme_package_id_theme_packages_id_fk"
      FOREIGN KEY ("theme_package_id") REFERENCES "public"."theme_packages"("id") ON DELETE set null ON UPDATE no action;
    ALTER TABLE "theme_showcases" DROP CONSTRAINT IF EXISTS "theme_showcases_dataset_id_showcase_datasets_id_fk";
    ALTER TABLE "theme_showcases" ADD CONSTRAINT "theme_showcases_dataset_id_showcase_datasets_id_fk"
      FOREIGN KEY ("dataset_id") REFERENCES "public"."showcase_datasets"("id") ON DELETE set null ON UPDATE no action;
    ALTER TABLE "theme_showcases" DROP CONSTRAINT IF EXISTS "theme_showcases_desired_artifact_id_theme_artifacts_id_fk";
    ALTER TABLE "theme_showcases" ADD CONSTRAINT "theme_showcases_desired_artifact_id_theme_artifacts_id_fk"
      FOREIGN KEY ("desired_artifact_id") REFERENCES "public"."theme_artifacts"("id") ON DELETE set null ON UPDATE no action;
    ALTER TABLE "theme_showcases" DROP CONSTRAINT IF EXISTS "theme_showcases_live_artifact_id_theme_artifacts_id_fk";
    ALTER TABLE "theme_showcases" ADD CONSTRAINT "theme_showcases_live_artifact_id_theme_artifacts_id_fk"
      FOREIGN KEY ("live_artifact_id") REFERENCES "public"."theme_artifacts"("id") ON DELETE set null ON UPDATE no action;
    ALTER TABLE "theme_showcases" DROP CONSTRAINT IF EXISTS "theme_showcases_previous_artifact_id_theme_artifacts_id_fk";
    ALTER TABLE "theme_showcases" ADD CONSTRAINT "theme_showcases_previous_artifact_id_theme_artifacts_id_fk"
      FOREIGN KEY ("previous_artifact_id") REFERENCES "public"."theme_artifacts"("id") ON DELETE set null ON UPDATE no action;
    ALTER TABLE "theme_showcases" DROP CONSTRAINT IF EXISTS "theme_showcases_target_id_deploy_targets_id_fk";
    ALTER TABLE "theme_showcases" ADD CONSTRAINT "theme_showcases_target_id_deploy_targets_id_fk"
      FOREIGN KEY ("target_id") REFERENCES "public"."deploy_targets"("id") ON DELETE set null ON UPDATE no action;

    CREATE UNIQUE INDEX IF NOT EXISTS "theme_showcases_theme_package_idx" ON "theme_showcases" USING btree ("theme_package_id");
    CREATE INDEX IF NOT EXISTS "theme_showcases_theme_key_idx" ON "theme_showcases" USING btree ("theme_key");
    CREATE UNIQUE INDEX IF NOT EXISTS "theme_showcases_hostname_idx" ON "theme_showcases" USING btree ("hostname");
    CREATE INDEX IF NOT EXISTS "theme_showcases_status_idx" ON "theme_showcases" USING btree ("status");
    CREATE INDEX IF NOT EXISTS "theme_showcases_dataset_key_idx" ON "theme_showcases" USING btree ("dataset_key");
    CREATE INDEX IF NOT EXISTS "theme_showcases_dataset_idx" ON "theme_showcases" USING btree ("dataset_id");
    CREATE INDEX IF NOT EXISTS "theme_showcases_desired_commit_idx" ON "theme_showcases" USING btree ("desired_commit");
    CREATE INDEX IF NOT EXISTS "theme_showcases_desired_artifact_idx" ON "theme_showcases" USING btree ("desired_artifact_id");
    CREATE INDEX IF NOT EXISTS "theme_showcases_live_commit_idx" ON "theme_showcases" USING btree ("live_commit");
    CREATE INDEX IF NOT EXISTS "theme_showcases_live_artifact_idx" ON "theme_showcases" USING btree ("live_artifact_id");
    CREATE INDEX IF NOT EXISTS "theme_showcases_previous_artifact_idx" ON "theme_showcases" USING btree ("previous_artifact_id");
    CREATE INDEX IF NOT EXISTS "theme_showcases_target_idx" ON "theme_showcases" USING btree ("target_id");
    CREATE INDEX IF NOT EXISTS "theme_showcases_updated_at_idx" ON "theme_showcases" USING btree ("updated_at");
    CREATE INDEX IF NOT EXISTS "theme_showcases_created_at_idx" ON "theme_showcases" USING btree ("created_at");

    ALTER TABLE "payload_locked_documents_rels" ADD COLUMN IF NOT EXISTS "showcase_datasets_id" uuid;
    ALTER TABLE "payload_locked_documents_rels" ADD COLUMN IF NOT EXISTS "theme_showcases_id" uuid;
    CREATE INDEX IF NOT EXISTS "payload_locked_documents_rels_showcase_datasets_id_idx" ON "payload_locked_documents_rels" USING btree ("showcase_datasets_id");
    CREATE INDEX IF NOT EXISTS "payload_locked_documents_rels_theme_showcases_id_idx" ON "payload_locked_documents_rels" USING btree ("theme_showcases_id");
    ALTER TABLE "payload_locked_documents_rels" DROP CONSTRAINT IF EXISTS "payload_locked_documents_rels_showcase_datasets_fk";
    ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_showcase_datasets_fk"
      FOREIGN KEY ("showcase_datasets_id") REFERENCES "public"."showcase_datasets"("id") ON DELETE cascade ON UPDATE no action;
    ALTER TABLE "payload_locked_documents_rels" DROP CONSTRAINT IF EXISTS "payload_locked_documents_rels_theme_showcases_fk";
    ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_theme_showcases_fk"
      FOREIGN KEY ("theme_showcases_id") REFERENCES "public"."theme_showcases"("id") ON DELETE cascade ON UPDATE no action;
  `)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
    ALTER TABLE "payload_locked_documents_rels" DROP CONSTRAINT IF EXISTS "payload_locked_documents_rels_showcase_datasets_fk";
    ALTER TABLE "payload_locked_documents_rels" DROP CONSTRAINT IF EXISTS "payload_locked_documents_rels_theme_showcases_fk";
    DROP INDEX IF EXISTS "payload_locked_documents_rels_showcase_datasets_id_idx";
    DROP INDEX IF EXISTS "payload_locked_documents_rels_theme_showcases_id_idx";
    ALTER TABLE "payload_locked_documents_rels" DROP COLUMN IF EXISTS "showcase_datasets_id";
    ALTER TABLE "payload_locked_documents_rels" DROP COLUMN IF EXISTS "theme_showcases_id";

    DROP TABLE IF EXISTS "theme_showcases" CASCADE;
    DROP TABLE IF EXISTS "showcase_datasets" CASCADE;

    DROP INDEX IF EXISTS "theme_packages_showcase_dataset_idx";
    ALTER TABLE "theme_packages" DROP COLUMN IF EXISTS "showcase_dataset";

    DROP TYPE IF EXISTS "public"."enum_theme_showcases_status";
    DROP TYPE IF EXISTS "public"."enum_showcase_datasets_status";
    DROP TYPE IF EXISTS "public"."enum_showcase_datasets_default_locale";
    DROP TYPE IF EXISTS "public"."enum_showcase_datasets_currency";
    DROP TYPE IF EXISTS "public"."enum_showcase_datasets_site_type";
  `)
}
