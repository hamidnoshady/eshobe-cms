# Migrations

Import and migration references. The migration engine is one surface — «ابزارها → درون‌ریزی»
in the CMS admin — and it imports WordPress content and WooCommerce commerce as option groups
inside one job. There is no second importer.

| Page | Covers |
| --- | --- |
| [wordpress-woocommerce-migration-matrix.md](./wordpress-woocommerce-migration-matrix.md) | Supported/blocked capabilities, field mapping, redirects, cutover, rollback |

Rules that outlive a specific import:

- Imported rows carry provenance (`source.system !== 'eshobe'`); it is hidden from ordinary
  editors and writable only by the import engine.
- Imported order history is historical content, not a live operational order: no payment,
  no settlement, no POS accounting import.
- Unsupported Woo/WP capabilities stay blocking or archived; the hidden editor group is a UX
  change, never a licence to widen what the engine imports.
- A redirect map is proposed but **not applied** until `applyRedirects` is explicitly true;
  verify the map before a cutover.
- Media files are copied to the CMS/object storage; a source-URL reference is not a backup.
