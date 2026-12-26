package store

import (
	"context"
	"database/sql"
	_ "embed"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/egoist/mygo"
	"yunshu/internal/ledger"
	"yunshu/internal/model"
)

//go:embed schema.sql
var schemaSQL string

const schemaVersion = 24

//go:embed schema_v24.sql
var schemaV24 string

//go:embed migration_v24.sql
var migrationV24 string

//go:embed schema_v22.sql
var schemaV22 string

//go:embed migration_v22.sql
var migrationV22 string

//go:embed schema_v22_perf.sql
var schemaV22Perf string

//go:embed schema_v23.sql
var schemaV23 string

//go:embed migration_v23.sql
var migrationV23 string

//go:embed schema_v21.sql
var schemaV21 string

//go:embed migration_v21.sql
var migrationV21 string

//go:embed schema_v20.sql
var schemaV20 string

//go:embed migration_v20.sql
var migrationV20 string

//go:embed schema_v19.sql
var schemaV19 string

//go:embed migration_v19.sql
var migrationV19 string

//go:embed schema_v18.sql
var schemaV18 string

//go:embed migration_v18.sql
var migrationV18 string

//go:embed schema_v17.sql
var schemaV17 string

//go:embed migration_v17.sql
var migrationV17 string

//go:embed schema_v16.sql
var schemaV16 string

//go:embed migration_v16.sql
var migrationV16 string

//go:embed schema_v15.sql
var schemaV15 string

//go:embed migration_v15.sql
var migrationV15 string

//go:embed schema_v14.sql
var schemaV14 string

//go:embed migration_v14.sql
var migrationV14 string

//go:embed schema_v13.sql
var schemaV13 string

//go:embed migration_v13.sql
var migrationV13 string

//go:embed schema_v12.sql
var schemaV12 string

//go:embed migration_v12.sql
var migrationV12 string

//go:embed schema_v11.sql
var schemaV11 string

//go:embed migration_v11.sql
var migrationV11 string

//go:embed schema_v10.sql
var schemaV10 string

//go:embed migration_v10.sql
var migrationV10 string

//go:embed schema_v9.sql
var schemaV9 string

//go:embed migration_v9.sql
var migrationV9 string

//go:embed schema_v8.sql
var schemaV8 string

//go:embed migration_v8.sql
var migrationV8 string

//go:embed schema_v7.sql
var schemaV7 string

//go:embed migration_v7.sql
var migrationV7 string

//go:embed schema_v6.sql
var schemaV6 string

//go:embed migration_v6.sql
var migrationV6 string

//go:embed schema_v5.sql
var schemaV5 string

//go:embed migration_v5.sql
var migrationV5 string

//go:embed schema_v4.sql
var schemaV4 string

//go:embed migration_v4.sql
var migrationV4 string

//go:embed migration_v2.sql
var migrationV2Copy string

// AppName is the legacy web application name used by both executables.
const AppName = "Yunshu"

type Store struct {
	db              *sql.DB
	path            string
	mu              sync.Mutex
	now             func() time.Time
	backupRetention int
	closed          bool

	// Only connections used for CSV import track transaction size for WAL fairness.
	importPacing          atomic.Bool
	lastImportChanges     int64
	writeEpoch            uint64
	datasetVersion        snapshotVersion
	viewVersion           snapshotVersion
	viewDay               string
	viewCache             ReadCache
	datasetMerchantLabels map[string]string
	cachedFXCutoffMS      int64
	cachedDataset         *ledger.Dataset
}

func (s *Store) bumpWriteEpochLocked() {
	s.writeEpoch++
	s.cachedDataset = nil
	s.datasetMerchantLabels = nil
	s.viewCache = ReadCache{}
	if s.importPacing.Load() {
		s.yieldAfterBulkWriteLocked()
	}
}

func (s *Store) bumpWriteEpoch() {
	s.mu.Lock()
	s.bumpWriteEpochLocked()
	s.mu.Unlock()
}

