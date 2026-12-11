//go:build ios || android

package store

/*
#cgo ios LDFLAGS: -lsqlite3
#cgo android LDFLAGS: -lsqlite3
#include <sqlite3.h>
#include <stdlib.h>

static int yunshu_bind_text(sqlite3_stmt *stmt, int idx, const char *val, int n) {
    return sqlite3_bind_text(stmt, idx, val, n, SQLITE_TRANSIENT);
}

static int yunshu_bind_blob(sqlite3_stmt *stmt, int idx, const void *val, int n) {
    return sqlite3_bind_blob(stmt, idx, val, n, SQLITE_TRANSIENT);
}
*/
import "C"

import (
	"context"
	"database/sql"
	"database/sql/driver"
	"errors"
	"fmt"
	"io"
	"net/url"
	"strings"
	"sync"
	"time"
	"unsafe"

	"github.com/egoist/mygo"
)

const sqliteDriverName = "sqlite"

func init() {
	sql.Register(sqliteDriverName, &mobileSQLiteDriver{})
}

func defaultMobileSafeUserConfigDir() (string, error) {
	return mygo.App.Path(mygo.PathUserData)
}

func installSnapshot(source, dest string) error {
	srcURI := sqliteFileURI(source, "mode=ro&immutable=1")
	dstURI := sqliteFileURI(dest, "mode=rw")

	cSrc := C.CString(srcURI)
	defer C.free(unsafe.Pointer(cSrc))
	var srcDB *C.sqlite3
	if rc := C.sqlite3_open_v2(cSrc, &srcDB, C.SQLITE_OPEN_READONLY|C.SQLITE_OPEN_URI, nil); rc != C.SQLITE_OK {
		if srcDB != nil {
			errMsg := C.GoString(C.sqlite3_errmsg(srcDB))
			C.sqlite3_close(srcDB)
			return fmt.Errorf("mobile sqlite open source: %s", errMsg)
		}
		return fmt.Errorf("mobile sqlite open source: code %d", int(rc))
	}
	defer C.sqlite3_close(srcDB)

	cDst := C.CString(dstURI)
	defer C.free(unsafe.Pointer(cDst))
	var dstDB *C.sqlite3
	if rc := C.sqlite3_open_v2(cDst, &dstDB, C.SQLITE_OPEN_READWRITE|C.SQLITE_OPEN_CREATE|C.SQLITE_OPEN_URI, nil); rc != C.SQLITE_OK {
		if dstDB != nil {
			errMsg := C.GoString(C.sqlite3_errmsg(dstDB))
			C.sqlite3_close(dstDB)
			return fmt.Errorf("mobile sqlite open dest: %s", errMsg)
		}
		return fmt.Errorf("mobile sqlite open dest: code %d", int(rc))
	}
	defer C.sqlite3_close(dstDB)

	_ = mobileExecRaw(dstDB, "PRAGMA busy_timeout(5000); PRAGMA synchronous(FULL);")

	cMain := C.CString("main")
	defer C.free(unsafe.Pointer(cMain))
	backup := C.sqlite3_backup_init(dstDB, cMain, srcDB, cMain)
	if backup == nil {
		return fmt.Errorf("mobile sqlite backup_init: %s", C.GoString(C.sqlite3_errmsg(dstDB)))
	}
	stepRC := C.sqlite3_backup_step(backup, -1)
	finRC := C.sqlite3_backup_finish(backup)
	if stepRC != C.SQLITE_DONE {
		return fmt.Errorf("mobile sqlite backup_step: code %d (%s)", int(stepRC), C.GoString(C.sqlite3_errmsg(dstDB)))
	}
	if finRC != C.SQLITE_OK {
		return fmt.Errorf("mobile sqlite backup_finish: code %d (%s)", int(finRC), C.GoString(C.sqlite3_errmsg(dstDB)))
	}
	return nil
}

