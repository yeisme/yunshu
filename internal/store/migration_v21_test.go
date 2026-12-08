package store

import (
	"context"
	"path/filepath"
	"strings"
	"testing"
)

func TestV21FreshAndUpgrade(t *testing.T) {
	ctx := context.Background()
	for _, fixture := range []string{"fresh", "v20"} {
		t.Run(fixture, func(t *testing.T) {
			var original string
			legacyRow := `SELECT json_array(e.` + strings.ReplaceAll(entryColumns, ",", ",e.") + `,m.revision,m.source_refs) FROM ledger_entries e JOIN ledger_entry_metadata m USING(entry_id) WHERE e.entry_id='led_v1'`
			path := filepath.Join(t.TempDir(), "fresh.db")
			if fixture == "v20" {
				path = legacyDB(t, "2026-10-31T19:12:00Z", false)
				s, err := OpenMaintenance(path)
				if err != nil {
					t.Fatal(err)
				}
				for range 19 {
					if _, err := s.migrateOne(ctx); err != nil {
						t.Fatal(err)
					}
				}
				if v, err := readSchemaVersion(s.db); err != nil || v != 20 {
					t.Fatal(v, err)
				}
				checkCount(t, s, "SELECT count(*) FROM pragma_table_info('account') WHERE name='balance_mode'", 0)
				if err := s.db.QueryRow(legacyRow).Scan(&original); err != nil {
					t.Fatal(err)
				}
				s.Close()
			}
			for range 2 {
				s, err := OpenStore(path)
				if err != nil {
					t.Fatal(err)
				}
				if fixture == "fresh" {
					checkCount(t, s, "SELECT max(version) FROM schema_version", schemaVersion)
				} else {
					checkCount(t, s, "SELECT count(*) FROM schema_version WHERE version=21", 1)
				}
				checkCount(t, s, "SELECT count(*) FROM sqlite_schema WHERE name IN ('subscription_charge_links','idx_ledger_transfer_group','idx_ledger_account_date')", 3)
				if fixture == "v20" {
					var upgraded string
					if err := s.db.QueryRow(legacyRow).Scan(&upgraded); err != nil || upgraded != original {
						t.Fatalf("legacy projection changed: before=%s after=%s err=%v", original, upgraded, err)
					}
					checkCount(t, s, "SELECT count(*) FROM account WHERE account_id='acct_v1' AND opening_balance_minor IS NULL AND balance_mode='manual' AND include_in_net_worth=1", 1)
					checkCount(t, s, "SELECT count(*) FROM ledger_entries WHERE entry_id='led_v1' AND transfer_role IS NULL", 1)
					rejectsSQL(t, s.db, "UPDATE account SET statement_day=31")
					rejectsSQL(t, s.db, "UPDATE account SET balance_mode='bad'")
				}
				assertFKClean(t, s.db)
				s.Close()
			}
		})
	}
}
