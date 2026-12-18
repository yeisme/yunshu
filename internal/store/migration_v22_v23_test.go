package store

import (
	"context"
	"path/filepath"
	"testing"
)

func TestV22V23Upgrade(t *testing.T) {
	for _, legacy := range []bool{false, true} {
		path := filepath.Join(t.TempDir(), "fresh.db")
		if legacy {
			path = legacyDB(t, "2026-10-31T19:12:00Z", false)
			s, err := OpenMaintenance(path)
			if err != nil {
				t.Fatal(err)
			}
			for range 20 {
				if _, err := s.migrateOne(context.Background()); err != nil {
					t.Fatal(err)
				}
			}
			checkCount(t, s, "SELECT max(version) FROM schema_version", 21)
			checkCount(t, s, "SELECT count(*) FROM sqlite_schema WHERE name='investment_trade'", 0)
			s.Close()
		}
		for pass := range 2 {
			s, err := OpenStore(path)
			if err != nil {
				t.Fatal(err)
			}
			checkCount(t, s, "SELECT max(version) FROM schema_version", schemaVersion)
			checkCount(t, s, "SELECT count(*) FROM sqlite_schema WHERE name IN ('investment_instrument','investment_trade','investment_quote_snapshot','ledger_entry_splits','tags','ledger_entry_tags','idx_entry_splits_entry','idx_entry_tags_tag')", 8)
			checkCount(t, s, "SELECT count(*) FROM sqlite_schema WHERE name IN ('agent_provider_profiles','agent_sessions','agent_runs','agent_run_steps','agent_run_events','agent_artifacts','agent_memories')", 7)
			if legacy {
				checkCount(t, s, "SELECT amount_minor FROM ledger_entries WHERE entry_id='led_v1'", 8800)
				const instrument = "INSERT INTO investment_instrument(instrument_id,symbol,name,market,asset_class,currency,account_id) VALUES ('ins_test','123','test',?,'equity','CNY','acct_v1')"
				if pass == 0 {
					rejectsSQL(t, s.db, instrument, "bad")
					execSQL(t, s.db, instrument, "CN_A")
				}
				rejectsSQL(t, s.db, "INSERT INTO investment_trade(trade_id,instrument_id,trade_type,trade_date,quantity_decimal,amount_minor,currency,created_at) VALUES('trd_x','ins_test','bad','2026-01-01','1',100,'CNY','today')")
				for _, amount := range []int{0, -1} {
					rejectsSQL(t, s.db, "INSERT INTO investment_trade(trade_id,instrument_id,trade_type,trade_date,quantity_decimal,amount_minor,currency,created_at) VALUES('trd_x','ins_test','buy','2026-01-01','1',?,'CNY','today')", amount)
					rejectsSQL(t, s.db, "INSERT INTO ledger_entry_splits(split_id,entry_id,amount_minor) VALUES('spl_x','led_v1',?)", amount)
				}
			}
			assertFKClean(t, s.db)
			s.Close()
		}
	}
}
