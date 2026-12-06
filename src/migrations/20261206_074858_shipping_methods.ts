import { MigrateDownArgs, MigrateUpArgs, sql } from '@payloadcms/db-postgres'

/**
 * Retail shipping methods.
 *
 * Additive by design: new tables for the owner's methods and their destinations, new
 * nullable/zero-default columns on orders for the delivery snapshot and the retail
 * retry key, and one boolean on `store`. Existing orders, café orders and the
 * WooCommerce-imported history keep every column they had and every total they carry.
 *
 * The last two statements are the concurrency guard, not decoration. Two staff members
 * deactivating the last two active methods at the same moment both see "the other one
 * is still active" from application code; the trigger locks the site's `store` row, so
 * the second transaction sees the first one's committed result and refuses. The same
 * lock is why enabling shipping and deactivating the last method cannot cross.
 */
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    CREATE TYPE "public"."enum_orders_shipping_lines_free_shipping_policy" AS ENUM('fixed', 'always', 'threshold');
    CREATE TYPE "public"."enum_orders_fees_fee_type" AS ENUM('packaging', 'other');
    CREATE TYPE "public"."enum_shipping_methods_availability_mode" AS ENUM('all', 'selected');
    CREATE TYPE "public"."enum_shipping_methods_free_shipping_policy" AS ENUM('fixed', 'always', 'threshold');
    CREATE TYPE "public"."enum_shipping_methods_currency" AS ENUM('EUR', 'IRR', 'IRT', 'USD');
  `)

  const provinceIds = [
    'aw', 'ae', 'is', 'al', 'te', 'kv', 'kz', 'fa', 'mn', 'za', 'ar', 'il', 'bu', 'cm', 'ks',
    'kj', 'sm', 'sb', 'qz', 'qm', 'kd', 'ke', 'bk', 'kb', 'go', 'gi', 'lo', 'mk', 'hg', 'hd',
    'ya',
  ]

  const cityIds = [
    'aw-1', 'aw-2', 'aw-3', 'aw-4', 'aw-5', 'aw-6', 'aw-7', 'aw-8', 'aw-9', 'aw-10', 'aw-11',
    'aw-12', 'aw-13', 'aw-14', 'aw-15', 'aw-16', 'aw-17', 'aw-18', 'aw-19', 'aw-20', 'aw-21',
    'aw-22', 'aw-23', 'aw-24', 'aw-25', 'aw-26', 'aw-27', 'aw-28', 'aw-29', 'aw-30', 'aw-31',
    'aw-32', 'aw-33', 'aw-34', 'aw-35', 'aw-36', 'aw-37', 'aw-38', 'aw-39', 'aw-40', 'aw-41',
    'aw-42', 'aw-43', 'aw-44', 'aw-45', 'aw-46', 'aw-47', 'aw-48', 'aw-49', 'aw-50', 'ae-1',
    'ae-2', 'ae-3', 'ae-4', 'ae-5', 'ae-6', 'ae-7', 'ae-8', 'ae-9', 'ae-10', 'ae-11', 'ae-12',
    'ae-13', 'ae-14', 'ae-15', 'ae-16', 'ae-17', 'ae-18', 'ae-19', 'ae-20', 'ae-21', 'ae-22',
    'ae-23', 'ae-24', 'ae-25', 'ae-26', 'ae-27', 'ae-28', 'ae-29', 'ae-30', 'ae-31', 'ae-32',
    'ae-33', 'ae-34', 'ae-35', 'ae-36', 'ae-37', 'ae-38', 'ae-39', 'ae-40', 'ae-41', 'ae-42',
    'ae-43', 'ae-44', 'ae-45', 'ae-46', 'ae-47', 'ae-48', 'ae-49', 'ae-50', 'ae-51', 'ae-52',
    'ae-53', 'ae-54', 'ae-55', 'ae-56', 'ae-57', 'ae-58', 'ae-59', 'ae-60', 'ae-61', 'ae-62',
    'ae-63', 'ae-64', 'ae-65', 'ae-66', 'ae-67', 'ae-68', 'ae-69', 'ae-70', 'ae-71', 'is-1',
    'is-2', 'is-3', 'is-4', 'is-5', 'is-6', 'is-7', 'is-8', 'is-9', 'is-10', 'is-11', 'is-12',
    'is-13', 'is-14', 'is-15', 'is-16', 'is-17', 'is-18', 'is-19', 'is-20', 'is-21', 'is-22',
    'is-23', 'is-24', 'is-25', 'is-26', 'is-27', 'is-28', 'is-29', 'is-30', 'is-31', 'is-32',
    'is-33', 'is-34', 'is-35', 'is-36', 'is-37', 'is-38', 'is-39', 'is-40', 'is-41', 'is-42',
    'is-43', 'is-44', 'is-45', 'is-46', 'is-47', 'is-48', 'is-49', 'is-50', 'is-51', 'is-52',
    'is-53', 'is-54', 'is-55', 'is-56', 'is-57', 'is-58', 'is-59', 'is-60', 'is-61', 'is-62',
    'is-63', 'is-64', 'is-65', 'is-66', 'is-67', 'is-68', 'is-69', 'is-70', 'is-71', 'is-72',
    'is-73', 'is-74', 'is-75', 'is-76', 'is-77', 'is-78', 'is-79', 'is-80', 'is-81', 'is-82',
    'is-83', 'is-84', 'is-85', 'is-86', 'is-87', 'is-88', 'is-89', 'is-90', 'is-91', 'is-92',
    'is-93', 'is-94', 'is-95', 'is-96', 'is-97', 'is-98', 'is-99', 'is-100', 'is-101', 'is-102',
    'is-103', 'is-104', 'is-105', 'is-106', 'is-107', 'is-108', 'is-109', 'is-110', 'is-111',
    'is-112', 'is-113', 'is-114', 'al-1', 'al-2', 'al-3', 'al-4', 'al-5', 'al-6', 'al-7',
    'al-8', 'al-9', 'al-10', 'al-11', 'al-12', 'al-13', 'al-14', 'al-15', 'al-16', 'al-17',
    'al-18', 'al-19', 'te-1', 'te-2', 'te-3', 'te-4', 'te-5', 'te-6', 'te-7', 'te-8', 'te-9',
    'te-10', 'te-11', 'te-12', 'te-13', 'te-14', 'te-15', 'te-16', 'te-17', 'te-18', 'te-19',
    'te-20', 'te-21', 'te-22', 'te-23', 'te-24', 'te-25', 'te-26', 'te-27', 'te-28', 'te-29',
    'te-30', 'te-31', 'te-32', 'te-33', 'te-34', 'te-35', 'te-36', 'te-37', 'te-38', 'te-39',
    'te-40', 'te-41', 'te-42', 'te-43', 'te-44', 'te-45', 'te-46', 'te-47', 'te-48', 'te-49',
    'te-50', 'kv-1', 'kv-2', 'kv-3', 'kv-4', 'kv-5', 'kv-6', 'kv-7', 'kv-8', 'kv-9', 'kv-10',
    'kv-11', 'kv-12', 'kv-13', 'kv-14', 'kv-15', 'kv-16', 'kv-17', 'kv-18', 'kv-19', 'kv-20',
    'kv-21', 'kv-22', 'kv-23', 'kv-24', 'kv-25', 'kv-26', 'kv-27', 'kv-28', 'kv-29', 'kv-30',
    'kv-31', 'kv-32', 'kv-33', 'kv-34', 'kv-35', 'kv-36', 'kv-37', 'kv-38', 'kv-39', 'kv-40',
    'kv-41', 'kv-42', 'kv-43', 'kv-44', 'kv-45', 'kv-46', 'kv-47', 'kv-48', 'kv-49', 'kv-50',
    'kv-51', 'kv-52', 'kv-53', 'kv-54', 'kv-55', 'kv-56', 'kv-57', 'kv-58', 'kv-59', 'kv-60',
    'kv-61', 'kv-62', 'kv-63', 'kv-64', 'kv-65', 'kv-66', 'kv-67', 'kv-68', 'kv-69', 'kv-70',
    'kv-71', 'kv-72', 'kv-73', 'kv-74', 'kv-75', 'kv-76', 'kv-77', 'kz-1', 'kz-2', 'kz-3',
    'kz-4', 'kz-5', 'kz-6', 'kz-7', 'kz-8', 'kz-9', 'kz-10', 'kz-11', 'kz-12', 'kz-13', 'kz-14',
    'kz-15', 'kz-16', 'kz-17', 'kz-18', 'kz-19', 'kz-20', 'kz-21', 'kz-22', 'kz-23', 'kz-24',
    'kz-25', 'kz-26', 'kz-27', 'kz-28', 'kz-29', 'kz-30', 'kz-31', 'kz-32', 'kz-33', 'kz-34',
    'kz-35', 'kz-36', 'kz-37', 'kz-38', 'kz-39', 'kz-40', 'kz-41', 'kz-42', 'kz-43', 'kz-44',
    'kz-45', 'kz-46', 'kz-47', 'kz-48', 'kz-49', 'kz-50', 'kz-51', 'kz-52', 'kz-53', 'kz-54',
    'kz-55', 'kz-56', 'kz-57', 'kz-58', 'kz-59', 'kz-60', 'kz-61', 'kz-62', 'kz-63', 'kz-64',
    'kz-65', 'kz-66', 'kz-67', 'kz-68', 'kz-69', 'kz-70', 'kz-71', 'kz-72', 'kz-73', 'kz-74',
    'kz-75', 'kz-76', 'kz-77', 'kz-78', 'kz-79', 'kz-80', 'kz-81', 'kz-82', 'kz-83', 'kz-84',
    'kz-85', 'kz-86', 'kz-87', 'fa-1', 'fa-2', 'fa-3', 'fa-4', 'fa-5', 'fa-6', 'fa-7', 'fa-8',
    'fa-9', 'fa-10', 'fa-11', 'fa-12', 'fa-13', 'fa-14', 'fa-15', 'fa-16', 'fa-17', 'fa-18',
    'fa-19', 'fa-20', 'fa-21', 'fa-22', 'fa-23', 'fa-24', 'fa-25', 'fa-26', 'fa-27', 'fa-28',
    'fa-29', 'fa-30', 'fa-31', 'fa-32', 'fa-33', 'fa-34', 'fa-35', 'fa-36', 'fa-37', 'fa-38',
    'fa-39', 'fa-40', 'fa-41', 'fa-42', 'fa-43', 'fa-44', 'fa-45', 'fa-46', 'fa-47', 'fa-48',
    'fa-49', 'fa-50', 'fa-51', 'fa-52', 'fa-53', 'fa-54', 'fa-55', 'fa-56', 'fa-57', 'fa-58',
    'fa-59', 'fa-60', 'fa-61', 'fa-62', 'fa-63', 'fa-64', 'fa-65', 'fa-66', 'fa-67', 'fa-68',
    'fa-69', 'fa-70', 'fa-71', 'fa-72', 'fa-73', 'fa-74', 'fa-75', 'fa-76', 'fa-77', 'fa-78',
    'fa-79', 'fa-80', 'fa-81', 'fa-82', 'fa-83', 'fa-84', 'fa-85', 'fa-86', 'fa-87', 'fa-88',
    'fa-89', 'fa-90', 'fa-91', 'fa-92', 'fa-93', 'fa-94', 'fa-95', 'fa-96', 'fa-97', 'fa-98',
    'fa-99', 'fa-100', 'fa-101', 'fa-102', 'fa-103', 'fa-104', 'fa-105', 'fa-106', 'fa-107',
    'fa-108', 'fa-109', 'fa-110', 'fa-111', 'fa-112', 'fa-113', 'fa-114', 'fa-115', 'fa-116',
    'mn-1', 'mn-2', 'mn-3', 'mn-4', 'mn-5', 'mn-6', 'mn-7', 'mn-8', 'mn-9', 'mn-10', 'mn-11',
    'mn-12', 'mn-13', 'mn-14', 'mn-15', 'mn-16', 'mn-17', 'mn-18', 'mn-19', 'mn-20', 'mn-21',
    'mn-22', 'mn-23', 'mn-24', 'mn-25', 'mn-26', 'mn-27', 'mn-28', 'mn-29', 'mn-30', 'mn-31',
    'mn-32', 'mn-33', 'mn-34', 'mn-35', 'mn-36', 'mn-37', 'mn-38', 'mn-39', 'mn-40', 'mn-41',
    'mn-42', 'mn-43', 'mn-44', 'mn-45', 'mn-46', 'mn-47', 'mn-48', 'mn-49', 'mn-50', 'mn-51',
    'mn-52', 'mn-53', 'mn-54', 'mn-55', 'mn-56', 'mn-57', 'mn-58', 'mn-59', 'mn-60', 'mn-61',
    'mn-62', 'mn-63', 'za-1', 'za-2', 'za-3', 'za-4', 'za-5', 'za-6', 'za-7', 'za-8', 'za-9',
    'za-10', 'za-11', 'za-12', 'za-13', 'za-14', 'za-15', 'za-16', 'za-17', 'za-18', 'za-19',
    'za-20', 'za-21', 'ar-1', 'ar-2', 'ar-3', 'ar-4', 'ar-5', 'ar-6', 'ar-7', 'ar-8', 'ar-9',
    'ar-10', 'ar-11', 'ar-12', 'ar-13', 'ar-14', 'ar-15', 'ar-16', 'ar-17', 'ar-18', 'ar-19',
    'ar-20', 'ar-21', 'ar-22', 'ar-23', 'ar-24', 'ar-25', 'ar-26', 'ar-27', 'ar-28', 'ar-29',
    'ar-30', 'ar-31', 'ar-32', 'ar-33', 'ar-34', 'il-1', 'il-2', 'il-3', 'il-4', 'il-5', 'il-6',
    'il-7', 'il-8', 'il-9', 'il-10', 'il-11', 'il-12', 'il-13', 'il-14', 'il-15', 'il-16',
    'il-17', 'il-18', 'il-19', 'il-20', 'il-21', 'il-22', 'il-23', 'il-24', 'il-25', 'il-26',
    'il-27', 'bu-1', 'bu-2', 'bu-3', 'bu-4', 'bu-5', 'bu-6', 'bu-7', 'bu-8', 'bu-9', 'bu-10',
    'bu-11', 'bu-12', 'bu-13', 'bu-14', 'bu-15', 'bu-16', 'bu-17', 'bu-18', 'bu-19', 'bu-20',
    'bu-21', 'bu-22', 'bu-23', 'bu-24', 'bu-25', 'bu-26', 'bu-27', 'bu-28', 'bu-29', 'bu-30',
    'bu-31', 'bu-32', 'bu-33', 'bu-34', 'bu-35', 'bu-36', 'bu-37', 'bu-38', 'bu-39', 'cm-1',
    'cm-2', 'cm-3', 'cm-4', 'cm-5', 'cm-6', 'cm-7', 'cm-8', 'cm-9', 'cm-10', 'cm-11', 'cm-12',
    'cm-13', 'cm-14', 'cm-15', 'cm-16', 'cm-17', 'cm-18', 'cm-19', 'cm-20', 'cm-21', 'cm-22',
    'cm-23', 'cm-24', 'cm-25', 'cm-26', 'cm-27', 'cm-28', 'cm-29', 'cm-30', 'cm-31', 'cm-32',
    'cm-33', 'cm-34', 'cm-35', 'cm-36', 'cm-37', 'cm-38', 'cm-39', 'cm-40', 'cm-41', 'cm-42',
    'cm-43', 'ks-1', 'ks-2', 'ks-3', 'ks-4', 'ks-5', 'ks-6', 'ks-7', 'ks-8', 'ks-9', 'ks-10',
    'ks-11', 'ks-12', 'ks-13', 'ks-14', 'ks-15', 'ks-16', 'ks-17', 'ks-18', 'ks-19', 'ks-20',
    'ks-21', 'ks-22', 'ks-23', 'ks-24', 'kj-1', 'kj-2', 'kj-3', 'kj-4', 'kj-5', 'kj-6', 'kj-7',
    'kj-8', 'kj-9', 'kj-10', 'kj-11', 'kj-12', 'kj-13', 'kj-14', 'kj-15', 'kj-16', 'kj-17',
    'kj-18', 'kj-19', 'kj-20', 'kj-21', 'kj-22', 'kj-23', 'kj-24', 'kj-25', 'kj-26', 'kj-27',
    'kj-28', 'kj-29', 'kj-30', 'kj-31', 'sm-1', 'sm-2', 'sm-3', 'sm-4', 'sm-5', 'sm-6', 'sm-7',
    'sm-8', 'sm-9', 'sm-10', 'sm-11', 'sm-12', 'sm-13', 'sm-14', 'sm-15', 'sm-16', 'sm-17',
    'sm-18', 'sm-19', 'sm-20', 'sb-1', 'sb-2', 'sb-3', 'sb-4', 'sb-5', 'sb-6', 'sb-7', 'sb-8',
    'sb-9', 'sb-10', 'sb-11', 'sb-12', 'sb-13', 'sb-14', 'sb-15', 'sb-16', 'sb-17', 'sb-18',
    'sb-19', 'sb-20', 'sb-21', 'sb-22', 'sb-23', 'sb-24', 'sb-25', 'sb-26', 'sb-27', 'sb-28',
    'sb-29', 'sb-30', 'sb-31', 'sb-32', 'sb-33', 'sb-34', 'sb-35', 'sb-36', 'sb-37', 'sb-38',
    'sb-39', 'sb-40', 'sb-41', 'sb-42', 'sb-43', 'sb-44', 'sb-45', 'sb-46', 'sb-47', 'sb-48',
    'sb-49', 'sb-50', 'qz-1', 'qz-2', 'qz-3', 'qz-4', 'qz-5', 'qz-6', 'qz-7', 'qz-8', 'qz-9',
    'qz-10', 'qz-11', 'qz-12', 'qz-13', 'qz-14', 'qz-15', 'qz-16', 'qz-17', 'qz-18', 'qz-19',
    'qz-20', 'qz-21', 'qz-22', 'qz-23', 'qz-24', 'qz-25', 'qz-26', 'qm-1', 'qm-2', 'qm-3',
    'qm-4', 'qm-5', 'qm-6', 'qm-7', 'kd-1', 'kd-2', 'kd-3', 'kd-4', 'kd-5', 'kd-6', 'kd-7',
    'kd-8', 'kd-9', 'kd-10', 'kd-11', 'kd-12', 'kd-13', 'kd-14', 'kd-15', 'kd-16', 'kd-17',
    'kd-18', 'kd-19', 'kd-20', 'kd-21', 'kd-22', 'kd-23', 'kd-24', 'kd-25', 'kd-26', 'kd-27',
    'kd-28', 'kd-29', 'kd-30', 'kd-31', 'kd-32', 'ke-1', 'ke-2', 'ke-3', 'ke-4', 'ke-5', 'ke-6',
    'ke-7', 'ke-8', 'ke-9', 'ke-10', 'ke-11', 'ke-12', 'ke-13', 'ke-14', 'ke-15', 'ke-16',
    'ke-17', 'ke-18', 'ke-19', 'ke-20', 'ke-21', 'ke-22', 'ke-23', 'ke-24', 'ke-25', 'ke-26',
    'ke-27', 'ke-28', 'ke-29', 'ke-30', 'ke-31', 'ke-32', 'ke-33', 'ke-34', 'ke-35', 'ke-36',
    'ke-37', 'ke-38', 'ke-39', 'ke-40', 'ke-41', 'ke-42', 'ke-43', 'ke-44', 'ke-45', 'ke-46',
    'ke-47', 'ke-48', 'ke-49', 'ke-50', 'ke-51', 'ke-52', 'ke-53', 'ke-54', 'ke-55', 'ke-56',
    'ke-57', 'ke-58', 'ke-59', 'ke-60', 'ke-61', 'ke-62', 'ke-63', 'ke-64', 'ke-65', 'ke-66',
    'ke-67', 'ke-68', 'ke-69', 'ke-70', 'ke-71', 'ke-72', 'ke-73', 'ke-74', 'ke-75', 'ke-76',
    'ke-77', 'bk-1', 'bk-2', 'bk-3', 'bk-4', 'bk-5', 'bk-6', 'bk-7', 'bk-8', 'bk-9', 'bk-10',
    'bk-11', 'bk-12', 'bk-13', 'bk-14', 'bk-15', 'bk-16', 'bk-17', 'bk-18', 'bk-19', 'bk-20',
    'bk-21', 'bk-22', 'bk-23', 'bk-24', 'bk-25', 'bk-26', 'bk-27', 'bk-28', 'bk-29', 'bk-30',
    'bk-31', 'bk-32', 'bk-33', 'bk-34', 'bk-35', 'kb-1', 'kb-2', 'kb-3', 'kb-4', 'kb-5', 'kb-6',
    'kb-7', 'kb-8', 'kb-9', 'kb-10', 'kb-11', 'kb-12', 'kb-13', 'kb-14', 'kb-15', 'kb-16',
    'kb-17', 'kb-18', 'kb-19', 'kb-20', 'go-1', 'go-2', 'go-3', 'go-4', 'go-5', 'go-6', 'go-7',
    'go-8', 'go-9', 'go-10', 'go-11', 'go-12', 'go-13', 'go-14', 'go-15', 'go-16', 'go-17',
    'go-18', 'go-19', 'go-20', 'go-21', 'go-22', 'go-23', 'go-24', 'go-25', 'go-26', 'go-27',
    'go-28', 'go-29', 'go-30', 'go-31', 'go-32', 'go-33', 'go-34', 'gi-1', 'gi-2', 'gi-3',
    'gi-4', 'gi-5', 'gi-6', 'gi-7', 'gi-8', 'gi-9', 'gi-10', 'gi-11', 'gi-12', 'gi-13', 'gi-14',
    'gi-15', 'gi-16', 'gi-17', 'gi-18', 'gi-19', 'gi-20', 'gi-21', 'gi-22', 'gi-23', 'gi-24',
    'gi-25', 'gi-26', 'gi-27', 'gi-28', 'gi-29', 'gi-30', 'gi-31', 'gi-32', 'gi-33', 'gi-34',
    'gi-35', 'gi-36', 'gi-37', 'gi-38', 'gi-39', 'gi-40', 'gi-41', 'gi-42', 'gi-43', 'gi-44',
    'gi-45', 'gi-46', 'gi-47', 'gi-48', 'gi-49', 'gi-50', 'gi-51', 'gi-52', 'gi-53', 'gi-54',
    'gi-55', 'lo-1', 'lo-2', 'lo-3', 'lo-4', 'lo-5', 'lo-6', 'lo-7', 'lo-8', 'lo-9', 'lo-10',
    'lo-11', 'lo-12', 'lo-13', 'lo-14', 'lo-15', 'lo-16', 'lo-17', 'lo-18', 'lo-19', 'lo-20',
    'lo-21', 'lo-22', 'lo-23', 'lo-24', 'lo-25', 'lo-26', 'lo-27', 'lo-28', 'lo-29', 'lo-30',
    'lo-31', 'mk-1', 'mk-2', 'mk-3', 'mk-4', 'mk-5', 'mk-6', 'mk-7', 'mk-8', 'mk-9', 'mk-10',
    'mk-11', 'mk-12', 'mk-13', 'mk-14', 'mk-15', 'mk-16', 'mk-17', 'mk-18', 'mk-19', 'mk-20',
    'mk-21', 'mk-22', 'mk-23', 'mk-24', 'mk-25', 'mk-26', 'mk-27', 'mk-28', 'mk-29', 'mk-30',
    'mk-31', 'mk-32', 'mk-33', 'mk-34', 'mk-35', 'mk-36', 'mk-37', 'mk-38', 'hg-1', 'hg-2',
    'hg-3', 'hg-4', 'hg-5', 'hg-6', 'hg-7', 'hg-8', 'hg-9', 'hg-10', 'hg-11', 'hg-12', 'hg-13',
    'hg-14', 'hg-15', 'hg-16', 'hg-17', 'hg-18', 'hg-19', 'hg-20', 'hg-21', 'hg-22', 'hg-23',
    'hg-24', 'hg-25', 'hg-26', 'hg-27', 'hg-28', 'hg-29', 'hg-30', 'hg-31', 'hg-32', 'hg-33',
    'hg-34', 'hg-35', 'hg-36', 'hg-37', 'hg-38', 'hg-39', 'hg-40', 'hg-41', 'hg-42', 'hg-43',
    'hg-44', 'hg-45', 'hg-46', 'hd-1', 'hd-2', 'hd-3', 'hd-4', 'hd-5', 'hd-6', 'hd-7', 'hd-8',
    'hd-9', 'hd-10', 'hd-11', 'hd-12', 'hd-13', 'hd-14', 'hd-15', 'hd-16', 'hd-17', 'hd-18',
    'hd-19', 'hd-20', 'hd-21', 'hd-22', 'hd-23', 'hd-24', 'hd-25', 'hd-26', 'hd-27', 'hd-28',
    'hd-29', 'hd-30', 'hd-31', 'hd-32', 'hd-33', 'hd-34', 'ya-1', 'ya-2', 'ya-3', 'ya-4',
    'ya-5', 'ya-6', 'ya-7', 'ya-8', 'ya-9', 'ya-10', 'ya-11', 'ya-12', 'ya-13', 'ya-14',
    'ya-15', 'ya-16', 'ya-17', 'ya-18', 'ya-19', 'ya-20', 'ya-21', 'ya-22', 'ya-23', 'ya-24',
  ]

  await db.execute(sql`
    CREATE TYPE "public"."enum_shipping_methods_destinations_province_id" AS ENUM(${sql.raw(
      provinceIds.map((value) => `'${value}'`).join(', '),
    )});
    CREATE TYPE "public"."enum_shipping_methods_destinations_city_id" AS ENUM(${sql.raw(
      cityIds.map((value) => `'${value}'`).join(', '),
    )});
  `)

  await db.execute(sql`
    CREATE TABLE "shipping_methods" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
      "site_id" uuid,
      "availability_mode" "enum_shipping_methods_availability_mode" DEFAULT 'all' NOT NULL,
      "shipping_fee" numeric DEFAULT 0 NOT NULL,
      "packaging_fee" numeric DEFAULT 0,
      "free_shipping_policy" "enum_shipping_methods_free_shipping_policy" DEFAULT 'fixed' NOT NULL,
      "free_shipping_threshold" numeric,
      "waive_packaging_when_free" boolean DEFAULT false,
      "display_order" numeric,
      "active" boolean DEFAULT false,
      "archived" boolean DEFAULT false,
      "currency" "enum_shipping_methods_currency",
      "currency_review_confirmed" boolean DEFAULT false,
      "updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
      "created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
    );

    CREATE TABLE "shipping_methods_locales" (
      "name" varchar NOT NULL,
      "description" varchar,
      "delivery_estimate" varchar,
      "id" serial PRIMARY KEY NOT NULL,
      "_locale" "_locales" NOT NULL,
      "_parent_id" uuid NOT NULL
    );

    CREATE TABLE "shipping_methods_destinations" (
      "_order" integer NOT NULL,
      "_parent_id" uuid NOT NULL,
      "id" varchar PRIMARY KEY NOT NULL,
      "province_id" "enum_shipping_methods_destinations_province_id",
      "city_id" "enum_shipping_methods_destinations_city_id"
    );
  `)

  await db.execute(sql`
    ALTER TABLE "orders" ADD COLUMN "retail_checkout_request_id" varchar;
    ALTER TABLE "orders" ADD COLUMN "retail_cart_fingerprint" varchar;
    ALTER TABLE "orders" ADD COLUMN "shipping_address_province_id" varchar;
    ALTER TABLE "orders" ADD COLUMN "shipping_address_city_id" varchar;
    ALTER TABLE "orders_shipping_lines" ADD COLUMN "packaging_total" numeric DEFAULT 0;
    ALTER TABLE "orders_shipping_lines" ADD COLUMN "packaging_waived" boolean DEFAULT false;
    ALTER TABLE "orders_shipping_lines" ADD COLUMN "free_shipping_applied" boolean DEFAULT false;
    ALTER TABLE "orders_shipping_lines" ADD COLUMN "free_shipping_policy" "enum_orders_shipping_lines_free_shipping_policy";
    ALTER TABLE "orders_shipping_lines" ADD COLUMN "free_shipping_threshold" numeric;
    ALTER TABLE "orders_fees" ADD COLUMN "fee_type" "enum_orders_fees_fee_type" DEFAULT 'other';
    ALTER TABLE "store" ADD COLUMN "shipping_enabled" boolean DEFAULT false;
    ALTER TABLE "payload_locked_documents_rels" ADD COLUMN "shipping_methods_id" uuid;
  `)

  await db.execute(sql`
    ALTER TABLE "shipping_methods" ADD CONSTRAINT "shipping_methods_site_id_sites_id_fk" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE set null ON UPDATE no action;
    ALTER TABLE "shipping_methods_locales" ADD CONSTRAINT "shipping_methods_locales_parent_id_fk" FOREIGN KEY ("_parent_id") REFERENCES "public"."shipping_methods"("id") ON DELETE cascade ON UPDATE no action;
    ALTER TABLE "shipping_methods_destinations" ADD CONSTRAINT "shipping_methods_destinations_parent_id_fk" FOREIGN KEY ("_parent_id") REFERENCES "public"."shipping_methods"("id") ON DELETE cascade ON UPDATE no action;
    ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_shipping_methods_fk" FOREIGN KEY ("shipping_methods_id") REFERENCES "public"."shipping_methods"("id") ON DELETE cascade ON UPDATE no action;
  `)

  await db.execute(sql`
    CREATE INDEX "shipping_methods_site_idx" ON "shipping_methods" USING btree ("site_id");
    CREATE INDEX "shipping_methods_display_order_idx" ON "shipping_methods" USING btree ("display_order");
    CREATE INDEX "shipping_methods_active_idx" ON "shipping_methods" USING btree ("active");
    CREATE INDEX "shipping_methods_archived_idx" ON "shipping_methods" USING btree ("archived");
    CREATE INDEX "shipping_methods_updated_at_idx" ON "shipping_methods" USING btree ("updated_at");
    CREATE INDEX "shipping_methods_created_at_idx" ON "shipping_methods" USING btree ("created_at");
    CREATE UNIQUE INDEX "shipping_methods_locales_locale_parent_id_unique" ON "shipping_methods_locales" USING btree ("_locale","_parent_id");
    CREATE INDEX "shipping_methods_destinations_order_idx" ON "shipping_methods_destinations" USING btree ("_order");
    CREATE INDEX "shipping_methods_destinations_parent_id_idx" ON "shipping_methods_destinations" USING btree ("_parent_id");
    CREATE INDEX "orders_retail_retail_checkout_request_id_idx" ON "orders" USING btree ("retail_checkout_request_id");
    CREATE INDEX "orders_shipping_address_shipping_address_province_id_idx" ON "orders" USING btree ("shipping_address_province_id");
    CREATE INDEX "orders_shipping_address_shipping_address_city_id_idx" ON "orders" USING btree ("shipping_address_city_id");
    CREATE UNIQUE INDEX "site_retail_checkoutRequestId_idx" ON "orders" USING btree ("site_id","retail_checkout_request_id");
    CREATE INDEX "payload_locked_documents_rels_shipping_methods_id_idx" ON "payload_locked_documents_rels" USING btree ("shipping_methods_id");
  `)

  await db.execute(sql`
    CREATE OR REPLACE FUNCTION shipping_methods_guard_last_active() RETURNS trigger AS $$
    DECLARE
      shipping_on boolean;
      remaining integer;
    BEGIN
      IF TG_OP = 'DELETE' THEN
        IF OLD.active = true AND COALESCE(OLD.archived, false) = false AND OLD.site_id IS NOT NULL THEN
          SELECT shipping_enabled INTO shipping_on FROM store WHERE site_id = OLD.site_id FOR UPDATE;
          IF shipping_on IS TRUE THEN
            RAISE EXCEPTION 'shipping_active_method_delete: archive the method instead of deleting it while shipping is enabled';
          END IF;
        END IF;
        RETURN OLD;
      END IF;

      IF OLD.active = true
         AND COALESCE(OLD.archived, false) = false
         AND (NEW.active IS DISTINCT FROM true OR COALESCE(NEW.archived, false) = true)
         AND NEW.site_id IS NOT NULL THEN
        SELECT shipping_enabled INTO shipping_on FROM store WHERE site_id = NEW.site_id FOR UPDATE;
        IF shipping_on IS TRUE THEN
          SELECT count(*) INTO remaining
            FROM shipping_methods
           WHERE site_id = NEW.site_id
             AND id <> NEW.id
             AND active = true
             AND COALESCE(archived, false) = false;
          IF remaining = 0 THEN
            RAISE EXCEPTION 'shipping_last_active_method: at least one active method is required while shipping is enabled';
          END IF;
        END IF;
      END IF;

      RETURN NEW;
    END;
    $$ LANGUAGE plpgsql;

    CREATE TRIGGER shipping_methods_last_active_guard
      BEFORE UPDATE OR DELETE ON shipping_methods
      FOR EACH ROW EXECUTE FUNCTION shipping_methods_guard_last_active();

    CREATE OR REPLACE FUNCTION store_shipping_enable_guard() RETURNS trigger AS $$
    DECLARE
      available integer;
    BEGIN
      IF NEW.shipping_enabled IS TRUE AND COALESCE(OLD.shipping_enabled, false) = false AND NEW.site_id IS NOT NULL THEN
        SELECT count(*) INTO available
          FROM shipping_methods
         WHERE site_id = NEW.site_id
           AND active = true
           AND COALESCE(archived, false) = false;
        IF available = 0 THEN
          RAISE EXCEPTION 'shipping_no_active_method: create and activate a shipping method before enabling shipping';
        END IF;
      END IF;

      RETURN NEW;
    END;
    $$ LANGUAGE plpgsql;

    CREATE TRIGGER store_shipping_enable_guard
      BEFORE UPDATE OF shipping_enabled ON store
      FOR EACH ROW EXECUTE FUNCTION store_shipping_enable_guard();
  `)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
    DROP TRIGGER IF EXISTS store_shipping_enable_guard ON store;
    DROP TRIGGER IF EXISTS shipping_methods_last_active_guard ON shipping_methods;
    DROP FUNCTION IF EXISTS store_shipping_enable_guard();
    DROP FUNCTION IF EXISTS shipping_methods_guard_last_active();
  `)

  await db.execute(sql`
    DROP INDEX IF EXISTS "payload_locked_documents_rels_shipping_methods_id_idx";
    DROP INDEX IF EXISTS "site_retail_checkoutRequestId_idx";
    DROP INDEX IF EXISTS "orders_shipping_address_shipping_address_city_id_idx";
    DROP INDEX IF EXISTS "orders_shipping_address_shipping_address_province_id_idx";
    DROP INDEX IF EXISTS "orders_retail_retail_checkout_request_id_idx";
    DROP INDEX IF EXISTS "shipping_methods_destinations_parent_id_idx";
    DROP INDEX IF EXISTS "shipping_methods_destinations_order_idx";
    DROP INDEX IF EXISTS "shipping_methods_locales_locale_parent_id_unique";
    DROP INDEX IF EXISTS "shipping_methods_created_at_idx";
    DROP INDEX IF EXISTS "shipping_methods_updated_at_idx";
    DROP INDEX IF EXISTS "shipping_methods_archived_idx";
    DROP INDEX IF EXISTS "shipping_methods_active_idx";
    DROP INDEX IF EXISTS "shipping_methods_display_order_idx";
    DROP INDEX IF EXISTS "shipping_methods_site_idx";
  `)

  await db.execute(sql`
    ALTER TABLE "payload_locked_documents_rels" DROP CONSTRAINT IF EXISTS "payload_locked_documents_rels_shipping_methods_fk";
    ALTER TABLE "shipping_methods_destinations" DROP CONSTRAINT IF EXISTS "shipping_methods_destinations_parent_id_fk";
    ALTER TABLE "shipping_methods_locales" DROP CONSTRAINT IF EXISTS "shipping_methods_locales_parent_id_fk";
    ALTER TABLE "shipping_methods" DROP CONSTRAINT IF EXISTS "shipping_methods_site_id_sites_id_fk";
  `)

  await db.execute(sql`
    ALTER TABLE "payload_locked_documents_rels" DROP COLUMN IF EXISTS "shipping_methods_id";
    ALTER TABLE "store" DROP COLUMN IF EXISTS "shipping_enabled";
    ALTER TABLE "orders_fees" DROP COLUMN IF EXISTS "fee_type";
    ALTER TABLE "orders_shipping_lines" DROP COLUMN IF EXISTS "free_shipping_threshold";
    ALTER TABLE "orders_shipping_lines" DROP COLUMN IF EXISTS "free_shipping_policy";
    ALTER TABLE "orders_shipping_lines" DROP COLUMN IF EXISTS "free_shipping_applied";
    ALTER TABLE "orders_shipping_lines" DROP COLUMN IF EXISTS "packaging_waived";
    ALTER TABLE "orders_shipping_lines" DROP COLUMN IF EXISTS "packaging_total";
    ALTER TABLE "orders" DROP COLUMN IF EXISTS "shipping_address_city_id";
    ALTER TABLE "orders" DROP COLUMN IF EXISTS "shipping_address_province_id";
    ALTER TABLE "orders" DROP COLUMN IF EXISTS "retail_cart_fingerprint";
    ALTER TABLE "orders" DROP COLUMN IF EXISTS "retail_checkout_request_id";
  `)

  await db.execute(sql`
    DROP TABLE IF EXISTS "shipping_methods_destinations" CASCADE;
    DROP TABLE IF EXISTS "shipping_methods_locales" CASCADE;
    DROP TABLE IF EXISTS "shipping_methods" CASCADE;
  `)

  await db.execute(sql`
    DROP TYPE IF EXISTS "public"."enum_shipping_methods_currency";
    DROP TYPE IF EXISTS "public"."enum_shipping_methods_free_shipping_policy";
    DROP TYPE IF EXISTS "public"."enum_shipping_methods_availability_mode";
    DROP TYPE IF EXISTS "public"."enum_shipping_methods_destinations_city_id";
    DROP TYPE IF EXISTS "public"."enum_shipping_methods_destinations_province_id";
    DROP TYPE IF EXISTS "public"."enum_orders_fees_fee_type";
    DROP TYPE IF EXISTS "public"."enum_orders_shipping_lines_free_shipping_policy";
  `)
}