// UserDBPath deliberately uses the legacy web app name for both executables.
func UserDBPath() (string, error) {
	if dir, err := mygo.App.Path(mygo.PathUserData); err == nil && strings.TrimSpace(dir) != "" {
		return filepath.Join(dir, "yunshu.db"), nil
	}
	dir, err := defaultMobileSafeUserConfigDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(dir, AppName, "yunshu.db"), nil
}

// UserConfigDir returns the platform-safe per-user application config directory.
func UserConfigDir() (string, error) {
	return defaultMobileSafeUserConfigDir()
}

// OpenStore("") uses MyGo's per-user application directory, never the repository.
func OpenStore(path string) (*Store, error) {
	if path == "" {
		var err error
		path, err = UserDBPath()
		if err != nil {
			return nil, err
		}
	}
	if path != ":memory:" {
		if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
			return nil, err
		}
	}
	dsn := ":memory:?_pragma=foreign_keys(1)&_pragma=busy_timeout(5000)&_pragma=temp_store(2)&_pragma=cache_size(-65536)&_txlock=immediate"
	if path != ":memory:" {
		var err error
		path, err = filepath.Abs(path)
		if err != nil {
			return nil, err
		}
		dsn = sqliteFileURI(path, "_pragma=foreign_keys(1)&_pragma=busy_timeout(5000)&_pragma=journal_mode(WAL)&_pragma=synchronous(1)&_pragma=temp_store(2)&_pragma=cache_size(-65536)&_pragma=mmap_size(268435456)&_txlock=immediate")
	}
	db, err := sql.Open(sqliteDriverName, dsn)
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(1)
	s := &Store{db: db, path: path, now: time.Now}
	if err = s.Migrate(context.Background()); err != nil {
		db.Close()
		return nil, err
	}
	return s, nil
}
func sqliteFileURI(path, query string) string {
	p := filepath.ToSlash(path)
	if !strings.HasPrefix(p, "/") {
		p = "/" + p
	}
	u := url.URL{Scheme: "file", Path: p, RawQuery: query}
	return u.String()
}

// OpenMaintenance opens an explicit existing database without upgrading or
// creating it, so backing up/rolling back an old schema is not itself a migration.
func OpenMaintenance(path string) (*Store, error) {
	if path == "" {
		return nil, fmt.Errorf("database path is required")
	}
	path, err := filepath.Abs(path)
	if err != nil {
		return nil, err
	}
	info, err := os.Lstat(path)
	if err != nil {
		return nil, err
	}
	if !info.Mode().IsRegular() {
		return nil, fmt.Errorf("not a regular database file: %s", path)
	}
	db, err := sql.Open(sqliteDriverName, sqliteFileURI(path, "mode=rw&_pragma=foreign_keys(1)&_pragma=busy_timeout(5000)&_txlock=immediate"))
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(1)
	return &Store{db: db, path: path, now: time.Now}, nil
}

// ErrCheckpointBusy is returned by strict WAL checkpointTruncate when another
// SQLite reader/writer still prevents truncating the WAL after retries.
var ErrCheckpointBusy = errors.New("wal checkpoint busy")

// checkpointTruncate flushes committed WAL frames back into the main database file
// and truncates the -wal sidecar. Callers must hold s.mu. When strict is true and
// SQLite reports busy != 0 after retries, ErrCheckpointBusy is returned.
func (s *Store) checkpointTruncate(ctx context.Context, strict bool) error {
	if s == nil || s.db == nil || s.path == ":memory:" {
		return nil
	}
	if ctx == nil {
		ctx = context.Background()
	}
	// Shorten busy_timeout temporarily so an active external reader/writer does
	// not stall Close/Backup/Restore for the full 5s timeout; restore in defer.
	_, _ = s.db.ExecContext(ctx, `PRAGMA busy_timeout(25)`)
	defer func() {
		_, _ = s.db.ExecContext(context.Background(), `PRAGMA busy_timeout(5000)`)
	}()

	const maxAttempts = 5
	lastBusy := 0
	for attempt := 1; attempt <= maxAttempts; attempt++ {
		var busy, logFrames, checkpointed int
		if err := s.db.QueryRowContext(ctx, `PRAGMA wal_checkpoint(TRUNCATE)`).Scan(&busy, &logFrames, &checkpointed); err != nil {
			if errors.Is(err, sql.ErrConnDone) || strings.Contains(err.Error(), "database is closed") {
				return nil
			}
			return err
		}
		lastBusy = busy
		if busy == 0 {
			return nil
		}
		if attempt < maxAttempts {
			timer := time.NewTimer(time.Duration(attempt) * 15 * time.Millisecond)
			select {
			case <-ctx.Done():
				timer.Stop()
				return ctx.Err()
			case <-timer.C:
			}
		}
	}
	if strict && lastBusy != 0 {
		return ErrCheckpointBusy
	}
	return nil
}