func mobileExecRaw(db *C.sqlite3, sqlText string) error {
	cSQL := C.CString(sqlText)
	defer C.free(unsafe.Pointer(cSQL))
	var errMsg *C.char
	rc := C.sqlite3_exec(db, cSQL, nil, nil, &errMsg)
	if rc != C.SQLITE_OK {
		msg := ""
		if errMsg != nil {
			msg = C.GoString(errMsg)
			C.sqlite3_free(unsafe.Pointer(errMsg))
		}
		return fmt.Errorf("sqlite3 error (%d): %s", int(rc), msg)
	}
	return nil
}

type mobileSQLiteDriver struct{}

func (d *mobileSQLiteDriver) Open(dsn string) (driver.Conn, error) {
	return openMobileSQLiteConn(dsn)
}

func (d *mobileSQLiteDriver) OpenConnector(dsn string) (driver.Connector, error) {
	return &mobileSQLiteConnector{dsn: dsn, drv: d}, nil
}

type mobileSQLiteConnector struct {
	dsn string
	drv *mobileSQLiteDriver
}

func (c *mobileSQLiteConnector) Connect(ctx context.Context) (driver.Conn, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	return openMobileSQLiteConn(c.dsn)
}

func (c *mobileSQLiteConnector) Driver() driver.Driver {
	return c.drv
}

type parsedMobileDSN struct {
	openTarget string
	flags      C.int
	pragmas    []string
	txLock     string
}

func parseMobileDSN(dsn string) parsedMobileDSN {
	res := parsedMobileDSN{
		openTarget: dsn,
		flags:      C.SQLITE_OPEN_READWRITE | C.SQLITE_OPEN_CREATE | C.SQLITE_OPEN_FULLMUTEX | C.SQLITE_OPEN_URI,
	}
	if dsn == ":memory:" || strings.HasPrefix(dsn, ":memory:?") {
		_, rawQuery, hasQuery := strings.Cut(dsn, "?")
		res.openTarget = ":memory:"
		if hasQuery {
			applyMobileDSNQuery(&res, rawQuery)
		}
		return res
	}
	if u, err := url.Parse(dsn); err == nil && (u.Scheme == "file" || u.RawQuery != "") {
		q := u.Query()
		applyMobileDSNQuery(&res, u.RawQuery)
		// Strip driver-only query parameters before handing URI to sqlite3_open_v2.
		q.Del("_pragma")
		q.Del("_txlock")
		if q.Get("mode") == "ro" {
			res.flags = C.SQLITE_OPEN_READONLY | C.SQLITE_OPEN_FULLMUTEX | C.SQLITE_OPEN_URI
		}
		u.RawQuery = q.Encode()
		res.openTarget = u.String()
	}
	return res
}

func applyMobileDSNQuery(res *parsedMobileDSN, rawQuery string) {
	vals, err := url.ParseQuery(rawQuery)
	if err != nil {
		return
	}
	for _, p := range vals["_pragma"] {
		p = strings.TrimSpace(p)
		if p != "" {
			res.pragmas = append(res.pragmas, p)
		}
	}
	if lock := strings.TrimSpace(vals.Get("_txlock")); lock != "" {
		res.txLock = strings.ToLower(lock)
	}
}

func openMobileSQLiteConn(dsn string) (*mobileSQLiteConn, error) {
	parsed := parseMobileDSN(dsn)
	cTarget := C.CString(parsed.openTarget)
	defer C.free(unsafe.Pointer(cTarget))

	var db *C.sqlite3
	rc := C.sqlite3_open_v2(cTarget, &db, parsed.flags, nil)
	if rc != C.SQLITE_OK {
		errMsg := fmt.Sprintf("sqlite3_open_v2 failed (%d)", int(rc))
		if db != nil {
			errMsg = C.GoString(C.sqlite3_errmsg(db))
			C.sqlite3_close(db)
		}
		return nil, errors.New(errMsg)
	}

	// Enable extended result codes and baseline busy timeout.
	C.sqlite3_extended_result_codes(db, 1)
	C.sqlite3_busy_timeout(db, 5000)

	// Apply requested pragmas (WAL, foreign_keys, busy_timeout, etc.).
	for _, p := range parsed.pragmas {
		stmt := "PRAGMA " + p
		if err := mobileExecRaw(db, stmt); err != nil {
			C.sqlite3_close(db)
			return nil, fmt.Errorf("apply %s: %w", stmt, err)
		}
	}

	return &mobileSQLiteConn{
		db:     db,
		txLock: parsed.txLock,
	}, nil
}

