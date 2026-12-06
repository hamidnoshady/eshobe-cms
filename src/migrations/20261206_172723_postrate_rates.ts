import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-postgres'

export async function up({ db, payload, req }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
   CREATE TYPE "public"."enum_orders_shipping_lines_rate_source" AS ENUM('fixed', 'postrate');
  CREATE TYPE "public"."enum_store_postrate_origin_city" AS ENUM('tehran', 'isfahan', 'mashhad', 'shiraz', 'tabriz', 'karaj', 'rasht', 'ahvaz');
  CREATE TYPE "public"."enum_store_postrate_service" AS ENUM('pishtaz', 'sefareshi');
  CREATE TYPE "public"."enum_store_postrate_default_carton_size" AS ENUM('1', '2', '3', '4', '5', '6', '7', '8', '9');
  CREATE TYPE "public"."enum_shipping_methods_rate_source" AS ENUM('fixed', 'postrate');
  CREATE TYPE "public"."enum_shipping_methods_postrate_service" AS ENUM('pishtaz', 'sefareshi');
  CREATE TYPE "public"."enum_shipping_methods_postrate_carton_size" AS ENUM('1', '2', '3', '4', '5', '6', '7', '8', '9');
  ALTER TABLE "shipping_methods" ALTER COLUMN "shipping_fee" DROP NOT NULL;
  ALTER TABLE "shipping_methods" ALTER COLUMN "free_shipping_policy" DROP NOT NULL;
  ALTER TABLE "products_variations" ADD COLUMN "weight_grams" numeric;
  ALTER TABLE "products" ADD COLUMN "weight_grams" numeric;
  ALTER TABLE "_products_v_version_variations" ADD COLUMN "weight_grams" numeric;
  ALTER TABLE "_products_v" ADD COLUMN "version_weight_grams" numeric;
  ALTER TABLE "orders_items" ADD COLUMN "weight_grams" numeric;
  ALTER TABLE "orders_items" ADD COLUMN "weight_total_grams" numeric;
  ALTER TABLE "orders_shipping_lines" ADD COLUMN "rate_source" "enum_orders_shipping_lines_rate_source" DEFAULT 'fixed';
  ALTER TABLE "orders_shipping_lines" ADD COLUMN "carrier" jsonb;
  ALTER TABLE "store" ADD COLUMN "postrate_enabled" boolean DEFAULT false;
  ALTER TABLE "store" ADD COLUMN "postrate_api_key" varchar;
  ALTER TABLE "store" ADD COLUMN "postrate_origin_city" "enum_store_postrate_origin_city" DEFAULT 'tehran';
  ALTER TABLE "store" ADD COLUMN "postrate_service" "enum_store_postrate_service" DEFAULT 'pishtaz';
  ALTER TABLE "store" ADD COLUMN "postrate_default_weight_grams" numeric DEFAULT 500;
  ALTER TABLE "store" ADD COLUMN "postrate_default_carton_size" "enum_store_postrate_default_carton_size";
  ALTER TABLE "shipping_methods" ADD COLUMN "rate_source" "enum_shipping_methods_rate_source" DEFAULT 'fixed';
  ALTER TABLE "shipping_methods" ADD COLUMN "postrate_service" "enum_shipping_methods_postrate_service";
  ALTER TABLE "shipping_methods" ADD COLUMN "postrate_carton_size" "enum_shipping_methods_postrate_carton_size";`)
}

export async function down({ db, payload, req }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
   ALTER TABLE "shipping_methods" ALTER COLUMN "shipping_fee" SET NOT NULL;
  ALTER TABLE "shipping_methods" ALTER COLUMN "free_shipping_policy" SET NOT NULL;
  ALTER TABLE "products_variations" DROP COLUMN "weight_grams";
  ALTER TABLE "products" DROP COLUMN "weight_grams";
  ALTER TABLE "_products_v_version_variations" DROP COLUMN "weight_grams";
  ALTER TABLE "_products_v" DROP COLUMN "version_weight_grams";
  ALTER TABLE "orders_items" DROP COLUMN "weight_grams";
  ALTER TABLE "orders_items" DROP COLUMN "weight_total_grams";
  ALTER TABLE "orders_shipping_lines" DROP COLUMN "rate_source";
  ALTER TABLE "orders_shipping_lines" DROP COLUMN "carrier";
  ALTER TABLE "store" DROP COLUMN "postrate_enabled";
  ALTER TABLE "store" DROP COLUMN "postrate_api_key";
  ALTER TABLE "store" DROP COLUMN "postrate_origin_city";
  ALTER TABLE "store" DROP COLUMN "postrate_service";
  ALTER TABLE "store" DROP COLUMN "postrate_default_weight_grams";
  ALTER TABLE "store" DROP COLUMN "postrate_default_carton_size";
  ALTER TABLE "shipping_methods" DROP COLUMN "rate_source";
  ALTER TABLE "shipping_methods" DROP COLUMN "postrate_service";
  ALTER TABLE "shipping_methods" DROP COLUMN "postrate_carton_size";
  DROP TYPE "public"."enum_orders_shipping_lines_rate_source";
  DROP TYPE "public"."enum_store_postrate_origin_city";
  DROP TYPE "public"."enum_store_postrate_service";
  DROP TYPE "public"."enum_store_postrate_default_carton_size";
  DROP TYPE "public"."enum_shipping_methods_rate_source";
  DROP TYPE "public"."enum_shipping_methods_postrate_service";
  DROP TYPE "public"."enum_shipping_methods_postrate_carton_size";`)
}