func (s *Store) Close() error {
	if s == nil {
		return nil
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.db == nil || s.closed {
		return nil
	}
	s.closed = true
	s.cachedDataset = nil
	s.datasetMerchantLabels = nil
	s.viewCache = ReadCache{}
	chkErr := s.checkpointTruncate(context.Background(), false)
	closeErr := s.db.Close()
	return errors.Join(chkErr, closeErr)
}
func (s *Store) Migrate(ctx context.Context) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	upgraded := false
	for {
		done, err := s.migrateOne(ctx)
		if err != nil {
			return err
		}
		if done {
			if err := ensurePerformanceIndexes(ctx, s.db); err != nil {
				return fmt.Errorf("install performance indexes: %w", err)
			}
			// Do not touch retained recovery points on a no-op startup.
			if upgraded && s.path != ":memory:" {
				if err := pruneBackups(s.migrationBackupDir(), max(s.retention(), schemaVersion)); err != nil && !os.IsNotExist(err) {
					return fmt.Errorf("schema is current; migration backup rotation failed: %w", err)
				}
			}
			_, err := s.expireDrafts(ctx)
			return err
		}
		upgraded = true
	}
}
func readSchemaVersion(q queryer) (int, error) {
	var version int
	err := q.QueryRow(`SELECT COALESCE(MAX(version),0) FROM schema_version`).Scan(&version)
	return version, err
}

func (s *Store) CountEntries() (int, error) {
	var n int
	err := s.db.QueryRow(`SELECT COUNT(*) FROM ledger_entries`).Scan(&n)
	return n, err
}

// CountEntriesByStatus is a read-only diagnostic used by integration checks and
// does not expose the SQLite handle to application bindings.
func (s *Store) CountEntriesByStatus(status string) (int, error) {
	var n int
	err := s.db.QueryRow(`SELECT COUNT(*) FROM ledger_entries WHERE status=?`, status).Scan(&n)
	return n, err
}

func (s *Store) AuditEventCount(action string) (int, error) {
	var n int
	err := s.db.QueryRow(`SELECT COUNT(*) FROM audit_events WHERE action=?`, action).Scan(&n)
	return n, err
}
func validCurrency(s string) bool {
	return len(s) == 3 && s[0] >= 'A' && s[0] <= 'Z' && s[1] >= 'A' && s[1] <= 'Z' && s[2] >= 'A' && s[2] <= 'Z'
}
func nullable(v *string) any {
	if v == nil {
		return nil
	}
	return *v
}

const entryColumns = `entry_id,occurred_at,business_date,amount_minor,currency,direction,account_id,category_id,merchant_name,note,status,pending_reason,confirmed_at,excluded_reason,dedupe_key,import_batch_id,lineage_id,external_ref,source_id,match_fingerprint,occurred_at_epoch_ms`

const entrySelectColumns = `e.entry_id,e.occurred_at,e.business_date,e.amount_minor,e.currency,e.direction,e.account_id,e.category_id,e.merchant_name,e.note,e.status,e.pending_reason,e.confirmed_at,e.excluded_reason,e.dedupe_key,e.import_batch_id,e.lineage_id,e.external_ref,e.source_id,e.match_fingerprint,e.occurred_at_epoch_ms`