type mobileSQLiteConn struct {
	mu     sync.Mutex
	db     *C.sqlite3
	txLock string
	closed bool
}

func (c *mobileSQLiteConn) Ping(ctx context.Context) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.closed || c.db == nil {
		return driver.ErrBadConn
	}
	return mobileExecRaw(c.db, "SELECT 1")
}

func (c *mobileSQLiteConn) Prepare(query string) (driver.Stmt, error) {
	return c.PrepareContext(context.Background(), query)
}

func (c *mobileSQLiteConn) PrepareContext(ctx context.Context, query string) (driver.Stmt, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.closed || c.db == nil {
		return nil, driver.ErrBadConn
	}
	return &mobileSQLiteStmt{conn: c, query: query}, nil
}

func (c *mobileSQLiteConn) Close() error {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.closed {
		return nil
	}
	c.closed = true
	if c.db != nil {
		rc := C.sqlite3_close_v2(c.db)
		c.db = nil
		if rc != C.SQLITE_OK {
			return fmt.Errorf("sqlite3_close_v2: code %d", int(rc))
		}
	}
	return nil
}

func (c *mobileSQLiteConn) Begin() (driver.Tx, error) {
	return c.BeginTx(context.Background(), driver.TxOptions{})
}

func (c *mobileSQLiteConn) BeginTx(ctx context.Context, opts driver.TxOptions) (driver.Tx, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.closed || c.db == nil {
		return nil, driver.ErrBadConn
	}
	stmt := "BEGIN DEFERRED"
	if !opts.ReadOnly {
		switch c.txLock {
		case "immediate":
			stmt = "BEGIN IMMEDIATE"
		case "exclusive":
			stmt = "BEGIN EXCLUSIVE"
		}
	}
	if err := mobileExecRaw(c.db, stmt); err != nil {
		return nil, err
	}
	return &mobileSQLiteTx{conn: c}, nil
}

func (c *mobileSQLiteConn) ExecContext(ctx context.Context, query string, args []driver.NamedValue) (driver.Result, error) {
	stmt := &mobileSQLiteStmt{conn: c, query: query}
	return stmt.ExecContext(ctx, args)
}

func (c *mobileSQLiteConn) QueryContext(ctx context.Context, query string, args []driver.NamedValue) (driver.Rows, error) {
	stmt := &mobileSQLiteStmt{conn: c, query: query}
	return stmt.QueryContext(ctx, args)
}

type mobileSQLiteTx struct {
	conn *mobileSQLiteConn
}

func (t *mobileSQLiteTx) Commit() error {
	t.conn.mu.Lock()
	defer t.conn.mu.Unlock()
	if t.conn.closed || t.conn.db == nil {
		return driver.ErrBadConn
	}
	return mobileExecRaw(t.conn.db, "COMMIT")
}

func (t *mobileSQLiteTx) Rollback() error {
	t.conn.mu.Lock()
	defer t.conn.mu.Unlock()
	if t.conn.closed || t.conn.db == nil {
		return nil
	}
	return mobileExecRaw(t.conn.db, "ROLLBACK")
}

type mobileSQLiteStmt struct {
	conn  *mobileSQLiteConn
	query string
}

func (s *mobileSQLiteStmt) Close() error  { return nil }
func (s *mobileSQLiteStmt) NumInput() int { return -1 }

func (s *mobileSQLiteStmt) Exec(args []driver.Value) (driver.Result, error) {
	return s.ExecContext(context.Background(), valuesToNamed(args))
}

func (s *mobileSQLiteStmt) Query(args []driver.Value) (driver.Rows, error) {
	return s.QueryContext(context.Background(), valuesToNamed(args))
}

func valuesToNamed(args []driver.Value) []driver.NamedValue {
	out := make([]driver.NamedValue, len(args))
	for i, v := range args {
		out[i] = driver.NamedValue{Ordinal: i + 1, Value: v}
	}
	return out
}

