package app

import (
	"context"
	"database/sql"
	"strings"
	"testing"
	"time"
	"yunshu/internal/store"
	"yunshu/internal/testfixture"
)

func TestSplitsTagsAndIndexedPage(t *testing.T) {
	st, err := store.OpenStore(":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	demo := testfixture.Ledger()
	if err := st.Seed(demo.SeedData()); err != nil {
		t.Fatal(err)
	}
	a := New(st, WithClock(demo.AsOf))
	ctx := context.Background()
	var id, second, category string
	var amt int64
	err = st.WithTx(ctx, func(tx *sql.Tx) error {
		if err := tx.QueryRow("SELECT entry_id,amount_minor,category_id FROM ledger_entries WHERE category_id IS NOT NULL AND amount_minor>=10 LIMIT 1").Scan(&id, &amt, &category); err != nil {
			return err
		}
		if err := tx.QueryRow("SELECT entry_id FROM ledger_entries WHERE entry_id<>? LIMIT 1", id).Scan(&second); err != nil {
			return err
		}
		_, err := tx.Exec(`WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<50000)
 INSERT INTO ledger_entries(entry_id,occurred_at,business_date,amount_minor,currency,direction,account_id,status,confirmed_at,dedupe_key,lineage_id,source_id,match_fingerprint,occurred_at_epoch_ms)
 SELECT 'led_perf_'||i,e.occurred_at,e.business_date,10,'CNY','expense',e.account_id,'confirmed',e.occurred_at,'perf_'||i,e.lineage_id,e.source_id,'perf_'||i,e.occurred_at_epoch_ms FROM n CROSS JOIN ledger_entries e WHERE e.entry_id=?`, id)
		if err != nil {
			return err
		}
		_, err = tx.Exec("INSERT INTO ledger_entry_metadata(entry_id,revision,source_refs) SELECT entry_id,1,'[]' FROM ledger_entries WHERE entry_id LIKE 'led_perf_%'")
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	cp := "同事"
	req := EntrySplitsSaveRequest{IdempotencyKey: "split", Splits: []EntrySplitInput{{CategoryID: &category, AmountMinor: amt - 3}, {AmountMinor: 3, IsAAReceivable: true, Counterparty: &cp}}}
	got, err := a.SaveEntrySplits(ctx, id, req)
	if err != nil || len(got.Splits) != 2 || got.AuditID == "" {
		t.Fatal(got, err)
	}
	req.IdempotencyKey = "invalid"
	req.Splits[0].AmountMinor++
	if _, err = a.SaveEntrySplits(ctx, id, req); ErrorCode(err) != CodeInvalidArgument {
		t.Fatal(err)
	}
	old, err := a.ListEntrySplits(ctx, id)
	if err != nil || len(old) != 2 || *old[1].Counterparty != cp || !old[1].IsAAReceivable {
		t.Fatal(old, err)
	}
	tag, err := a.UpsertTag(ctx, TagUpsertRequest{IdempotencyKey: "tag", Name: "出差"})
	if err != nil {
		t.Fatal(err)
	}
	again, err := a.UpsertTag(ctx, TagUpsertRequest{IdempotencyKey: "tag2", Name: "出差"})
	if err != nil || again.TagID != tag.TagID {
		t.Fatal(again, err)
	}
	for _, entry := range []string{id, second} {
		_, err = a.SetEntryTags(ctx, entry, []string{tag.TagID, tag.TagID}, "attach-"+entry)
		if err != nil {
			t.Fatal(err)
		}
	}
	q := LedgerPageQuery{TagIDs: []string{tag.TagID}, PageSize: 1, AsOf: "2099-01-01T00:00:00Z"}
	seen := map[string]bool{}
	for {
		p, err := a.QueryEntriesPage(ctx, q)
		if err != nil || p.Total != 2 || len(p.Rows) != 1 {
			t.Fatal(p, err)
		}
		r := p.Rows[0]
		if len(r.Tags) != 1 || r.Tags[0].TagID != tag.TagID || seen[r.EntryID] || r.EntryID == id && r.SplitCount != 2 {
			t.Fatal(r)
		}
		seen[r.EntryID] = true
		if p.NextCursor == nil {
			break
		}
		q.Cursor = *p.NextCursor
	}
	q.Cursor = ""
	v, err := newLedgerView(q, time.Now())
	if err != nil {
		t.Fatal(err)
	}
	v.addCutoff()
	err = st.WithReadTx(ctx, func(tx *sql.Tx) error {
		rows, err := tx.Query("EXPLAIN QUERY PLAN SELECT e.entry_id"+v.from(joinAccount|joinCategory|joinSettlement)+" JOIN ledger_entry_metadata m ON m.entry_id=e.entry_id"+v.where()+" ORDER BY "+ledgerEpoch+" DESC LIMIT 2", v.args...)
		if err != nil {
			return err
		}
		defer rows.Close()
		var plan []string
		for rows.Next() {
			var x, y, z int
			var detail string
			if err := rows.Scan(&x, &y, &z, &detail); err != nil {
				return err
			}
			plan = append(plan, detail)
		}
		s := strings.Join(plan, "\n")
		if !strings.Contains(s, "SEARCH et USING COVERING INDEX idx_entry_tags_tag") || strings.Contains(s, "SCAN e ") || strings.Contains(s, "SCAN m ") || !strings.Contains(s, "SEARCH e USING INTEGER PRIMARY KEY") {
			t.Fatalf("tag plan:\n%s", s)
		}
		return rows.Err()
	})
	if err != nil {
		t.Fatal(err)
	}
}