// normalizeEntry derives the business date server-side; a client cannot override it.
func normalizeEntry(e model.LedgerEntry) (model.LedgerEntry, error) {
	t, err := time.Parse(time.RFC3339, e.OccurredAt)
	if err != nil {
		return e, fmt.Errorf("occurred_at: %w", err)
	}
	e.BusinessDate = t.In(model.Shanghai).Format(time.DateOnly)
	e.OccurredAtEpochMS = t.UnixMilli()
	e.MatchFingerprint = matchFingerprint(e)
	if !strings.HasPrefix(e.EntryID, "led_") || e.AmountMinor < 0 || !validCurrency(e.Currency) || e.AccountID == "" || e.LineageID == "" || e.DedupeKey == "" {
		return e, fmt.Errorf("invalid ledger entry %s", e.EntryID)
	}
	if e.ConfirmedAt != nil {
		if _, err := time.Parse(time.RFC3339, *e.ConfirmedAt); err != nil {
			return e, fmt.Errorf("confirmed_at: %w", err)
		}
	}
	return e, nil
}
func insertEntry(tx *sql.Tx, e model.LedgerEntry) (bool, error) {
	e, err := normalizeEntry(e)
	if err != nil {
		return false, err
	}
	if err := tx.QueryRow(`SELECT source_id FROM lineage_records WHERE lineage_id=?`, e.LineageID).Scan(&e.SourceID); err != nil {
		return false, err
	}
	return insertNormalizedEntry(tx, e, nil, nil)
}

const insertEntrySQL = `INSERT INTO ledger_entries (` + entryColumns + `) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(entry_id) DO NOTHING`
const insertEntryMetadataSQL = `INSERT INTO ledger_entry_metadata(entry_id,revision,source_refs) VALUES(?,?,?)`

// The caller has validated the entry and resolved its immutable lineage source.
func insertNormalizedEntry(tx *sql.Tx, e model.LedgerEntry, insert, metadata *sql.Stmt) (bool, error) {
	if e.ExternalRef != nil {
		var fingerprint string
		err := tx.QueryRow(`SELECT match_fingerprint FROM ledger_entries WHERE source_id=? AND external_ref=?`, e.SourceID, *e.ExternalRef).Scan(&fingerprint)
		if err == nil {
			if fingerprint == e.MatchFingerprint {
				return false, nil
			}
			return false, fmt.Errorf("external_ref already exists in this source with different transaction data")
		}
		if err != sql.ErrNoRows {
			return false, err
		}
	}
	if e.CategoryID != nil {
		var known bool
		if err := tx.QueryRow(`SELECT EXISTS(SELECT 1 FROM category WHERE category_id=?)`, *e.CategoryID).Scan(&known); err != nil {
			return false, err
		}
		if !known {
			e.CategoryID = nil
		}
	}
	execEntry := func(args ...any) (sql.Result, error) { return tx.Exec(insertEntrySQL, args...) }
	if insert != nil {
		execEntry = insert.Exec
	}
	result, err := execEntry(e.EntryID, e.OccurredAt, e.BusinessDate, e.AmountMinor, e.Currency, e.Direction, e.AccountID, nullable(e.CategoryID), nullable(e.MerchantName), nullable(e.Note), e.Status, nullable(e.PendingReason), nullable(e.ConfirmedAt), nullable(e.ExcludedReason), e.DedupeKey, nullable(e.ImportBatchID), e.LineageID, nullable(e.ExternalRef), e.SourceID, e.MatchFingerprint, e.OccurredAtEpochMS)
	if err != nil {
		return false, err
	}
	n, err := result.RowsAffected()
	if err != nil || n == 0 {
		return false, err
	}
	refs, err := json.Marshal(e.SourceRefs)
	if err != nil {
		return false, err
	}
	if e.Revision <= 0 {
		e.Revision = 1
	}
	execMetadata := func(args ...any) (sql.Result, error) { return tx.Exec(insertEntryMetadataSQL, args...) }
	if metadata != nil {
		execMetadata = metadata.Exec
	}
	_, err = execMetadata(e.EntryID, e.Revision, string(refs))
	return true, err
}
func (s *Store) InsertEntry(e model.LedgerEntry) (bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	tx, err := s.db.Begin()
	if err != nil {
		return false, err
	}
	defer tx.Rollback()
	added, err := insertEntry(tx, e)
	if err != nil {
		return false, err
	}
	if added && e.Status == "pending" {
		if err := enqueueReview(tx, "", e, nowText(s.now())); err != nil {
			return false, err
		}
	}
	if err := tx.Commit(); err != nil {
		return false, err
	}
	s.bumpWriteEpochLocked()
	return added, nil
}