func bindMobileArgs(db *C.sqlite3, stmt *C.sqlite3_stmt, args []driver.NamedValue) error {
	for i, arg := range args {
		idx := C.int(i + 1)
		if arg.Name != "" {
			cName := C.CString(":" + arg.Name)
			pos := C.sqlite3_bind_parameter_index(stmt, cName)
			C.free(unsafe.Pointer(cName))
			if pos > 0 {
				idx = pos
			}
		}
		var rc C.int
		switch v := arg.Value.(type) {
		case nil:
			rc = C.sqlite3_bind_null(stmt, idx)
		case int64:
			rc = C.sqlite3_bind_int64(stmt, idx, C.sqlite3_int64(v))
		case float64:
			rc = C.sqlite3_bind_double(stmt, idx, C.double(v))
		case bool:
			if v {
				rc = C.sqlite3_bind_int(stmt, idx, 1)
			} else {
				rc = C.sqlite3_bind_int(stmt, idx, 0)
			}
		case string:
			if len(v) == 0 {
				empty := C.CString("")
				rc = C.yunshu_bind_text(stmt, idx, empty, 0)
				C.free(unsafe.Pointer(empty))
			} else {
				cStr := C.CString(v)
				rc = C.yunshu_bind_text(stmt, idx, cStr, C.int(len(v)))
				C.free(unsafe.Pointer(cStr))
			}
		case []byte:
			if len(v) == 0 {
				rc = C.yunshu_bind_blob(stmt, idx, nil, 0)
			} else {
				rc = C.yunshu_bind_blob(stmt, idx, unsafe.Pointer(&v[0]), C.int(len(v)))
			}
		case time.Time:
			formatted := v.Format(time.RFC3339Nano)
			cStr := C.CString(formatted)
			rc = C.yunshu_bind_text(stmt, idx, cStr, C.int(len(formatted)))
			C.free(unsafe.Pointer(cStr))
		default:
			formatted := fmt.Sprint(v)
			cStr := C.CString(formatted)
			rc = C.yunshu_bind_text(stmt, idx, cStr, C.int(len(formatted)))
			C.free(unsafe.Pointer(cStr))
		}
		if rc != C.SQLITE_OK {
			return fmt.Errorf("sqlite3 bind param %d: %s", int(idx), C.GoString(C.sqlite3_errmsg(db)))
		}
	}
	return nil
}

func (s *mobileSQLiteStmt) ExecContext(ctx context.Context, args []driver.NamedValue) (driver.Result, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	s.conn.mu.Lock()
	defer s.conn.mu.Unlock()
	if s.conn.closed || s.conn.db == nil {
		return nil, driver.ErrBadConn
	}

	remaining := strings.TrimSpace(s.query)
	var totalChanges int64
	var lastInsertID int64
	argBound := false

	for remaining != "" {
		cSQL := C.CString(remaining)
		var cStmt *C.sqlite3_stmt
		var cTail *C.char
		rc := C.sqlite3_prepare_v2(s.conn.db, cSQL, -1, &cStmt, &cTail)
		var tailStr string
		if cTail != nil {
			tailStr = C.GoString(cTail)
		}
		C.free(unsafe.Pointer(cSQL))
		if rc != C.SQLITE_OK {
			return nil, fmt.Errorf("sqlite3 prepare: %s", C.GoString(C.sqlite3_errmsg(s.conn.db)))
		}
		if cStmt != nil {
			if !argBound && len(args) > 0 {
				if err := bindMobileArgs(s.conn.db, cStmt, args); err != nil {
					C.sqlite3_finalize(cStmt)
					return nil, err
				}
				argBound = true
			}
			for {
				stepRC := C.sqlite3_step(cStmt)
				if stepRC == C.SQLITE_ROW {
					continue
				}
				if stepRC == C.SQLITE_DONE {
					break
				}
				errMsg := C.GoString(C.sqlite3_errmsg(s.conn.db))
				C.sqlite3_finalize(cStmt)
				return nil, fmt.Errorf("sqlite3 step (%d): %s", int(stepRC), errMsg)
			}
			totalChanges += int64(C.sqlite3_changes(s.conn.db))
			lastInsertID = int64(C.sqlite3_last_insert_rowid(s.conn.db))
			C.sqlite3_finalize(cStmt)
		}
		remaining = strings.TrimSpace(tailStr)
	}
	return mobileSQLiteResult{lastInsertID: lastInsertID, rowsAffected: totalChanges}, nil
}

