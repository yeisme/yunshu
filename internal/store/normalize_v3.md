# BE-P2: v3 expand migration

`schema.sql` remains the v2 definition. `schema_v3.sql` creates `source`, `account`, `category`, and a small migration review queue. `migration_v3.sql` backfills from the legacy catalogues by ID and seeds the ten fixed categories. The Go migration swaps the two ledger FK targets with FK enforcement on; the transaction preserves all 21 ledger columns, metadata, import batches, and raw lineage. A count, exact integer amount total, distinct dedupe-key count, SHA-256 of ID-ordered ledger/metadata, and `PRAGMA foreign_key_check` gate the version bump.

A missing source does not justify creating a source or declaring coverage. Its old identifier remains in the ledger/lineage, with a `migration_review_queue` record. The normalized account source FK is nullable. Invalid account metadata, conflicting account names, and referenced legacy category IDs not in the fixed taxonomy stop the upgrade; resolve the original records before retrying. New unknown categories are stored as NULL, never as `cat_other`.

Reads occur in a single SQLite snapshot. For sources and accounts, a normalized row wins as a whole, including nullable fields; the old catalogue is used only if the new row does not exist. Entry joins preserve the original IDs, including unresolved source IDs. Legacy writes continue to populate normalized rows via expand triggers. The current UI still uses the ten fixed category labels and reads source freshness through the existing `last_success_at` projection; the new `source.last_synced_at` is an alias of successful sync time, not a fabricated timestamp for failed or never-run syncs.

| Merchant match (after NFKC, lowercase, whitespace folding) | Display merchant | Effect on source/category |
|---|---|---|
| 腾讯云 | 腾讯云 | None |
| 腾讯云计算 | 腾讯云 | None |
| tencent cloud | 腾讯云 | None |
| No match | Original value | None |

Alias normalization is a read projection. It neither rewrites the raw label/fingerprint nor makes merchant identity a substitute for the upstream source. For new CSV entries with no account mapping, the default account is keyed by source ID and currency; existing ledger account IDs are never reparented.

## Rollback

1. Stop both application writers and back up the current database with SQLite's backup mechanism (not just a raw file copy of a live WAL database).
2. In v3 maintenance code, `store.OpenStore(path)` the database, then call `s.DowngradeV2(ctx)` and close the handle. The method atomically restores the legacy FK targets, rechecks ledger reconciliation and foreign keys, and only then commits version 2. The three normalized tables are dropped **after** no ledger references point to them.
3. Open with the old v2 binary. The v3 binary automatically upgrades on open, so do not restart it after downgrade unless re-upgrade is intended.

The method refuses to drop v3-only account/source metadata or changed/added category definitions. In that case keep the database/backup intact and reconcile that data before retrying. An upgrade failure needs no manual cleanup: SQLite rolls back the DDL/data/version changes together.
