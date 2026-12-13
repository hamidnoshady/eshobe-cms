import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-postgres'

export async function up({ db, payload, req }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
   CREATE TYPE "public"."enum_products_variations_adjustments_type" AS ENUM('manual', 'order', 'sync', 'system');
  CREATE TYPE "public"."enum_products_variations_backorders" AS ENUM('no', 'notify', 'yes');
  CREATE TYPE "public"."enum_products_variations_sync_status" AS ENUM('synced', 'pending', 'syncing', 'failed', 'conflict', 'disconnected');
  CREATE TYPE "public"."enum_products_adjustments_type" AS ENUM('manual', 'order', 'sync', 'system');
  CREATE TYPE "public"."enum_products_backorders" AS ENUM('no', 'notify', 'yes');
  CREATE TYPE "public"."enum_products_bizamiz_price_source" AS ENUM('accounting', 'growth', 'cms');
  CREATE TYPE "public"."enum_products_bizamiz_inventory_source" AS ENUM('bizamiz', 'cms');
  CREATE TYPE "public"."enum_products_bizamiz_sync_status" AS ENUM('synced', 'pending', 'syncing', 'failed', 'conflict', 'disconnected');
  CREATE TYPE "public"."enum__products_v_version_variations_adjustments_type" AS ENUM('manual', 'order', 'sync', 'system');
  CREATE TYPE "public"."enum__products_v_version_variations_backorders" AS ENUM('no', 'notify', 'yes');
  CREATE TYPE "public"."enum__products_v_version_variations_sync_status" AS ENUM('synced', 'pending', 'syncing', 'failed', 'conflict', 'disconnected');
  CREATE TYPE "public"."enum__products_v_version_adjustments_type" AS ENUM('manual', 'order', 'sync', 'system');
  CREATE TYPE "public"."enum__products_v_version_backorders" AS ENUM('no', 'notify', 'yes');
  CREATE TYPE "public"."enum__products_v_version_bizamiz_price_source" AS ENUM('accounting', 'growth', 'cms');
  CREATE TYPE "public"."enum__products_v_version_bizamiz_inventory_source" AS ENUM('bizamiz', 'cms');
  CREATE TYPE "public"."enum__products_v_version_bizamiz_sync_status" AS ENUM('synced', 'pending', 'syncing', 'failed', 'conflict', 'disconnected');
  CREATE TABLE "products_variations_adjustments" (
  	"_order" integer NOT NULL,
  	"_parent_id" varchar NOT NULL,
  	"id" varchar PRIMARY KEY NOT NULL,
  	"at" timestamp(3) with time zone,
  	"before" numeric,
  	"after" numeric,
  	"delta" numeric,
  	"reason" varchar,
  	"note" varchar,
  	"actor" varchar,
  	"type" "enum_products_variations_adjustments_type"
  );
  
  CREATE TABLE "products_adjustments" (
  	"_order" integer NOT NULL,
  	"_parent_id" uuid NOT NULL,
  	"id" varchar PRIMARY KEY NOT NULL,
  	"at" timestamp(3) with time zone,
  	"before" numeric,
  	"after" numeric,
  	"delta" numeric,
  	"reason" varchar,
  	"note" varchar,
  	"actor" varchar,
  	"type" "enum_products_adjustments_type"
  );
  
  CREATE TABLE "_products_v_version_variations_adjustments" (
  	"_order" integer NOT NULL,
  	"_parent_id" uuid NOT NULL,
  	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  	"at" timestamp(3) with time zone,
  	"before" numeric,
  	"after" numeric,
  	"delta" numeric,
  	"reason" varchar,
  	"note" varchar,
  	"actor" varchar,
  	"type" "enum__products_v_version_variations_adjustments_type",
  	"_uuid" varchar
  );
  
  CREATE TABLE "_products_v_version_adjustments" (
  	"_order" integer NOT NULL,
  	"_parent_id" uuid NOT NULL,
  	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  	"at" timestamp(3) with time zone,
  	"before" numeric,
  	"after" numeric,
  	"delta" numeric,
  	"reason" varchar,
  	"note" varchar,
  	"actor" varchar,
  	"type" "enum__products_v_version_adjustments_type",
  	"_uuid" varchar
  );
  
  ALTER TABLE "products_variations" ADD COLUMN "barcode" varchar;
  ALTER TABLE "products_variations" ADD COLUMN "sale_price" numeric;
  ALTER TABLE "products_variations" ADD COLUMN "sale_start" timestamp(3) with time zone;
  ALTER TABLE "products_variations" ADD COLUMN "sale_end" timestamp(3) with time zone;
  ALTER TABLE "products_variations" ADD COLUMN "reserved" numeric DEFAULT 0;
  ALTER TABLE "products_variations" ADD COLUMN "low_stock_threshold" numeric;
  ALTER TABLE "products_variations" ADD COLUMN "backorders" "enum_products_variations_backorders" DEFAULT 'no';
  ALTER TABLE "products_variations" ADD COLUMN "bizamiz_variation_id" varchar;
  ALTER TABLE "products_variations" ADD COLUMN "source_revision" varchar;
  ALTER TABLE "products_variations" ADD COLUMN "sync_status" "enum_products_variations_sync_status";
  ALTER TABLE "products_variations" ADD COLUMN "price_projection" jsonb;
  ALTER TABLE "products_variations" ADD COLUMN "inventory_projection" jsonb;
  ALTER TABLE "products" ADD COLUMN "barcode" varchar;
  ALTER TABLE "products" ADD COLUMN "default_variation_key" varchar;
  ALTER TABLE "products" ADD COLUMN "sale_price" numeric;
  ALTER TABLE "products" ADD COLUMN "sale_start" timestamp(3) with time zone;
  ALTER TABLE "products" ADD COLUMN "sale_end" timestamp(3) with time zone;
  ALTER TABLE "products" ADD COLUMN "reserved" numeric DEFAULT 0;
  ALTER TABLE "products" ADD COLUMN "low_stock_threshold" numeric;
  ALTER TABLE "products" ADD COLUMN "backorders" "enum_products_backorders" DEFAULT 'no';
  ALTER TABLE "products" ADD COLUMN "adjustment_reason" varchar;
  ALTER TABLE "products" ADD COLUMN "adjustment_note" varchar;
  ALTER TABLE "products" ADD COLUMN "bizamiz_connected" boolean DEFAULT false;
  ALTER TABLE "products" ADD COLUMN "bizamiz_product_id" varchar;
  ALTER TABLE "products" ADD COLUMN "bizamiz_growth_enabled" boolean DEFAULT false;
  ALTER TABLE "products" ADD COLUMN "bizamiz_inventory_enabled" boolean DEFAULT false;
  ALTER TABLE "products" ADD COLUMN "bizamiz_price_source" "enum_products_bizamiz_price_source";
  ALTER TABLE "products" ADD COLUMN "bizamiz_inventory_source" "enum_products_bizamiz_inventory_source";
  ALTER TABLE "products" ADD COLUMN "bizamiz_sync_status" "enum_products_bizamiz_sync_status";
  ALTER TABLE "products" ADD COLUMN "bizamiz_last_synced_at" timestamp(3) with time zone;
  ALTER TABLE "products" ADD COLUMN "bizamiz_sync_error" varchar;
  ALTER TABLE "products" ADD COLUMN "bizamiz_price_projection" jsonb;
  ALTER TABLE "products" ADD COLUMN "bizamiz_inventory_projection" jsonb;
  ALTER TABLE "products" ADD COLUMN "bizamiz_active_promotions" jsonb;
  ALTER TABLE "products" ADD COLUMN "bizamiz_request_sale_price" numeric;
  ALTER TABLE "products" ADD COLUMN "bizamiz_request_note" varchar;
  ALTER TABLE "products" ADD COLUMN "bizamiz_request_requested_at" timestamp(3) with time zone;
  ALTER TABLE "products" ADD COLUMN "bizamiz_request_requested_by" varchar;
  ALTER TABLE "_products_v_version_variations" ADD COLUMN "barcode" varchar;
  ALTER TABLE "_products_v_version_variations" ADD COLUMN "sale_price" numeric;
  ALTER TABLE "_products_v_version_variations" ADD COLUMN "sale_start" timestamp(3) with time zone;
  ALTER TABLE "_products_v_version_variations" ADD COLUMN "sale_end" timestamp(3) with time zone;
  ALTER TABLE "_products_v_version_variations" ADD COLUMN "reserved" numeric DEFAULT 0;
  ALTER TABLE "_products_v_version_variations" ADD COLUMN "low_stock_threshold" numeric;
  ALTER TABLE "_products_v_version_variations" ADD COLUMN "backorders" "enum__products_v_version_variations_backorders" DEFAULT 'no';
  ALTER TABLE "_products_v_version_variations" ADD COLUMN "bizamiz_variation_id" varchar;
  ALTER TABLE "_products_v_version_variations" ADD COLUMN "source_revision" varchar;
  ALTER TABLE "_products_v_version_variations" ADD COLUMN "sync_status" "enum__products_v_version_variations_sync_status";
  ALTER TABLE "_products_v_version_variations" ADD COLUMN "price_projection" jsonb;
  ALTER TABLE "_products_v_version_variations" ADD COLUMN "inventory_projection" jsonb;
  ALTER TABLE "_products_v" ADD COLUMN "version_barcode" varchar;
  ALTER TABLE "_products_v" ADD COLUMN "version_default_variation_key" varchar;
  ALTER TABLE "_products_v" ADD COLUMN "version_sale_price" numeric;
  ALTER TABLE "_products_v" ADD COLUMN "version_sale_start" timestamp(3) with time zone;
  ALTER TABLE "_products_v" ADD COLUMN "version_sale_end" timestamp(3) with time zone;
  ALTER TABLE "_products_v" ADD COLUMN "version_reserved" numeric DEFAULT 0;
  ALTER TABLE "_products_v" ADD COLUMN "version_low_stock_threshold" numeric;
  ALTER TABLE "_products_v" ADD COLUMN "version_backorders" "enum__products_v_version_backorders" DEFAULT 'no';
  ALTER TABLE "_products_v" ADD COLUMN "version_adjustment_reason" varchar;
  ALTER TABLE "_products_v" ADD COLUMN "version_adjustment_note" varchar;
  ALTER TABLE "_products_v" ADD COLUMN "version_bizamiz_connected" boolean DEFAULT false;
  ALTER TABLE "_products_v" ADD COLUMN "version_bizamiz_product_id" varchar;
  ALTER TABLE "_products_v" ADD COLUMN "version_bizamiz_growth_enabled" boolean DEFAULT false;
  ALTER TABLE "_products_v" ADD COLUMN "version_bizamiz_inventory_enabled" boolean DEFAULT false;
  ALTER TABLE "_products_v" ADD COLUMN "version_bizamiz_price_source" "enum__products_v_version_bizamiz_price_source";
  ALTER TABLE "_products_v" ADD COLUMN "version_bizamiz_inventory_source" "enum__products_v_version_bizamiz_inventory_source";
  ALTER TABLE "_products_v" ADD COLUMN "version_bizamiz_sync_status" "enum__products_v_version_bizamiz_sync_status";
  ALTER TABLE "_products_v" ADD COLUMN "version_bizamiz_last_synced_at" timestamp(3) with time zone;
  ALTER TABLE "_products_v" ADD COLUMN "version_bizamiz_sync_error" varchar;
  ALTER TABLE "_products_v" ADD COLUMN "version_bizamiz_price_projection" jsonb;
  ALTER TABLE "_products_v" ADD COLUMN "version_bizamiz_inventory_projection" jsonb;
  ALTER TABLE "_products_v" ADD COLUMN "version_bizamiz_active_promotions" jsonb;
  ALTER TABLE "_products_v" ADD COLUMN "version_bizamiz_request_sale_price" numeric;
  ALTER TABLE "_products_v" ADD COLUMN "version_bizamiz_request_note" varchar;
  ALTER TABLE "_products_v" ADD COLUMN "version_bizamiz_request_requested_at" timestamp(3) with time zone;
  ALTER TABLE "_products_v" ADD COLUMN "version_bizamiz_request_requested_by" varchar;
  ALTER TABLE "products_variations_adjustments" ADD CONSTRAINT "products_variations_adjustments_parent_id_fk" FOREIGN KEY ("_parent_id") REFERENCES "public"."products_variations"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "products_adjustments" ADD CONSTRAINT "products_adjustments_parent_id_fk" FOREIGN KEY ("_parent_id") REFERENCES "public"."products"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "_products_v_version_variations_adjustments" ADD CONSTRAINT "_products_v_version_variations_adjustments_parent_id_fk" FOREIGN KEY ("_parent_id") REFERENCES "public"."_products_v_version_variations"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "_products_v_version_adjustments" ADD CONSTRAINT "_products_v_version_adjustments_parent_id_fk" FOREIGN KEY ("_parent_id") REFERENCES "public"."_products_v"("id") ON DELETE cascade ON UPDATE no action;
  CREATE INDEX "products_variations_adjustments_order_idx" ON "products_variations_adjustments" USING btree ("_order");
  CREATE INDEX "products_variations_adjustments_parent_id_idx" ON "products_variations_adjustments" USING btree ("_parent_id");
  CREATE INDEX "products_adjustments_order_idx" ON "products_adjustments" USING btree ("_order");
  CREATE INDEX "products_adjustments_parent_id_idx" ON "products_adjustments" USING btree ("_parent_id");
  CREATE INDEX "_products_v_version_variations_adjustments_order_idx" ON "_products_v_version_variations_adjustments" USING btree ("_order");
  CREATE INDEX "_products_v_version_variations_adjustments_parent_id_idx" ON "_products_v_version_variations_adjustments" USING btree ("_parent_id");
  CREATE INDEX "_products_v_version_adjustments_order_idx" ON "_products_v_version_adjustments" USING btree ("_order");
  CREATE INDEX "_products_v_version_adjustments_parent_id_idx" ON "_products_v_version_adjustments" USING btree ("_parent_id");
  CREATE INDEX "products_variations_barcode_idx" ON "products_variations" USING btree ("barcode");
  CREATE INDEX "products_variations_bizamiz_variation_id_idx" ON "products_variations" USING btree ("bizamiz_variation_id");
  CREATE INDEX "products_barcode_idx" ON "products" USING btree ("barcode");
  CREATE INDEX "products_bizamiz_bizamiz_product_id_idx" ON "products" USING btree ("bizamiz_product_id");
  CREATE INDEX "_products_v_version_variations_barcode_idx" ON "_products_v_version_variations" USING btree ("barcode");
  CREATE INDEX "_products_v_version_variations_bizamiz_variation_id_idx" ON "_products_v_version_variations" USING btree ("bizamiz_variation_id");
  CREATE INDEX "_products_v_version_version_barcode_idx" ON "_products_v" USING btree ("version_barcode");
  CREATE INDEX "_products_v_version_bizamiz_version_bizamiz_product_id_idx" ON "_products_v" USING btree ("version_bizamiz_product_id");`)
}

export async function down({ db, payload, req }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
   ALTER TABLE "products_variations_adjustments" DISABLE ROW LEVEL SECURITY;
  ALTER TABLE "products_adjustments" DISABLE ROW LEVEL SECURITY;
  ALTER TABLE "_products_v_version_variations_adjustments" DISABLE ROW LEVEL SECURITY;
  ALTER TABLE "_products_v_version_adjustments" DISABLE ROW LEVEL SECURITY;
  DROP TABLE "products_variations_adjustments" CASCADE;
  DROP TABLE "products_adjustments" CASCADE;
  DROP TABLE "_products_v_version_variations_adjustments" CASCADE;
  DROP TABLE "_products_v_version_adjustments" CASCADE;
  DROP INDEX "products_variations_barcode_idx";
  DROP INDEX "products_variations_bizamiz_variation_id_idx";
  DROP INDEX "products_barcode_idx";
  DROP INDEX "products_bizamiz_bizamiz_product_id_idx";
  DROP INDEX "_products_v_version_variations_barcode_idx";
  DROP INDEX "_products_v_version_variations_bizamiz_variation_id_idx";
  DROP INDEX "_products_v_version_version_barcode_idx";
  DROP INDEX "_products_v_version_bizamiz_version_bizamiz_product_id_idx";
  ALTER TABLE "products_variations" DROP COLUMN "barcode";
  ALTER TABLE "products_variations" DROP COLUMN "sale_price";
  ALTER TABLE "products_variations" DROP COLUMN "sale_start";
  ALTER TABLE "products_variations" DROP COLUMN "sale_end";
  ALTER TABLE "products_variations" DROP COLUMN "reserved";
  ALTER TABLE "products_variations" DROP COLUMN "low_stock_threshold";
  ALTER TABLE "products_variations" DROP COLUMN "backorders";
  ALTER TABLE "products_variations" DROP COLUMN "bizamiz_variation_id";
  ALTER TABLE "products_variations" DROP COLUMN "source_revision";
  ALTER TABLE "products_variations" DROP COLUMN "sync_status";
  ALTER TABLE "products_variations" DROP COLUMN "price_projection";
  ALTER TABLE "products_variations" DROP COLUMN "inventory_projection";
  ALTER TABLE "products" DROP COLUMN "barcode";
  ALTER TABLE "products" DROP COLUMN "default_variation_key";
  ALTER TABLE "products" DROP COLUMN "sale_price";
  ALTER TABLE "products" DROP COLUMN "sale_start";
  ALTER TABLE "products" DROP COLUMN "sale_end";
  ALTER TABLE "products" DROP COLUMN "reserved";
  ALTER TABLE "products" DROP COLUMN "low_stock_threshold";
  ALTER TABLE "products" DROP COLUMN "backorders";
  ALTER TABLE "products" DROP COLUMN "adjustment_reason";
  ALTER TABLE "products" DROP COLUMN "adjustment_note";
  ALTER TABLE "products" DROP COLUMN "bizamiz_connected";
  ALTER TABLE "products" DROP COLUMN "bizamiz_product_id";
  ALTER TABLE "products" DROP COLUMN "bizamiz_growth_enabled";
  ALTER TABLE "products" DROP COLUMN "bizamiz_inventory_enabled";
  ALTER TABLE "products" DROP COLUMN "bizamiz_price_source";
  ALTER TABLE "products" DROP COLUMN "bizamiz_inventory_source";
  ALTER TABLE "products" DROP COLUMN "bizamiz_sync_status";
  ALTER TABLE "products" DROP COLUMN "bizamiz_last_synced_at";
  ALTER TABLE "products" DROP COLUMN "bizamiz_sync_error";
  ALTER TABLE "products" DROP COLUMN "bizamiz_price_projection";
  ALTER TABLE "products" DROP COLUMN "bizamiz_inventory_projection";
  ALTER TABLE "products" DROP COLUMN "bizamiz_active_promotions";
  ALTER TABLE "products" DROP COLUMN "bizamiz_request_sale_price";
  ALTER TABLE "products" DROP COLUMN "bizamiz_request_note";
  ALTER TABLE "products" DROP COLUMN "bizamiz_request_requested_at";
  ALTER TABLE "products" DROP COLUMN "bizamiz_request_requested_by";
  ALTER TABLE "_products_v_version_variations" DROP COLUMN "barcode";
  ALTER TABLE "_products_v_version_variations" DROP COLUMN "sale_price";
  ALTER TABLE "_products_v_version_variations" DROP COLUMN "sale_start";
  ALTER TABLE "_products_v_version_variations" DROP COLUMN "sale_end";
  ALTER TABLE "_products_v_version_variations" DROP COLUMN "reserved";
  ALTER TABLE "_products_v_version_variations" DROP COLUMN "low_stock_threshold";
  ALTER TABLE "_products_v_version_variations" DROP COLUMN "backorders";
  ALTER TABLE "_products_v_version_variations" DROP COLUMN "bizamiz_variation_id";
  ALTER TABLE "_products_v_version_variations" DROP COLUMN "source_revision";
  ALTER TABLE "_products_v_version_variations" DROP COLUMN "sync_status";
  ALTER TABLE "_products_v_version_variations" DROP COLUMN "price_projection";
  ALTER TABLE "_products_v_version_variations" DROP COLUMN "inventory_projection";
  ALTER TABLE "_products_v" DROP COLUMN "version_barcode";
  ALTER TABLE "_products_v" DROP COLUMN "version_default_variation_key";
  ALTER TABLE "_products_v" DROP COLUMN "version_sale_price";
  ALTER TABLE "_products_v" DROP COLUMN "version_sale_start";
  ALTER TABLE "_products_v" DROP COLUMN "version_sale_end";
  ALTER TABLE "_products_v" DROP COLUMN "version_reserved";
  ALTER TABLE "_products_v" DROP COLUMN "version_low_stock_threshold";
  ALTER TABLE "_products_v" DROP COLUMN "version_backorders";
  ALTER TABLE "_products_v" DROP COLUMN "version_adjustment_reason";
  ALTER TABLE "_products_v" DROP COLUMN "version_adjustment_note";
  ALTER TABLE "_products_v" DROP COLUMN "version_bizamiz_connected";
  ALTER TABLE "_products_v" DROP COLUMN "version_bizamiz_product_id";
  ALTER TABLE "_products_v" DROP COLUMN "version_bizamiz_growth_enabled";
  ALTER TABLE "_products_v" DROP COLUMN "version_bizamiz_inventory_enabled";
  ALTER TABLE "_products_v" DROP COLUMN "version_bizamiz_price_source";
  ALTER TABLE "_products_v" DROP COLUMN "version_bizamiz_inventory_source";
  ALTER TABLE "_products_v" DROP COLUMN "version_bizamiz_sync_status";
  ALTER TABLE "_products_v" DROP COLUMN "version_bizamiz_last_synced_at";
  ALTER TABLE "_products_v" DROP COLUMN "version_bizamiz_sync_error";
  ALTER TABLE "_products_v" DROP COLUMN "version_bizamiz_price_projection";
  ALTER TABLE "_products_v" DROP COLUMN "version_bizamiz_inventory_projection";
  ALTER TABLE "_products_v" DROP COLUMN "version_bizamiz_active_promotions";
  ALTER TABLE "_products_v" DROP COLUMN "version_bizamiz_request_sale_price";
  ALTER TABLE "_products_v" DROP COLUMN "version_bizamiz_request_note";
  ALTER TABLE "_products_v" DROP COLUMN "version_bizamiz_request_requested_at";
  ALTER TABLE "_products_v" DROP COLUMN "version_bizamiz_request_requested_by";
  DROP TYPE "public"."enum_products_variations_adjustments_type";
  DROP TYPE "public"."enum_products_variations_backorders";
  DROP TYPE "public"."enum_products_variations_sync_status";
  DROP TYPE "public"."enum_products_adjustments_type";
  DROP TYPE "public"."enum_products_backorders";
  DROP TYPE "public"."enum_products_bizamiz_price_source";
  DROP TYPE "public"."enum_products_bizamiz_inventory_source";
  DROP TYPE "public"."enum_products_bizamiz_sync_status";
  DROP TYPE "public"."enum__products_v_version_variations_adjustments_type";
  DROP TYPE "public"."enum__products_v_version_variations_backorders";
  DROP TYPE "public"."enum__products_v_version_variations_sync_status";
  DROP TYPE "public"."enum__products_v_version_adjustments_type";
  DROP TYPE "public"."enum__products_v_version_backorders";
  DROP TYPE "public"."enum__products_v_version_bizamiz_price_source";
  DROP TYPE "public"."enum__products_v_version_bizamiz_inventory_source";
  DROP TYPE "public"."enum__products_v_version_bizamiz_sync_status";`)
}