func (s *mobileSQLiteStmt) QueryContext(ctx context.Context, args []driver.NamedValue) (driver.Rows, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	s.conn.mu.Lock()
	defer s.conn.mu.Unlock()
	if s.conn.closed || s.conn.db == nil {
		return nil, driver.ErrBadConn
	}

	cSQL := C.CString(s.query)
	var cStmt *C.sqlite3_stmt
	rc := C.sqlite3_prepare_v2(s.conn.db, cSQL, -1, &cStmt, nil)
	C.free(unsafe.Pointer(cSQL))
	if rc != C.SQLITE_OK {
		return nil, fmt.Errorf("sqlite3 prepare query: %s", C.GoString(C.sqlite3_errmsg(s.conn.db)))
	}
	if cStmt == nil {
		return &mobileSQLiteRows{cols: []string{}}, nil
	}
	defer C.sqlite3_finalize(cStmt)

	if len(args) > 0 {
		if err := bindMobileArgs(s.conn.db, cStmt, args); err != nil {
			return nil, err
		}
	}

	colCount := int(C.sqlite3_column_count(cStmt))
	cols := make([]string, colCount)
	for i := 0; i < colCount; i++ {
		cols[i] = C.GoString(C.sqlite3_column_name(cStmt, C.int(i)))
	}

	var rows [][]driver.Value
	for {
		stepRC := C.sqlite3_step(cStmt)
		if stepRC == C.SQLITE_DONE {
			break
		}
		if stepRC != C.SQLITE_ROW {
			return nil, fmt.Errorf("sqlite3 query step (%d): %s", int(stepRC), C.GoString(C.sqlite3_errmsg(s.conn.db)))
		}
		row := make([]driver.Value, colCount)
		for i := 0; i < colCount; i++ {
			ci := C.int(i)
			switch C.sqlite3_column_type(cStmt, ci) {
			case C.SQLITE_NULL:
				row[i] = nil
			case C.SQLITE_INTEGER:
				row[i] = int64(C.sqlite3_column_int64(cStmt, ci))
			case C.SQLITE_FLOAT:
				row[i] = float64(C.sqlite3_column_double(cStmt, ci))
			case C.SQLITE_TEXT:
				n := C.sqlite3_column_bytes(cStmt, ci)
				ptr := C.sqlite3_column_text(cStmt, ci)
				if ptr == nil || n == 0 {
					row[i] = ""
				} else {
					row[i] = C.GoStringN((*C.char)(unsafe.Pointer(ptr)), n)
				}
			case C.SQLITE_BLOB:
				n := C.sqlite3_column_bytes(cStmt, ci)
				ptr := C.sqlite3_column_blob(cStmt, ci)
				if ptr == nil || n == 0 {
					row[i] = []byte{}
				} else {
					row[i] = C.GoBytes(ptr, n)
				}
			}
		}
		rows = append(rows, row)
	}
	return &mobileSQLiteRows{cols: cols, rows: rows}, nil
}

type mobileSQLiteResult struct {
	lastInsertID int64
	rowsAffected int64
}

func (r mobileSQLiteResult) LastInsertId() (int64, error) { return r.lastInsertID, nil }
func (r mobileSQLiteResult) RowsAffected() (int64, error) { return r.rowsAffected, nil }

type mobileSQLiteRows struct {
	cols []string
	rows [][]driver.Value
	idx  int
}

func (r *mobileSQLiteRows) Columns() []string { return r.cols }
func (r *mobileSQLiteRows) Close() error      { return nil }
func (r *mobileSQLiteRows) Next(dest []driver.Value) error {
	if r.idx >= len(r.rows) {
		return io.EOF
	}
	copy(dest, r.rows[r.idx])
	r.idx++
	return nil
}
