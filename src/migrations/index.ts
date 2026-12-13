import * as migration_20260826_215740_initial_schema from './20260826_215740_initial_schema';
import * as migration_20260827_113713_wave6_media_prefix from './20260827_113713_wave6_media_prefix';
import * as migration_20260827_143142_wave7_store from './20260827_143142_wave7_store';
import * as migration_20260831_180943_fix_media_prefix_drift from './20260831_180943_fix_media_prefix_drift';
import * as migration_20260831_181044_add_api_keys from './20260831_181044_add_api_keys';
import * as migration_20260905_003232_wave10_payment_gateways from './20260905_003232_wave10_payment_gateways';
import * as migration_20260905_120000_tenant_domain_aliases from './20260905_120000_tenant_domain_aliases';
import * as migration_20260905_130000_cdn_integration from './20260905_130000_cdn_integration';
import * as migration_20260905_150000_domain_reseller from './20260905_150000_domain_reseller';
import * as migration_20260907_000000_storage_connections from './20260907_000000_storage_connections';
import * as migration_20260912_100401_saas_control_plane from './20260912_100401_saas_control_plane';
import * as migration_20260922_170603_wave11_theme_deployments from './20260922_170603_wave11_theme_deployments';
import * as migration_20260925_215628_wave11_deploy_gaps from './20260925_215628_wave11_deploy_gaps';
import * as migration_20260926_120000_storage_health from './20260926_120000_storage_health';
import * as migration_20260926_120000_theme_github_webhook from './20260926_120000_theme_github_webhook';
import * as migration_20260926_180000_billing_execution_plane from './20260926_180000_billing_execution_plane';
import * as migration_20260926_190000_billing_meter_storage_key from './20260926_190000_billing_meter_storage_key';
import * as migration_20260926_200000_theme_runtime_contract from './20260926_200000_theme_runtime_contract';
import * as migration_20260927_120000_order_reversal_events from './20260927_120000_order_reversal_events';
import * as migration_20260927_160000_theme_bindings_lanes from './20260927_160000_theme_bindings_lanes';
import * as migration_20260927_170000_theme_bindings_schema_repair from './20260927_170000_theme_bindings_schema_repair';
import * as migration_20260927_210000_theme_artifact_architecture from './20260927_210000_theme_artifact_architecture';
import * as migration_20260928_000000_theme_design_defaults from './20260928_000000_theme_design_defaults';
import * as migration_20260928_120000_branding_home_logo from './20260928_120000_branding_home_logo';
import * as migration_20261001_120000_folders_site from './20261001_120000_folders_site';
import * as migration_20261002_163500_payload_mcp_plugin from './20261002_163500_payload_mcp_plugin';
import * as migration_20261004_120000_mcp_key_lifecycle from './20261004_120000_mcp_key_lifecycle';
import * as migration_20261004_130000_payload_390_columns from './20261004_130000_payload_390_columns';
import * as migration_20261005_120000_page_builder_media from './20261005_120000_page_builder_media';
import * as migration_20261005_180000_deploy_flow_fixes from './20261005_180000_deploy_flow_fixes';
import * as migration_20261005_190000_project_metadata_localized from './20261005_190000_project_metadata_localized';
import * as migration_20261028_090000_cdn_shared_accounts from './20261028_090000_cdn_shared_accounts';
import * as migration_20261031_120000_custom_content_types from './20261031_120000_custom_content_types';
import * as migration_20261101_000000_cdn_arvan_origin_discovery from './20261101_000000_cdn_arvan_origin_discovery';
import * as migration_20261101_120000_wordpress_migration_center from './20261101_120000_wordpress_migration_center';
import * as migration_20261102_120000_migration_menus_comments from './20261102_120000_migration_menus_comments';
import * as migration_20261104_120000_torob_product_api from './20261104_120000_torob_product_api';
import * as migration_20261108_120000_cafe_menu from './20261108_120000_cafe_menu';
import * as migration_20261110_120000_cafe_checkout from './20261110_120000_cafe_checkout';
import * as migration_20261116_140000_menu_comment_document_locks from './20261116_140000_menu_comment_document_locks';
import * as migration_20261116_180000_cafe_receipt_state from './20261116_180000_cafe_receipt_state';
import * as migration_20261121_120000_theme_settings_legacy from './20261121_120000_theme_settings_legacy';
import * as migration_20261122_120000_mcp_key_expiry_and_audit_event from './20261122_120000_mcp_key_expiry_and_audit_event';
import * as migration_20261122_160000_mcp_site_management from './20261122_160000_mcp_site_management';
import * as migration_20261123_090000_cafe_fulfillment_reason from './20261123_090000_cafe_fulfillment_reason';
import * as migration_20261123_180000_mcp_custom_tool_permissions from './20261123_180000_mcp_custom_tool_permissions';
import * as migration_20261129_120000_bizamiz_rebrand from './20261129_120000_bizamiz_rebrand';
import * as migration_20261205_120000_theme_showcases from './20261205_120000_theme_showcases';
import * as migration_20261205_210000_showcase_job_slug from './20261205_210000_showcase_job_slug';
import * as migration_20261206_074858_shipping_methods from './20261206_074858_shipping_methods';
import * as migration_20261206_172723_postrate_rates from './20261206_172723_postrate_rates';
import * as migration_20261213_075009 from './20261213_075009';
export const migrations = [
  {
    up: migration_20260826_215740_initial_schema.up,
    down: migration_20260826_215740_initial_schema.down,
    name: '20260826_215740_initial_schema',
  },
  {
    up: migration_20260827_113713_wave6_media_prefix.up,
    down: migration_20260827_113713_wave6_media_prefix.down,
    name: '20260827_113713_wave6_media_prefix',
  },
  {
    up: migration_20260827_143142_wave7_store.up,
    down: migration_20260827_143142_wave7_store.down,
    name: '20260827_143142_wave7_store',
  },
  {
    up: migration_20260831_180943_fix_media_prefix_drift.up,
    down: migration_20260831_180943_fix_media_prefix_drift.down,
    name: '20260831_180943_fix_media_prefix_drift',
  },
  {
    up: migration_20260831_181044_add_api_keys.up,
    down: migration_20260831_181044_add_api_keys.down,
    name: '20260831_181044_add_api_keys',
  },
  {
    up: migration_20260905_003232_wave10_payment_gateways.up,
    down: migration_20260905_003232_wave10_payment_gateways.down,
    name: '20260905_003232_wave10_payment_gateways',
  },
  {
    up: migration_20260905_120000_tenant_domain_aliases.up,
    down: migration_20260905_120000_tenant_domain_aliases.down,
    name: '20260905_120000_tenant_domain_aliases',
  },
  {
    up: migration_20260905_130000_cdn_integration.up,
    down: migration_20260905_130000_cdn_integration.down,
    name: '20260905_130000_cdn_integration',
  },
  {
    up: migration_20260905_150000_domain_reseller.up,
    down: migration_20260905_150000_domain_reseller.down,
    name: '20260905_150000_domain_reseller',
  },
  {
    up: migration_20260907_000000_storage_connections.up,
    down: migration_20260907_000000_storage_connections.down,
    name: '20260907_000000_storage_connections',
  },
  {
    up: migration_20260912_100401_saas_control_plane.up,
    down: migration_20260912_100401_saas_control_plane.down,
    name: '20260912_100401_saas_control_plane',
  },
  {
    up: migration_20260922_170603_wave11_theme_deployments.up,
    down: migration_20260922_170603_wave11_theme_deployments.down,
    name: '20260922_170603_wave11_theme_deployments',
  },
  {
    up: migration_20260925_215628_wave11_deploy_gaps.up,
    down: migration_20260925_215628_wave11_deploy_gaps.down,
    name: '20260925_215628_wave11_deploy_gaps',
  },
  {
    up: migration_20260926_120000_storage_health.up,
    down: migration_20260926_120000_storage_health.down,
    name: '20260926_120000_storage_health',
  },
  {
    up: migration_20260926_120000_theme_github_webhook.up,
    down: migration_20260926_120000_theme_github_webhook.down,
    name: '20260926_120000_theme_github_webhook',
  },
  {
    up: migration_20260926_180000_billing_execution_plane.up,
    down: migration_20260926_180000_billing_execution_plane.down,
    name: '20260926_180000_billing_execution_plane',
  },
  {
    up: migration_20260926_190000_billing_meter_storage_key.up,
    down: migration_20260926_190000_billing_meter_storage_key.down,
    name: '20260926_190000_billing_meter_storage_key',
  },
  {
    up: migration_20260926_200000_theme_runtime_contract.up,
    down: migration_20260926_200000_theme_runtime_contract.down,
    name: '20260926_200000_theme_runtime_contract',
  },
  {
    up: migration_20260927_120000_order_reversal_events.up,
    down: migration_20260927_120000_order_reversal_events.down,
    name: '20260927_120000_order_reversal_events',
  },
  {
    up: migration_20260927_160000_theme_bindings_lanes.up,
    down: migration_20260927_160000_theme_bindings_lanes.down,
    name: '20260927_160000_theme_bindings_lanes',
  },
  {
    up: migration_20260927_170000_theme_bindings_schema_repair.up,
    down: migration_20260927_170000_theme_bindings_schema_repair.down,
    name: '20260927_170000_theme_bindings_schema_repair',
  },
  {
    up: migration_20260927_210000_theme_artifact_architecture.up,
    down: migration_20260927_210000_theme_artifact_architecture.down,
    name: '20260927_210000_theme_artifact_architecture',
  },
  {
    up: migration_20260928_000000_theme_design_defaults.up,
    down: migration_20260928_000000_theme_design_defaults.down,
    name: '20260928_000000_theme_design_defaults',
  },
  {
    up: migration_20260928_120000_branding_home_logo.up,
    down: migration_20260928_120000_branding_home_logo.down,
    name: '20260928_120000_branding_home_logo',
  },
  {
    up: migration_20261001_120000_folders_site.up,
    down: migration_20261001_120000_folders_site.down,
    name: '20261001_120000_folders_site',
  },
  {
    up: migration_20261002_163500_payload_mcp_plugin.up,
    down: migration_20261002_163500_payload_mcp_plugin.down,
    name: '20261002_163500_payload_mcp_plugin'
  },
  {
    up: migration_20261004_120000_mcp_key_lifecycle.up,
    down: migration_20261004_120000_mcp_key_lifecycle.down,
    name: '20261004_120000_mcp_key_lifecycle'
  },
  {
    up: migration_20261004_130000_payload_390_columns.up,
    down: migration_20261004_130000_payload_390_columns.down,
    name: '20261004_130000_payload_390_columns'
  },
  {
    up: migration_20261005_120000_page_builder_media.up,
    down: migration_20261005_120000_page_builder_media.down,
    name: '20261005_120000_page_builder_media'
  },
  {
    up: migration_20261005_180000_deploy_flow_fixes.up,
    down: migration_20261005_180000_deploy_flow_fixes.down,
    name: '20261005_180000_deploy_flow_fixes'
  },
  {
    up: migration_20261005_190000_project_metadata_localized.up,
    down: migration_20261005_190000_project_metadata_localized.down,
    name: '20261005_190000_project_metadata_localized'
  },
  {
    up: migration_20261028_090000_cdn_shared_accounts.up,
    down: migration_20261028_090000_cdn_shared_accounts.down,
    name: '20261028_090000_cdn_shared_accounts'
  },
  {
    up: migration_20261031_120000_custom_content_types.up,
    down: migration_20261031_120000_custom_content_types.down,
    name: '20261031_120000_custom_content_types'
  },
  {
    up: migration_20261101_000000_cdn_arvan_origin_discovery.up,
    down: migration_20261101_000000_cdn_arvan_origin_discovery.down,
    name: '20261101_000000_cdn_arvan_origin_discovery'
  },
  {
    up: migration_20261101_120000_wordpress_migration_center.up,
    down: migration_20261101_120000_wordpress_migration_center.down,
    name: '20261101_120000_wordpress_migration_center'
  },
  {
    up: migration_20261102_120000_migration_menus_comments.up,
    down: migration_20261102_120000_migration_menus_comments.down,
    name: '20261102_120000_migration_menus_comments'
  },
  {
    up: migration_20261104_120000_torob_product_api.up,
    down: migration_20261104_120000_torob_product_api.down,
    name: '20261104_120000_torob_product_api',
  },
  {
    up: migration_20261108_120000_cafe_menu.up,
    down: migration_20261108_120000_cafe_menu.down,
    name: '20261108_120000_cafe_menu',
  },
  {
    up: migration_20261110_120000_cafe_checkout.up,
    down: migration_20261110_120000_cafe_checkout.down,
    name: '20261110_120000_cafe_checkout',
  },
  {
    up: migration_20261116_140000_menu_comment_document_locks.up,
    down: migration_20261116_140000_menu_comment_document_locks.down,
    name: '20261116_140000_menu_comment_document_locks',
  },
  {
    up: migration_20261116_180000_cafe_receipt_state.up,
    down: migration_20261116_180000_cafe_receipt_state.down,
    name: '20261116_180000_cafe_receipt_state',
  },
  {
    up: migration_20261121_120000_theme_settings_legacy.up,
    down: migration_20261121_120000_theme_settings_legacy.down,
    name: '20261121_120000_theme_settings_legacy',
  },
  {
    up: migration_20261122_120000_mcp_key_expiry_and_audit_event.up,
    down: migration_20261122_120000_mcp_key_expiry_and_audit_event.down,
    name: '20261122_120000_mcp_key_expiry_and_audit_event',
  },
  {
    up: migration_20261122_160000_mcp_site_management.up,
    down: migration_20261122_160000_mcp_site_management.down,
    name: '20261122_160000_mcp_site_management',
  },
  {
    up: migration_20261123_090000_cafe_fulfillment_reason.up,
    down: migration_20261123_090000_cafe_fulfillment_reason.down,
    name: '20261123_090000_cafe_fulfillment_reason',
  },
  {
    up: migration_20261123_180000_mcp_custom_tool_permissions.up,
    down: migration_20261123_180000_mcp_custom_tool_permissions.down,
    name: '20261123_180000_mcp_custom_tool_permissions',
  },
  {
    up: migration_20261129_120000_bizamiz_rebrand.up,
    down: migration_20261129_120000_bizamiz_rebrand.down,
    name: '20261129_120000_bizamiz_rebrand',
  },
  {
    up: migration_20261205_120000_theme_showcases.up,
    down: migration_20261205_120000_theme_showcases.down,
    name: '20261205_120000_theme_showcases',
  },
  {
    up: migration_20261205_210000_showcase_job_slug.up,
    down: migration_20261205_210000_showcase_job_slug.down,
    name: '20261205_210000_showcase_job_slug',
  },
  {
    up: migration_20261206_074858_shipping_methods.up,
    down: migration_20261206_074858_shipping_methods.down,
    name: '20261206_074858_shipping_methods',
  },
  {
    up: migration_20261206_172723_postrate_rates.up,
    down: migration_20261206_172723_postrate_rates.down,
    name: '20261206_172723_postrate_rates',
  },
  {
    up: migration_20261213_075009.up,
    down: migration_20261213_075009.down,
    name: '20261213_075009',
  },
];