type queryer interface {
	Query(string, ...any) (*sql.Rows, error)
	QueryRow(string, ...any) *sql.Row
}

// settlementColumns are the active entry_settlement projection appended to every entries() row.
const settlementColumns = `s.settlement_currency,s.settlement_amount_minor,s.settlement_mode,s.settlement_date,s.effective_rate_num,s.effective_rate_den,s.fx_snapshot_id,s.rate_ref`

// activeSettlementJoin attaches at most one active settlement per entry in the same statement
// (no N+1). The correlated pick keeps the join one-to-one even if legacy data has several actives.
func activeSettlementJoin(entryIDExpr string) string {
	return ` LEFT JOIN entry_settlement s ON s.settlement_id=(SELECT x.settlement_id FROM entry_settlement x WHERE x.entry_id=` + entryIDExpr + ` AND x.superseded_at IS NULL ORDER BY x.created_at DESC,x.rowid DESC LIMIT 1)`
}

func hasSettlementTable(q queryer) bool {
	var ok bool
	if err := q.QueryRow(`SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE type='table' AND name='entry_settlement')`).Scan(&ok); err != nil {
		return false
	}
	return ok
}

func entries(q queryer, normalized bool) ([]model.LedgerEntry, error) {
	return readEntries(q, normalized, nil)
}

func readEntries(q queryer, normalized bool, rawLabels map[string]string) ([]model.LedgerEntry, error) {
	settled := hasSettlementTable(q)
	cols := `NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL`
	join := ``
	if settled {
		cols = settlementColumns
	}
	query := `SELECT ` + entrySelectColumns + `,m.revision,m.source_refs,` + cols + ` FROM ledger_entries e LEFT JOIN ledger_entry_metadata m ON m.entry_id=e.entry_id`
	if settled {
		join = activeSettlementJoin(`e.entry_id`)
	}
	query += join + ` ORDER BY e.occurred_at_epoch_ms,e.entry_id`
	if normalized {
		query = `SELECT entry.*,m.revision,m.source_refs,` + cols + ` FROM (` + normalizedEntriesSQL + `) entry LEFT JOIN ledger_entry_metadata m ON m.entry_id=entry.entry_id`
		if settled {
			query += activeSettlementJoin(`entry.entry_id`)
		}
		query += ` ORDER BY entry.occurred_at_epoch_ms,entry.entry_id`
	}
	rows, err := q.Query(query)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []model.LedgerEntry{}
	for rows.Next() {
		var e model.LedgerEntry
		var a, b, c, d, f, g, h, i sql.NullString
		var revision sql.NullInt64
		var sourceRefs sql.NullString
		var sCur, sMode, sDate, sSnap, sRef sql.NullString
		var sAmount, sNum, sDen sql.NullInt64
		if err := rows.Scan(&e.EntryID, &e.OccurredAt, &e.BusinessDate, &e.AmountMinor, &e.Currency, &e.Direction, &e.AccountID, &a, &b, &c, &e.Status, &d, &f, &g, &e.DedupeKey, &h, &e.LineageID, &i, &e.SourceID, &e.MatchFingerprint, &e.OccurredAtEpochMS, &revision, &sourceRefs,
			&sCur, &sAmount, &sMode, &sDate, &sNum, &sDen, &sSnap, &sRef); err != nil {
			return nil, err
		}
		if !revision.Valid || !sourceRefs.Valid {
			return nil, fmt.Errorf("ledger entry %s missing metadata", e.EntryID)
		}
		e.Revision = int(revision.Int64)
		if err := json.Unmarshal([]byte(sourceRefs.String), &e.SourceRefs); err != nil {
			return nil, err
		}
		for _, p := range []struct {
			dst **string
			v   sql.NullString
		}{{&e.CategoryID, a}, {&e.MerchantName, b}, {&e.Note, c}, {&e.PendingReason, d}, {&e.ConfirmedAt, f}, {&e.ExcludedReason, g}, {&e.ImportBatchID, h}, {&e.ExternalRef, i},
			{&e.SettlementCurrency, sCur}, {&e.SettlementMode, sMode}, {&e.SettlementDate, sDate}, {&e.FXSnapshotID, sSnap}, {&e.SettlementRateRef, sRef}} {
			if p.v.Valid {
				v := p.v.String
				*p.dst = &v
			}
		}
		for _, p := range []struct {
			dst **int64
			v   sql.NullInt64
		}{{&e.SettlementAmountMinor, sAmount}, {&e.EffectiveRateNum, sNum}, {&e.EffectiveRateDen, sDen}} {
			if p.v.Valid {
				v := p.v.Int64
				*p.dst = &v
			}
		}
		rawMerchant := e.MerchantName
		e.MerchantName = canonicalMerchant(rawMerchant)
		if rawLabels != nil && rawMerchant != nil && *rawMerchant != *e.MerchantName {
			rawLabels[e.EntryID] = *rawMerchant
		}
		out = append(out, e)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	if len(out) > 0 {
		var hasAttachmentLink int
		err := q.QueryRow(`SELECT 1 FROM sqlite_master WHERE type='table' AND name='attachment_link'`).Scan(&hasAttachmentLink)
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return nil, err
		}
		if err == nil {
			cRows, err := q.Query(`SELECT entity_id, COUNT(*) FROM attachment_link WHERE entity_type = 'entry' AND removed_at IS NULL GROUP BY entity_id`)
			if err != nil {
				return nil, err
			}
			defer cRows.Close()
			counts := make(map[string]int)
			for cRows.Next() {
				var id string
				var cnt int
				if err := cRows.Scan(&id, &cnt); err != nil {
					return nil, err
				}
				counts[id] = cnt
			}
			if err := cRows.Err(); err != nil {
				return nil, err
			}
			for idx := range out {
				out[idx].AttachmentCount = counts[out[idx].EntryID]
			}
		}
	}
	return out, nil
}
func (s *Store) Entries() ([]model.LedgerEntry, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	tx, err := s.db.BeginTx(context.Background(), &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	v, err := readSchemaVersion(tx)
	if err != nil {
		return nil, err
	}
	rows, err := entries(tx, v >= 3)
	if err != nil {
		return nil, err
	}
	return rows, tx.Commit()
}
func sources(q queryer, normalized bool) ([]model.Source, error) {
	query := legacySourcesSQL
	if normalized {
		query = normalizedSourcesSQL
	}
	rows, err := q.Query(query)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []model.Source{}
	for rows.Next() {
		var x model.Source
		var a, b, c sql.NullString
		if err := rows.Scan(&x.SourceID, &x.Name, &x.SourceType, &a, &b, &c, &x.Status); err != nil {
			return nil, err
		}
		if a.Valid {
			x.LastSuccessAt = &a.String
		}
		if b.Valid {
			x.CoverageStart = &b.String
		}
		if c.Valid {
			x.CoverageEnd = &c.String
		}
		out = append(out, x)
	}
	return out, rows.Err()
}
func accounts(q queryer, normalized bool) (map[string]model.Account, error) {
	query := legacyAccountsSQL
	if normalized {
		query = normalizedAccountsSQL
	}
	rows, err := q.Query(query)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string]model.Account{}
	for rows.Next() {
		var a model.Account
		var b, c sql.NullString
		if err := rows.Scan(&a.AccountID, &a.Name, &a.AccountType, &b, &a.Currency, &a.Status, &c); err != nil {
			return nil, err
		}
		if b.Valid {
			a.Institution = &b.String
		}
		if c.Valid {
			a.SourceID = &c.String
		}
		out[a.AccountID] = a
	}
	return out, rows.Err()
}

const readCacheLimit = 32

// ReadCache belongs to one Store, database snapshot and business day. Values must
// be immutable. It is only accessible during the WithCachedReadTx callback.
// A fixed-size FIFO bounds memory when a client cycles through filters.
type ReadCache struct {
	dataset           *ledger.Dataset
	rawMerchantLabels map[string]string
	values            map[string]any
	keys              [readCacheLimit]string
	next              int
}

// Dataset returns a previously loaded, immutable snapshot only when its version
// matches this transaction. Merchant aliases in Dataset are for display; the
// second result restores original labels for views that group by stored text.
func (c *ReadCache) Dataset() (*ledger.Dataset, map[string]string) {
	return c.dataset, c.rawMerchantLabels
}

func (c *ReadCache) Get(key string) any { return c.values[key] }
func (c *ReadCache) Put(key string, value any) {
	if c.values == nil {
		c.values = make(map[string]any)
	}
	if _, exists := c.values[key]; !exists {
		delete(c.values, c.keys[c.next])
		c.keys[c.next] = key
		c.next = (c.next + 1) % len(c.keys)
	}
	c.values[key] = value
}

type snapshotVersion struct {
	dataVersion, totalChanges int64
	writeEpoch                uint64
}

func (s *Store) snapshotVersion(ctx context.Context, tx *sql.Tx) (snapshotVersion, error) {
	v := snapshotVersion{writeEpoch: s.writeEpoch}
	err := tx.QueryRowContext(ctx, "SELECT data_version,total_changes() FROM pragma_data_version").Scan(&v.dataVersion, &v.totalChanges)
	return v, err
}

// WithCachedReadTx validates freshness on the same connection and transaction
// that reads the rows. The store mutex protects cache lookup and publication.
func (s *Store) WithCachedReadTx(ctx context.Context, day string, fn func(*sql.Tx, *ReadCache) error) error {
	return s.WithReadTx(ctx, func(tx *sql.Tx) error {
		v, err := s.snapshotVersion(ctx, tx)
		if err != nil {
			return err
		}
		if s.viewVersion != v || s.viewDay != day {
			s.viewCache = ReadCache{}
			s.viewVersion = v
			s.viewDay = day
		}
		if s.datasetVersion == v {
			s.viewCache.dataset = s.cachedDataset
			s.viewCache.rawMerchantLabels = s.datasetMerchantLabels
		}
		return fn(tx, &s.viewCache)
	})
}

// Dataset reads entries, sources and accounts in one SQLite snapshot.
// Returned *ledger.Dataset snapshots are immutable; callers must treat them as read-only.
// A different cutoff can reuse the same immutable rows, with its own FX rates.
func (s *Store) Dataset(asOf time.Time) (*ledger.Dataset, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	ctx := context.Background()
	tx, err := s.db.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	version, err := s.snapshotVersion(ctx, tx)
	if err != nil {
		return nil, err
	}
	sh := asOf.In(model.Shanghai)
	endOfDayMS := time.Date(sh.Year(), sh.Month(), sh.Day(), 23, 59, 59, 999999999, model.Shanghai).UnixMilli()
	if s.cachedDataset != nil && s.datasetVersion == version {
		ds := s.cachedDataset
		if !ds.AsOf().Equal(sh) {
			ds = ds.WithAsOf(sh)
		}
		// Changing months only changes the reporting window and the valid
		// rates. Set rates on the new view, never on a snapshot in use.
		if s.cachedFXCutoffMS != endOfDayMS {
			rates, err := loadCNYFallbackRates(tx, endOfDayMS)
			if err != nil {
				return nil, err
			}
			ds.SetFXFallbackRates(rates)
		}
		if err := tx.Commit(); err != nil {
			return nil, err
		}
		s.cachedDataset = ds
		s.cachedFXCutoffMS = endOfDayMS
		return ds, nil
	}
	v, err := readSchemaVersion(tx)
	if err != nil {
		return nil, err
	}
	rawLabels := make(map[string]string)
	es, err := readEntries(tx, v >= 3, rawLabels)
	if err != nil {
		return nil, err
	}
	ss, err := sources(tx, v >= 3)
	if err != nil {
		return nil, err
	}
	as, err := accounts(tx, v >= 3)
	if err != nil {
		return nil, err
	}
	var cats []model.Category
	if v >= 3 {
		cats, err = listCategoryNamesTx(ctx, tx, false)
		if err != nil {
			return nil, err
		}
	}
	fxRates, err := loadCNYFallbackRates(tx, endOfDayMS)
	if err != nil {
		return nil, err
	}
	if err = tx.Commit(); err != nil {
		return nil, err
	}
	ds, err := ledger.NewSnapshotFromSeed(model.LedgerSeed{At: sh, Entries: es, Sources: ss, Accounts: as, Categories: cats})
	if err != nil {
		return nil, err
	}
	ds.SetFXFallbackRates(fxRates)
	s.datasetVersion = version
	s.cachedFXCutoffMS = endOfDayMS
	s.datasetMerchantLabels = rawLabels
	s.cachedDataset = ds
	return ds, nil
}

// Seed is opt-in only (--seed-demo); the four historical bills are never a default dataset.
func (s *Store) Seed(d model.LedgerSeed) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	for _, a := range d.Accounts {
		if _, err = tx.Exec(`INSERT INTO ledger_accounts(account_id,name,account_type,institution,currency,status,source_id) VALUES(?,?,?,?,?,?,?) ON CONFLICT DO NOTHING`, a.AccountID, a.Name, a.AccountType, nullable(a.Institution), a.Currency, a.Status, nullable(a.SourceID)); err != nil {
			return err
		}
	}
	for _, c := range d.Categories {
		if _, err = tx.Exec(`INSERT INTO ledger_categories VALUES(?) ON CONFLICT DO NOTHING`, c.CategoryID); err != nil {
			return err
		}
	}
	for _, src := range d.Sources {
		if _, err = tx.Exec(`INSERT INTO ledger_sources VALUES(?,?,?,?,?,?,?) ON CONFLICT DO NOTHING`, src.SourceID, src.Name, src.SourceType, nullable(src.LastSuccessAt), nullable(src.CoverageStart), nullable(src.CoverageEnd), src.Status); err != nil {
			return err
		}
	}
	for _, e := range d.Entries {
		source := e.SourceRefs[0]
		if _, err = tx.Exec(`INSERT INTO import_batches VALUES(?,?,?,'applied',1,1,0,0,?,?) ON CONFLICT DO NOTHING`, *e.ImportBatchID, source, "seed", d.At.Format(time.RFC3339), d.At.Format(time.RFC3339)); err != nil {
			return err
		}
		raw, _ := json.Marshal(e)
		if _, err = tx.Exec(`INSERT INTO lineage_records(lineage_id,source_id,content_hash,locator,raw_label,imported_at,raw_row) VALUES(?,?,?,?,?,?,?) ON CONFLICT DO NOTHING`, e.LineageID, source, "seed", e.EntryID, nullable(e.MerchantName), d.At.Format(time.RFC3339), string(raw)); err != nil {
			return err
		}
		added, err := insertEntry(tx, e)
		if err != nil {
			return err
		}
		if added && e.Status == "pending" {
			if err = enqueueReview(tx, "", e, nowText(d.At)); err != nil {
				return err
			}
		}
	}
	if err = tx.Commit(); err != nil {
		return err
	}
	s.bumpWriteEpochLocked()
	return nil
}
