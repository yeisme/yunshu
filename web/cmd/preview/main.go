package main

import (
	"bytes"
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"image"
	"image/color"
	"image/draw"
	"image/png"
	"io"
	"log"
	"maps"
	"net"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"reflect"
	"runtime"
	"sort"
	"strings"
	"sync"
	"syscall"
	"time"
	"unicode"

	"yunshu/internal/agentauth"
	"yunshu/internal/app"
	"yunshu/internal/desktop"
	"yunshu/internal/importsvc"
	"yunshu/internal/ledger"
	"yunshu/internal/model"
	"yunshu/internal/planning"
	"yunshu/internal/profiles"
	"yunshu/internal/store"
)

var (
	contextType         = reflect.TypeOf((*context.Context)(nil)).Elem()
	planningServiceType = reflect.TypeOf((*planning.Service)(nil))
	errorType           = reflect.TypeOf((*error)(nil)).Elem()
)

// serviceRoutes maps Service.Method -> target ("r:AppMethod", "w:AppMethod", or "DesktopMethod").
// Services in desktopFallbackServices also resolve Service.<Method> -> desktop.Service.<Method> directly.
var serviceRoutes = map[string]map[string]string{
	"Ledger":        {"CreateEntry": "w:RecordEntry", "UpdateEntry": "w:EditEntry", "VoidEntry": "w:VoidEntry", "ConfirmEntries": "w:ConfirmEntries"},
	"Categories":    {"MonthlySummaryFast": "CategoriesMonthlySummaryFast", "ListCategories": "r:ListCategories", "GetCategory": "r:GetCategory", "CreateCategory": "w:CreateCategory", "UpdateCategory": "w:UpdateCategory", "ArchiveCategory": "w:ArchiveCategory", "RestoreCategory": "w:RestoreCategory", "MergeCategory": "w:MergeCategory", "ReorderCategories": "w:ReorderCategories"},
	"Category":      {"List": "r:ListCategories", "Get": "r:GetCategory", "Create": "w:CreateCategory", "Update": "w:UpdateCategory", "Archive": "w:ArchiveCategory", "Restore": "w:RestoreCategory", "Merge": "w:MergeCategory", "Reorder": "w:ReorderCategories"},
	"Subscriptions": {"ListSubscriptions": "r:ListSubscriptions", "GetSubscription": "r:GetSubscription", "CreateSubscription": "w:CreateSubscription", "UpdateSubscription": "w:EditSubscription", "PauseSubscription": "w:PauseSubscription", "CancelSubscription": "w:CancelSubscription", "ForecastFast": "SubscriptionsForecastFast"},
	"Goals":         {"ListGoals": "r:ListGoals", "GetGoal": "r:GetGoal", "CreateGoal": "w:CreateGoal", "UpdateGoal": "w:EditGoal", "ArchiveGoal": "w:ArchiveGoal"},
	"Accounts":      {"ListAccounts": "r:ListAccounts", "GetAccount": "r:GetAccount", "CreateAccount": "w:CreateAccount", "UpdateAccount": "w:EditAccount", "DisableAccount": "w:DisableAccount"},
	"Rules":         {"ListRules": "r:ListClassificationRules", "PreviewRule": "r:PreviewClassificationRule", "CreateRule": "w:CreateClassificationRule", "UpdateRule": "w:UpdateClassificationRule", "ApplyRule": "w:ApplyClassificationRule"},
	"FX":            {"ListSnapshots": "ListFXSnapshots", "RecordSnapshot": "RecordFXSnapshot", "ListDefaultRates": "ListDefaultFXRates", "UpsertDefaultRate": "UpsertDefaultFXRate", "SetDefaultRateEnabled": "SetDefaultFXRateEnabled"},
	"Attachments":   {"Attach": "AttachAttachment", "List": "ListAttachments", "ListEntitySummaries": "ListEntityAttachmentSummaries", "ReadDataURL": "ReadAttachmentDataURL", "Remove": "RemoveAttachment", "GetMemo": "GetEntityMemo", "UpsertMemo": "UpsertEntityMemo", "SearchMemos": "SearchEntityMemos"},
	"Appearance":    {"Get": "GetEntityAppearance", "List": "ListEntityAppearances", "Upsert": "UpsertEntityAppearance"},
	"AgentAuth":     {"Status": "AgentAuthStatus", "InitializeVault": "InitializeAgentVault", "UpdatePolicy": "UpdateAgentPolicy", "CreateKey": "CreateAgentKey", "SetKeyEnabled": "SetAgentKeyEnabled", "RotateKey": "RotateAgentKey", "RevokeKey": "RevokeAgentKey", "ListPendingConfirmations": "ListPendingAgentConfirmations", "RejectPendingConfirmation": "RejectPendingAgentConfirmation"},
	"SyncProxy":     {"Config": "GetSyncProxyConfig", "UpdateSettings": "UpdateSyncProxySettings", "SaveProfile": "SaveSyncProxyProfile", "DeleteProfile": "DeleteSyncProxyProfile", "TestConnection": "TestSyncProxy", "PingAllProfiles": "PingAllProxyProfiles"},
	"Audit":         {"ListEvents": "r:ListAuditEventsFiltered", "VerifyChain": "VerifyAuditChain"},
	"Diagnostics":   {"GetStatus": "DiagnosticsStatus", "ExportBundle": "ExportDiagnostics"},
	"Planner":       {"Goals": "GoalsScreen", "Simulate": "SimulateGoal", "Coordinate": "CoordinateGoals", "PreviewShockRunway": "ShockRunway"},
	"PlannerEnvelope": {
		"Goals": "GoalsEnvelope", "Simulate": "SimulateEnvelope", "Coordinate": "CoordinateEnvelope", "PreviewShockRunway": "ShockRunwayEnvelope",
	},
	"BalanceSheet":         {"Snapshot": "BalanceSheetSnapshot", "RecordValuation": "RecordBalanceSheetValuation"},
	"BalanceSheetEnvelope": {"Snapshot": "BalanceSheetSnapshotEnvelope"},
}

var desktopFallbackServices = map[string]bool{
	"Ledger": true, "Subscriptions": true, "Accounts": true, "Transfers": true,
	"Cashflow": true, "Investments": true, "Tags": true, "FX": true,
	"Attachments": true, "Appearance": true, "AgentAuth": true,
	"Budgets": true, "Tasks": true, "Planner": true, "BalanceSheet": true,
	"SyncProxy": true, "Diagnostics": true, "Store": true,
}

type WorkspaceInfo struct {
	Dataset   string              `json:"dataset"`
	Datasets  []model.DatasetInfo `json:"datasets"`
	AsOf      string              `json:"as_of"`
	Timezone  string              `json:"timezone"`
	GoVersion string              `json:"go_version"`
	Platform  string              `json:"platform"`
}

type PersonalBrief struct {
	Workspace      WorkspaceInfo     `json:"workspace"`
	Today          model.TodayScreen `json:"today"`
	ConfirmedSpend model.MtdExpense  `json:"confirmed_spend"`
	PendingCount   int               `json:"pending_count"`
	TopAttention   []string          `json:"top_attention"`
	Warnings       []string          `json:"warnings"`
	Refs           []string          `json:"refs"`
	Formula        string            `json:"formula"`
	DataScope      string            `json:"data_scope"`
}

type previewConfig struct {
	distDir, initialDataset string
	seedDemo, useWallClock  bool
	isolateVaultEnv         bool
}

type previewServer struct {
	cfg               previewConfig
	mu                sync.RWMutex
	dataset           string
	demo              *ledger.Dataset
	plan              *planning.Service
	tmpDir            string
	vaultDir          string
	demoReceiptLinkID string
	demoInvoiceLinkID string
	st                *store.Store
	importer          *importsvc.Importer
	desktop           *desktop.Service
	clock             func() time.Time
	direct            map[string]any
}

func validateIsolatedVaultDir(vaultDir string) error {
	cleanCandidate, err := filepath.Abs(strings.TrimSpace(vaultDir))
	if err != nil {
		return fmt.Errorf("invalid preview vault directory: %w", err)
	}
	if resolved, err := filepath.EvalSymlinks(filepath.Dir(cleanCandidate)); err == nil {
		cleanCandidate = filepath.Join(resolved, filepath.Base(cleanCandidate))
	}
	if base, err := os.UserConfigDir(); err == nil && strings.TrimSpace(base) != "" {
		realDir, err := filepath.Abs(filepath.Join(base, "Yunshu"))
		if err == nil {
			if resolved, rerr := filepath.EvalSymlinks(filepath.Dir(realDir)); rerr == nil {
				realDir = filepath.Join(resolved, filepath.Base(realDir))
			}
			if filepath.Clean(cleanCandidate) == filepath.Clean(realDir) {
				return errors.New("refusing to open live user agent vault directory in preview server")
			}
		}
	}
	return nil
}

func validateIsolatedDBPath(dbPath string) error {
	cleanCandidate, err := filepath.Abs(strings.TrimSpace(dbPath))
	if err != nil {
		return fmt.Errorf("invalid preview database path: %w", err)
	}
	if resolved, err := filepath.EvalSymlinks(filepath.Dir(cleanCandidate)); err == nil {
		cleanCandidate = filepath.Join(resolved, filepath.Base(cleanCandidate))
	}
	userPath, err := store.UserDBPath()
	if err != nil {
		return nil
	}
	cleanUser, err := filepath.Abs(userPath)
	if err != nil {
		return nil
	}
	if resolved, err := filepath.EvalSymlinks(filepath.Dir(cleanUser)); err == nil {
		cleanUser = filepath.Join(resolved, filepath.Base(cleanUser))
	}
	if filepath.Clean(cleanCandidate) == filepath.Clean(cleanUser) {
		return errors.New("refusing to open live user database in preview server")
	}
	return nil
}

func newPreviewServer(cfg previewConfig) (*previewServer, error) {
	if cfg.initialDataset == "" {
		cfg.initialDataset = desktop.DatasetDemo
	}
	if cfg.initialDataset != desktop.DatasetDemo && cfg.initialDataset != desktop.DatasetReal {
		return nil, fmt.Errorf("invalid dataset %q: want demo or real", cfg.initialDataset)
	}
	demo := ledger.Demo()
	clock := func() time.Time { return demo.AsOf() }
	if cfg.useWallClock {
		clock = time.Now
	}
	s := &previewServer{cfg: cfg, dataset: cfg.initialDataset, demo: demo, plan: planning.DefaultDemo(), clock: clock}
	s.desktop = desktop.New(s)
	s.direct = map[string]any{
		"Workspace":         previewWorkspace{s},
		"WorkspaceEnvelope": previewWorkspaceEnvelope{s},
		"LedgerEnvelope":    previewLedgerEnvelope{s},
		"Profiles":          previewProfiles{s},
		"Store":             previewStore{s},
		"AgentAuth":         previewAgentAuth{s},
		"Attachments":       previewAttachments{s},
	}
	if err := s.resetStore(cfg.initialDataset, cfg.seedDemo); err != nil {
		return nil, err
	}
	return s, nil
}

func (s *previewServer) resetStore(dataset string, seed bool) error {
	if dataset != desktop.DatasetDemo && dataset != desktop.DatasetReal {
		return app.NewError(app.CodeInvalidArgument, false, fmt.Sprintf("unknown dataset %q", dataset))
	}
	tmpDir, err := os.MkdirTemp("", "yunshu-preview-*")
	if err != nil {
		return err
	}
	dbPath := filepath.Join(tmpDir, "yunshu.db")
	vaultDir := filepath.Join(tmpDir, "agent-vault")
	if err := validateIsolatedDBPath(dbPath); err != nil {
		_ = os.RemoveAll(tmpDir)
		return err
	}
	if err := validateIsolatedVaultDir(vaultDir); err != nil {
		_ = os.RemoveAll(tmpDir)
		return err
	}
	st, err := store.OpenStore(dbPath)
	if err != nil {
		_ = os.RemoveAll(tmpDir)
		return err
	}
	var demoReceiptLinkID, demoInvoiceLinkID string
	if seed {
		if err := st.Seed(s.demo.SeedData()); err != nil {
			_ = st.Close()
			_ = os.RemoveAll(tmpDir)
			return err
		}
		demoReceiptLinkID, demoInvoiceLinkID, err = seedDemoAttachments(st)
		if err != nil {
			_ = st.Close()
			_ = os.RemoveAll(tmpDir)
			return err
		}
		if err := seedDemoAgentSandbox(st, vaultDir, s.demo.AsOf()); err != nil {
			_ = st.Close()
			_ = os.RemoveAll(tmpDir)
			return err
		}
		// Materialize one real verified SQLite snapshot inside tmpDir/backups so
		// Settings backup list + PRAGMA integrity_check/foreign_key_check work end-to-end.
		if _, err := st.Backup(store.DefaultBackupDir(dbPath)); err != nil {
			_ = st.Close()
			_ = os.RemoveAll(tmpDir)
			return err
		}
	}
	if s.cfg.isolateVaultEnv {
		_ = os.Setenv("YUNSHU_AGENT_VAULT_DIR", vaultDir)
	}
	s.mu.Lock()
	oldStore, oldDir := s.st, s.tmpDir
	s.st, s.tmpDir, s.vaultDir, s.demoReceiptLinkID, s.demoInvoiceLinkID, s.dataset, s.plan, s.importer =
		st, tmpDir, vaultDir, demoReceiptLinkID, demoInvoiceLinkID, dataset, planning.DefaultDemo(), importsvc.NewImporter(st)
	s.mu.Unlock()
	if oldStore != nil {
		_ = oldStore.Close()
	}
	if oldDir != "" {
		_ = os.RemoveAll(oldDir)
	}
	return nil
}

func (s *previewServer) Close() {
	s.mu.Lock()
	st, dir := s.st, s.tmpDir
	s.st, s.tmpDir, s.vaultDir = nil, "", ""
	s.mu.Unlock()
	if st != nil {
		_ = st.Close()
	}
	if dir != "" {
		_ = os.RemoveAll(dir)
	}
}

func (s *previewServer) Dataset() string         { s.mu.RLock(); defer s.mu.RUnlock(); return s.dataset }
func (s *previewServer) Clock() func() time.Time { s.mu.RLock(); defer s.mu.RUnlock(); return s.clock }
func (s *previewServer) Store() (*store.Store, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.st, nil
}
func (s *previewServer) Workspace() (desktop.WorkspaceStatus, error) {
	info, err := (previewWorkspace{s}).Info()
	return desktop.WorkspaceStatus{Dataset: info.Dataset, AsOf: info.AsOf, Datasets: info.Datasets}, err
}

func (s *previewServer) activeReader() (ledger.Reader, time.Time) {
	s.mu.RLock()
	ds, st, clk := s.dataset, s.st, s.clock
	s.mu.RUnlock()
	if ds == desktop.DatasetDemo {
		return ledger.ReaderFunc(func(time.Time) (*ledger.Dataset, error) { return s.demo, nil }), s.demo.AsOf()
	}
	if st == nil {
		return ledger.ReaderFunc(func(time.Time) (*ledger.Dataset, error) {
			return nil, app.NewError(model.CodeStorageUnavailable, true, "SQLite 账本尚未就绪")
		}), clk()
	}
	return st, clk()
}

func (s *previewServer) allServiceNames() []string {
	seen := map[string]struct{}{"Importer": {}}
	for k := range s.direct {
		seen[k] = struct{}{}
	}
	for k := range serviceRoutes {
		seen[k] = struct{}{}
	}
	for k := range desktopFallbackServices {
		seen[k] = struct{}{}
	}
	names := make([]string, 0, len(seen))
	for k := range seen {
		names = append(names, k)
	}
	sort.Strings(names)
	return names
}

func (s *previewServer) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("/api/health", s.handleHealth)
	mux.HandleFunc("/api/reset", s.handleReset)
	mux.HandleFunc("/api/rpc/", s.handleRPC)
	mux.HandleFunc("/", s.handleStatic)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Access-Control-Allow-Origin", "*")
		w.Header().Set("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
		w.Header().Set("Access-Control-Allow-Headers", "Content-Type")
		if r.Method == http.MethodOptions {
			w.WriteHeader(http.StatusNoContent)
			return
		}
		mux.ServeHTTP(w, r)
	})
}

func writeJSON(w http.ResponseWriter, status int, payload any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(payload)
}

func writeRPCError(w http.ResponseWriter, status int, code, msg string) {
	if code == "" {
		code = "YUNSHU_INTERNAL"
	}
	writeJSON(w, status, map[string]any{"error": msg, "code": code})
}

func httpStatusForCode(code string) int {
	switch code {
	case app.CodeInvalidArgument, app.CodeInvalidRange:
		return http.StatusBadRequest
	case app.CodePermissionDenied, app.CodeAuthInvalidToken:
		return http.StatusForbidden
	case app.CodeNotFound:
		return http.StatusNotFound
	case app.CodeDuplicate, app.CodeRevisionConflict, app.CodeIdempotencyConflict, app.CodeIdempotencyInProgress:
		return http.StatusConflict
	case app.CodeConfirmationRequired, app.CodeCurrencyMixed:
		return http.StatusUnprocessableEntity
	case app.CodeStorageUnavailable, app.CodeStorageBusy:
		return http.StatusServiceUnavailable
	default:
		return http.StatusInternalServerError
	}
}

func (s *previewServer) handleHealth(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeRPCError(w, http.StatusMethodNotAllowed, app.CodeInvalidArgument, "method not allowed")
		return
	}
	info, _ := (previewWorkspace{s}).Info()
	writeJSON(w, http.StatusOK, map[string]any{
		"ok": true, "dataset": s.Dataset(), "isolated_db": true, "as_of": info.AsOf, "services": s.allServiceNames(),
	})
}

func (s *previewServer) handleReset(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeRPCError(w, http.StatusMethodNotAllowed, app.CodeInvalidArgument, "method not allowed")
		return
	}
	var req struct {
		Dataset string `json:"dataset"`
		Seed    *bool  `json:"seed"`
	}
	if body, err := io.ReadAll(io.LimitReader(r.Body, 1<<20)); err == nil && len(strings.TrimSpace(string(body))) > 0 {
		if err := json.Unmarshal(body, &req); err != nil {
			writeRPCError(w, http.StatusBadRequest, app.CodeInvalidArgument, "invalid reset payload: "+err.Error())
			return
		}
	}
	ds, seed := s.cfg.initialDataset, s.cfg.seedDemo
	if req.Dataset != "" {
		ds = req.Dataset
	}
	if req.Seed != nil {
		seed = *req.Seed
	}
	if err := s.resetStore(ds, seed); err != nil {
		code := app.ErrorCode(err)
		writeRPCError(w, httpStatusForCode(code), code, err.Error())
		return
	}
	info, err := (previewWorkspace{s}).Info()
	if err != nil {
		writeRPCError(w, http.StatusInternalServerError, app.ErrorCode(err), err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"result": info})
}

func decodeRPCArgs(body []byte) ([]json.RawMessage, error) {
	trimmed := strings.TrimSpace(string(body))
	if trimmed == "" || trimmed == "null" {
		return nil, nil
	}
	if trimmed[0] == '[' {
		var args []json.RawMessage
		return args, json.Unmarshal([]byte(trimmed), &args)
	}
	if trimmed[0] == '{' {
		var wrap struct {
			Args []json.RawMessage `json:"args"`
		}
		return wrap.Args, json.Unmarshal([]byte(trimmed), &wrap)
	}
	return nil, errors.New("RPC body must be a JSON array or {\"args\": [...]}")
}

func (s *previewServer) handleRPC(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeRPCError(w, http.StatusMethodNotAllowed, app.CodeInvalidArgument, "RPC endpoints require POST")
		return
	}
	parts := strings.Split(strings.TrimPrefix(r.URL.Path, "/api/rpc/"), "/")
	if len(parts) != 2 || parts[0] == "" || parts[1] == "" {
		writeRPCError(w, http.StatusNotFound, app.CodeNotFound, "expected /api/rpc/{Service}/{Method}")
		return
	}
	runes := []rune(parts[1])
	runes[0] = unicode.ToUpper(runes[0])
	serviceName, methodName := parts[0], string(runes)

	body, err := io.ReadAll(io.LimitReader(r.Body, 16<<20))
	if err != nil {
		writeRPCError(w, http.StatusBadRequest, app.CodeInvalidArgument, err.Error())
		return
	}
	rawArgs, err := decodeRPCArgs(body)
	if err != nil {
		writeRPCError(w, http.StatusBadRequest, app.CodeInvalidArgument, err.Error())
		return
	}
	res, status, code, callErr := s.dispatch(r.Context(), serviceName, methodName, rawArgs)
	if callErr != nil {
		writeRPCError(w, status, code, callErr.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"result": res})
}

func (s *previewServer) dispatch(ctx context.Context, serviceName, methodName string, rawArgs []json.RawMessage) (any, int, string, error) {
	var target any
	targetMethod := methodName

	switch {
	case serviceName == "Importer":
		s.mu.RLock()
		target = s.importer
		s.mu.RUnlock()
	case s.direct[serviceName] != nil && reflect.ValueOf(s.direct[serviceName]).MethodByName(methodName).IsValid():
		target = s.direct[serviceName]
	case serviceName == "Ledger" && reflect.ValueOf(s.demo).MethodByName(methodName).IsValid():
		r, asOf := s.activeReader()
		ds, err := r.Dataset(asOf)
		if err != nil {
			code := app.ErrorCode(err)
			return nil, httpStatusForCode(code), code, err
		}
		target = ds
	case serviceRoutes[serviceName][methodName] != "":
		spec := serviceRoutes[serviceName][methodName]
		switch {
		case strings.HasPrefix(spec, "r:"):
			a, err := s.desktop.ReadApp()
			if err != nil {
				code := app.ErrorCode(err)
				return nil, httpStatusForCode(code), code, err
			}
			target, targetMethod = a, spec[2:]
		case strings.HasPrefix(spec, "w:"):
			a, err := s.desktop.WriteApp()
			if err != nil {
				code := app.ErrorCode(err)
				return nil, httpStatusForCode(code), code, err
			}
			target, targetMethod = a, spec[2:]
		default:
			target, targetMethod = s.desktop, spec
		}
	case desktopFallbackServices[serviceName] && reflect.ValueOf(s.desktop).MethodByName(methodName).IsValid():
		target = s.desktop
	default:
		if s.direct[serviceName] == nil && serviceRoutes[serviceName] == nil && !desktopFallbackServices[serviceName] {
			return nil, http.StatusNotFound, app.CodeNotFound, fmt.Errorf("unknown service %q", serviceName)
		}
		return nil, http.StatusNotFound, app.CodeNotFound, fmt.Errorf("unknown method %s.%s", serviceName, methodName)
	}
	return s.invokeReflect(ctx, target, targetMethod, rawArgs)
}

func (s *previewServer) invokeReflect(ctx context.Context, target any, methodName string, rawArgs []json.RawMessage) (any, int, string, error) {
	m := reflect.ValueOf(target).MethodByName(methodName)
	if !m.IsValid() {
		return nil, http.StatusNotFound, app.CodeNotFound, fmt.Errorf("method %s not found", methodName)
	}
	mt := m.Type()
	numIn := mt.NumIn()
	in := make([]reflect.Value, numIn)
	argStart := 0
	if argStart < numIn && mt.In(argStart) == contextType {
		in[argStart] = reflect.ValueOf(ctx)
		argStart++
	}
	if argStart < numIn && mt.In(argStart) == planningServiceType {
		s.mu.RLock()
		plan := s.plan
		s.mu.RUnlock()
		in[argStart] = reflect.ValueOf(plan)
		argStart++
	}
	expected := numIn - argStart
	if len(rawArgs) != expected {
		return nil, http.StatusBadRequest, app.CodeInvalidArgument, fmt.Errorf("%s expects %d argument(s), got %d", methodName, expected, len(rawArgs))
	}
	for i := 0; i < expected; i++ {
		ptr := reflect.New(mt.In(argStart + i))
		if len(rawArgs[i]) > 0 && string(rawArgs[i]) != "null" {
			if err := json.Unmarshal(rawArgs[i], ptr.Interface()); err != nil {
				return nil, http.StatusBadRequest, app.CodeInvalidArgument, fmt.Errorf("invalid argument %d for %s: %w", i, methodName, err)
			}
		}
		in[argStart+i] = ptr.Elem()
	}
	outs := m.Call(in)
	if len(outs) == 0 {
		return nil, http.StatusOK, "", nil
	}
	if len(outs) == 1 && mt.Out(0).Implements(errorType) {
		if err, _ := outs[0].Interface().(error); err != nil {
			code := app.ErrorCode(err)
			return nil, httpStatusForCode(code), code, err
		}
		return nil, http.StatusOK, "", nil
	}
	if len(outs) == 2 {
		if err, _ := outs[1].Interface().(error); err != nil {
			code := app.ErrorCode(err)
			return nil, httpStatusForCode(code), code, err
		}
	}
	return outs[0].Interface(), http.StatusOK, "", nil
}

func (s *previewServer) handleStatic(w http.ResponseWriter, r *http.Request) {
	if strings.HasPrefix(r.URL.Path, "/api/") {
		writeRPCError(w, http.StatusNotFound, app.CodeNotFound, "unknown API endpoint")
		return
	}
	indexPath := filepath.Join(s.cfg.distDir, "index.html")
	if _, err := os.Stat(indexPath); err != nil {
		writeJSON(w, http.StatusOK, map[string]any{
			"service": "yunshu-preview", "health": "/api/health", "rpc": "POST /api/rpc/{Service}/{Method}",
			"hint": "static dist not found; run `bun run build` in web/ or proxy /api/* from Vite dev server",
		})
		return
	}
	full := filepath.Join(s.cfg.distDir, strings.TrimPrefix(filepath.Clean("/"+r.URL.Path), "/"))
	if info, err := os.Stat(full); err == nil && !info.IsDir() {
		if strings.HasPrefix(r.URL.Path, "/assets/") || strings.HasPrefix(r.URL.Path, "/fonts/") {
			w.Header().Set("Cache-Control", "public, max-age=300, immutable")
		}
		if strings.HasSuffix(full, ".woff2") {
			w.Header().Set("Content-Type", "font/woff2")
		}
		http.ServeFile(w, r, full)
		return
	}
	http.ServeFile(w, r, indexPath)
}

type previewProfiles struct{ s *previewServer }

func (p previewProfiles) manager() *profiles.Manager {
	p.s.mu.RLock()
	dir, clk := p.s.tmpDir, p.s.clock
	p.s.mu.RUnlock()
	return profiles.NewManager(filepath.Join(dir, "profiles"), filepath.Join(dir, "yunshu.db"), clk)
}

func (p previewProfiles) ListProfiles() (profiles.ProfilesState, error) {
	return p.manager().List()
}

func (p previewProfiles) CreateProfile(name, icon string) (profiles.ProfileRecord, error) {
	return p.manager().Create(name, icon)
}

func (p previewProfiles) RenameProfile(profileID, name, icon string) (profiles.ProfileRecord, error) {
	return p.manager().Rename(profileID, name, icon)
}

func (p previewProfiles) ArchiveProfile(profileID string) (profiles.ProfileRecord, error) {
	return p.manager().Archive(profileID)
}

func (p previewProfiles) UpdateProfileSharing(id, shareMode, shareRole string) (profiles.ProfileRecord, error) {
	rec, err := p.manager().UpdateProfileSharing(id, shareMode, shareRole)
	if err != nil {
		return profiles.ProfileRecord{}, app.MapError(err)
	}
	return rec, nil
}

func (p previewProfiles) SwitchProfile(profileID string) (profiles.ProfileRecord, error) {
	return p.manager().SetActiveWith(profileID, func(rec profiles.ProfileRecord) error {
		if err := validateIsolatedDBPath(rec.DBPath); err != nil {
			return err
		}
		next, err := store.OpenStore(rec.DBPath)
		if err != nil {
			return err
		}
		p.s.mu.Lock()
		old := p.s.st
		p.s.st = next
		p.s.importer = importsvc.NewImporter(next)
		p.s.mu.Unlock()
		if old != nil && old != next {
			_ = old.Close()
		}
		return nil
	})
}

type previewStore struct{ s *previewServer }

const demoAgentVaultPassphrase = "yunshu-demo-sandbox-vault-2026"

const demoSamplePDFBytes = "%PDF-1.4\n1 0 obj\n<<\n/Type /Catalog\n>>\nendobj\ntrailer\n<<\n/Root 1 0 R\n>>\n"

// buildDemoReceiptPNG renders a crisp 360x480 visual order receipt PNG in pure Go
// so the isolated demo preview vault serves a genuine receipt thumbnail rather than
// a blank placeholder box.
func buildDemoReceiptPNG() ([]byte, error) {
	const w, h = 360, 480
	img := image.NewRGBA(image.Rect(0, 0, w, h))

	fillRect := func(x0, y0, x1, y1 int, c color.RGBA) {
		draw.Draw(img, image.Rect(x0, y0, x1, y1), image.NewUniform(c), image.Point{}, draw.Src)
	}
	fillCircle := func(cx, cy, r int, c color.RGBA) {
		r2 := r * r
		for y := cy - r; y <= cy+r; y++ {
			if y < 0 || y >= h {
				continue
			}
			dy := y - cy
			for x := cx - r; x <= cx+r; x++ {
				if x < 0 || x >= w {
					continue
				}
				dx := x - cx
				if dx*dx+dy*dy <= r2 {
					img.SetRGBA(x, y, c)
				}
			}
		}
	}
	drawRing := func(cx, cy, rOuter, rInner int, c color.RGBA) {
		o2, i2 := rOuter*rOuter, rInner*rInner
		for y := cy - rOuter; y <= cy+rOuter; y++ {
			if y < 0 || y >= h {
				continue
			}
			dy := y - cy
			for x := cx - rOuter; x <= cx+rOuter; x++ {
				if x < 0 || x >= w {
					continue
				}
				dx := x - cx
				d2 := dx*dx + dy*dy
				if d2 <= o2 && d2 >= i2 {
					img.SetRGBA(x, y, c)
				}
			}
		}
	}

	// Warm porcelain backdrop + soft elevated receipt paper card.
	backdrop := color.RGBA{244, 241, 235, 255}
	shadow := color.RGBA{222, 217, 209, 255}
	paper := color.RGBA{255, 254, 251, 255}
	border := color.RGBA{230, 224, 216, 255}
	fillRect(0, 0, w, h, backdrop)
	fillRect(24, 22, 342, 464, shadow)
	fillRect(19, 17, 341, 461, border)
	fillRect(20, 18, 340, 460, paper)

	// Taobao signature coral-orange gradient header banner.
	for y := 18; y < 108; y++ {
		t := y - 18
		r := uint8(255 - (19*t)/90)
		g := uint8(108 - (36*t)/90)
		b := uint8(42 - (16*t)/90)
		fillRect(20, y, 340, y+1, color.RGBA{r, g, b, 255})
	}

	// Brand emblem tile on header left (warm ivory square + coral shopping-bag glyph).
	ivory := color.RGBA{255, 250, 245, 255}
	coral := color.RGBA{238, 78, 28, 255}
	fillRect(38, 38, 84, 84, ivory)
	drawRing(61, 52, 9, 6, coral)
	fillRect(48, 53, 74, 75, coral)
	fillRect(54, 59, 68, 63, ivory)
	fillRect(59, 59, 63, 71, ivory)

	// Header title & subtitle bars + top-right paid pill.
	fillRect(98, 45, 214, 57, color.RGBA{255, 255, 255, 255})
	fillRect(98, 65, 178, 73, color.RGBA{255, 222, 206, 255})
	fillRect(256, 44, 322, 68, color.RGBA{255, 240, 232, 255})
	fillRect(268, 53, 310, 59, coral)

	// Order metadata strip.
	inkStrong := color.RGBA{41, 44, 52, 255}
	inkMuted := color.RGBA{160, 156, 148, 255}
	hairline := color.RGBA{235, 230, 223, 255}
	fillRect(38, 124, 156, 134, inkStrong)
	fillRect(236, 126, 322, 133, inkMuted)
	fillRect(38, 142, 204, 148, inkMuted)
	fillRect(38, 160, 322, 162, hairline)

	// Three structured receipt line items with tinted thumbnails and right-aligned amounts.
	itemTints := []color.RGBA{
		{254, 235, 222, 255},
		{226, 240, 252, 255},
		{231, 246, 235, 255},
	}
	itemAccents := []color.RGBA{
		{238, 102, 48, 255},
		{56, 132, 214, 255},
		{46, 160, 96, 255},
	}
	itemWidths := []int{124, 106, 136}
	priceWidths := []int{52, 44, 48}
	for i := 0; i < 3; i++ {
		ry := 176 + i*44
		fillRect(38, ry, 70, ry+32, itemTints[i])
		fillRect(46, ry+8, 62, ry+24, itemAccents[i])
		fillRect(82, ry+5, 82+itemWidths[i], ry+14, inkStrong)
		fillRect(82, ry+20, 82+itemWidths[i]-28, ry+26, inkMuted)
		fillRect(322-priceWidths[i], ry+10, 322, ry+19, inkStrong)
	}

	// Perforated ticket divider + side semicircular notches.
	for x := 38; x < 322; x += 14 {
		end := x + 8
		if end > 322 {
			end = 322
		}
		fillRect(x, 314, end, 316, color.RGBA{214, 208, 198, 255})
	}
	fillCircle(20, 315, 9, backdrop)
	fillCircle(340, 315, 9, backdrop)

	// Highlighted total payment summary strip.
	fillRect(38, 334, 322, 386, color.RGBA{255, 244, 236, 255})
	fillRect(54, 350, 128, 360, inkMuted)
	fillRect(54, 366, 108, 372, color.RGBA{196, 186, 176, 255})
	fillRect(216, 350, 306, 368, coral)

	// Barcode stripes on bottom-left.
	barcodePattern := []int{3, 1, 2, 4, 1, 2, 1, 3, 2, 1, 4, 2, 1, 2, 3, 1, 2, 2, 4, 1, 2, 3}
	bx := 42
	for i, widthPx := range barcodePattern {
		if bx+widthPx > 224 {
			break
		}
		if i%2 == 0 {
			fillRect(bx, 408, bx+widthPx, 440, color.RGBA{64, 68, 78, 255})
		}
		bx += widthPx + 2
	}

	// Verified emerald receipt seal with crisp checkmark on bottom-right.
	emerald := color.RGBA{22, 163, 74, 255}
	emeraldTint := color.RGBA{234, 250, 240, 255}
	fillCircle(292, 424, 22, emeraldTint)
	drawRing(292, 424, 22, 18, emerald)
	for step := 0; step <= 8; step++ {
		fillRect(281+step, 423+step, 284+step, 426+step, emerald)
	}
	for step := 0; step <= 14; step++ {
		fillRect(289+step, 431-step, 292+step, 434-step, emerald)
	}

	// Serrated receipt bottom edge.
	for x := 28; x < 332; x += 16 {
		fillCircle(x, 460, 5, backdrop)
	}

	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}

func seedDemoAttachments(st *store.Store) (receiptLinkID, invoiceLinkID string, err error) {
	ctx := context.Background()
	actor := store.AuditActor{
		ActorID:    "local-user",
		ActorType:  "user",
		Entrypoint: "webview",
	}
	pngBytes, err := buildDemoReceiptPNG()
	if err != nil {
		return "", "", fmt.Errorf("build demo receipt png: %w", err)
	}
	receipt, err := st.AttachFile(ctx, store.AttachFileInput{
		EntityType:   "entry",
		EntityID:     "led_demo_0460",
		Role:         "receipt",
		Caption:      "双十一订单截图",
		SortOrder:    0,
		OrigFilename: "taobao-order-receipt.png",
		MimeType:     "image/png",
		Data:         pngBytes,
		Actor:        actor,
	})
	if err != nil {
		return "", "", fmt.Errorf("seed demo receipt attachment: %w", err)
	}
	invoice, err := st.AttachFile(ctx, store.AttachFileInput{
		EntityType:   "entry",
		EntityID:     "led_demo_0460",
		Role:         "invoice",
		Caption:      "增值税电子普通发票",
		SortOrder:    1,
		OrigFilename: "electronic-invoice-20261127.pdf",
		MimeType:     "application/pdf",
		Data:         []byte(demoSamplePDFBytes),
		Actor:        actor,
	})
	if err != nil {
		return "", "", fmt.Errorf("seed demo invoice attachment: %w", err)
	}
	warranty := "2027-11-27"
	if _, err := st.UpsertEntityMemo(ctx, store.EntityMemoInput{
		EntityType:    "entry",
		EntityID:      "led_demo_0460",
		Tags:          []string{"双十一", "家用电器", "可质保"},
		OrderNo:       "TB2026112700891",
		WarrantyUntil: &warranty,
		Companion:     "家人",
		Location:      "上海",
		ExternalURL:   "https://www.taobao.com",
		MemoMarkdown:  "含一年官方延保凭证，保留电子发票以备售后。",
		Actor:         actor,
	}); err != nil {
		return "", "", fmt.Errorf("seed demo entity memo: %w", err)
	}
	return receipt.LinkID, invoice.LinkID, nil
}

type previewAttachments struct{ s *previewServer }

func (pa previewAttachments) readApp() (*app.App, error) {
	st, err := pa.s.Store()
	if err != nil {
		return nil, app.NewError(model.CodeStorageUnavailable, true, err.Error())
	}
	if st == nil {
		return nil, app.NewError(model.CodeStorageUnavailable, true, "SQLite 账本尚未就绪")
	}
	return app.New(st, app.WithClock(pa.s.Clock())), nil
}

func (pa previewAttachments) List(entityType, entityID string) ([]app.AttachmentItem, error) {
	a, err := pa.readApp()
	if err != nil {
		return nil, err
	}
	return a.ListAttachments(context.Background(), entityType, entityID)
}

func (pa previewAttachments) ListEntitySummaries(entityType string) (map[string]store.EntityAttachmentSummary, error) {
	st, err := pa.s.Store()
	if err != nil {
		return nil, app.NewError(model.CodeStorageUnavailable, true, err.Error())
	}
	if st == nil {
		return nil, app.NewError(model.CodeStorageUnavailable, true, "SQLite 账本尚未就绪")
	}
	summaries, err := st.ListEntityAttachmentSummaries(context.Background(), entityType)
	if err != nil {
		if errors.Is(err, store.ErrAttachmentInvalid) {
			return nil, app.NewError(model.CodeInvalidArgument, false, err.Error())
		}
		return nil, app.MapError(err)
	}
	if summaries == nil {
		return map[string]store.EntityAttachmentSummary{}, nil
	}
	return summaries, nil
}

func (pa previewAttachments) ReadDataURL(linkID string, thumb bool) (app.AttachmentDataURL, error) {
	resolvedID := strings.TrimSpace(linkID)
	if pa.s.Dataset() == desktop.DatasetDemo {
		pa.s.mu.RLock()
		receiptID, invoiceID := pa.s.demoReceiptLinkID, pa.s.demoInvoiceLinkID
		pa.s.mu.RUnlock()
		switch resolvedID {
		case "att_demo_001":
			if receiptID != "" {
				resolvedID = receiptID
			}
		case "att_demo_002":
			if invoiceID != "" {
				resolvedID = invoiceID
			}
		}
	}
	a, err := pa.readApp()
	if err != nil {
		return app.AttachmentDataURL{}, err
	}
	return a.ReadAttachmentDataURL(context.Background(), resolvedID, thumb)
}

func (pa previewAttachments) GetMemo(entityType, entityID string) (*app.EntityMemo, error) {
	a, err := pa.readApp()
	if err != nil {
		return nil, err
	}
	return a.GetEntityMemo(context.Background(), entityType, entityID)
}

func (pa previewAttachments) SearchMemos(query string) ([]app.EntityMemo, error) {
	a, err := pa.readApp()
	if err != nil {
		return nil, err
	}
	return a.SearchEntityMemos(context.Background(), query)
}

type demoAgentAuditSeed struct {
	dayOffset   int
	hour        int
	minute      int
	useFeishu   bool
	action      string
	permission  string
	resourceRef string
	summary     string
}

func seedDemoAgentSandbox(st *store.Store, vaultDir string, asOf time.Time) error {
	base := asOf.In(model.Shanghai)
	today := time.Date(base.Year(), base.Month(), base.Day(), 0, 0, 0, 0, model.Shanghai)

	if _, err := agentauth.InitializeVault(vaultDir, demoAgentVaultPassphrase, agentauth.AgentAccessPolicy{
		RequireMCPKey: true,
		RequireCLIKey: false,
		KillSwitch:    false,
	}, today.AddDate(0, 0, -20).Add(10*time.Hour)); err != nil {
		return fmt.Errorf("seed demo agent vault: %w", err)
	}

	feishuKey, err := agentauth.CreateKey(vaultDir, demoAgentVaultPassphrase, agentauth.CreateKeyRequest{
		Name:            "飞书 · DeepSeek 记账助手 (dsh)",
		Channel:         agentauth.ChannelCLI,
		Scopes:          []string{agentauth.ScopeRead, agentauth.ScopeDraft},
		AllowedCommands: []string{"ledger.add", "ledger.list", "ledger.attach"},
		AllowSensitive:  false,
		AllowRender:     false,
	}, today.AddDate(0, 0, -18).Add(11*time.Hour+15*time.Minute))
	if err != nil {
		return fmt.Errorf("seed demo feishu agent key: %w", err)
	}

	claudeKey, err := agentauth.CreateKey(vaultDir, demoAgentVaultPassphrase, agentauth.CreateKeyRequest{
		Name:           "Claude Desktop · 财务分析 MCP",
		Channel:        agentauth.ChannelMCP,
		Scopes:         []string{agentauth.ScopeRead, agentauth.ScopeDraft},
		AllowedTools:   []string{"yunshu.ledger.query", "yunshu.cashflow.summary", "yunshu.subscription.inspect", "yunshu.budget.analyze"},
		AllowSensitive: false,
		AllowRender:    true,
	}, today.AddDate(0, 0, -16).Add(15*time.Hour+30*time.Minute))
	if err != nil {
		return fmt.Errorf("seed demo claude agent key: %w", err)
	}

	// Organic 14-day write cadence across day offsets -13..0 (peak = 6, min = 0, total = 41 writes).
	dailyWriteCounts := []int{2, 0, 3, 1, 4, 2, 5, 1, 3, 6, 2, 4, 3, 5}
	writeTemplates := []string{
		"飞书发票抽取 · 星巴克 ¥42.00（待审草稿）",
		"飞书消息抽取 · 地铁通勤 ¥6.00（待审草稿）",
		"飞书群账单 · 盒马鲜生 ¥128.50（待审草稿）",
		"飞书截图识别 · 滴滴出行 ¥36.80（待审草稿）",
		"飞书消息抽取 · 瑞幸咖啡 ¥19.90（待审草稿）",
		"飞书机器人 · 美团外卖 ¥58.00（待审草稿）",
		"飞书报销单 · 山姆会员店 ¥318.00（待审草稿）",
		"飞书发票抽取 · 全家便利店 ¥24.50（待审草稿）",
		"飞书群消息 · 京东超市 ¥169.00（待审草稿）",
		"飞书票据识别 · 喜茶 ¥29.00（待审草稿）",
		"飞书自动记账 · Apple iCloud+ ¥68.00（待审草稿）",
		"飞书发票抽取 · 太平洋咖啡 ¥38.00（待审草稿）",
		"飞书消息识别 · 顺丰同城急送 ¥26.00（待审草稿）",
		"飞书票据抽取 · 霸王茶姬 ¥22.00（待审草稿）",
		"飞书群账单 · 叮咚买菜 ¥86.40（待审草稿）",
		"飞书截图识别 · 高德打车 ¥44.20（待审草稿）",
		"飞书消息抽取 · 麦当劳 ¥46.50（待审草稿）",
		"飞书报销单 · 优衣库 ¥299.00（待审草稿）",
		"飞书发票抽取 · 网易严选 ¥139.00（待审草稿）",
		"飞书消息识别 · 菜鸟驿站 ¥12.00（待审草稿）",
		"飞书自动记账 · 中石化加油 ¥360.00（待审草稿）",
		"飞书票据抽取 · 好利来 ¥54.00（待审草稿）",
		"飞书群消息 · 永辉超市 ¥112.80（待审草稿）",
		"飞书截图识别 · 奈雪的茶 ¥31.00（待审草稿）",
	}

	events := make([]demoAgentAuditSeed, 0, 64)
	writeSeq := 0
	for i, writes := range dailyWriteCounts {
		dayOffset := -13 + i
		for w := 0; w < writes; w++ {
			writeSeq++
			hour := 9 + (w*2)%12
			minute := (12 + i*7 + w*11) % 60
			events = append(events, demoAgentAuditSeed{
				dayOffset:   dayOffset,
				hour:        hour,
				minute:      minute,
				useFeishu:   true,
				action:      app.ActionEntryRecord,
				permission:  "D",
				resourceRef: fmt.Sprintf("led_demo_ag_%02d", writeSeq),
				summary:     writeTemplates[(writeSeq-1)%len(writeTemplates)],
			})
		}
	}

	// Companion attachment archives and Claude Desktop MCP read/analysis queries across the 14-day window.
	events = append(events,
		demoAgentAuditSeed{-12, 14, 10, false, "ledger.query", "R", "ledger_2026_11", "查询近 30 日餐饮与通勤支出明细"},
		demoAgentAuditSeed{-11, 12, 36, true, "attachment.attach", "D", "att_demo_ag_02", "归档飞书电子小票至本地凭证库（已清 EXIF）"},
		demoAgentAuditSeed{-10, 19, 5, false, "subscription.inspect", "R", "sub_demo_icloud", "核对本月待续费订阅与周期账单"},
		demoAgentAuditSeed{-9, 20, 15, false, "budget.analyze", "R", "bud_demo_dining", "分析餐饮与咖啡月度预算消耗节奏"},
		demoAgentAuditSeed{-7, 17, 41, true, "attachment.attach", "D", "att_demo_ag_05", "抓取归档山姆电子发票原图"},
		demoAgentAuditSeed{-6, 11, 20, false, "cashflow.summary", "R", "cashflow_2026_11", "汇总本月现金流瀑布与自由结余"},
		demoAgentAuditSeed{-5, 21, 15, false, "ledger.query", "R", "ledger_pending", "检查待人工复核队列与缺凭证记录"},
		demoAgentAuditSeed{-4, 20, 40, false, "balance.snapshot", "R", "acc_demo_cmb", "读取多账户实时余额与净值结构"},
		demoAgentAuditSeed{-3, 14, 26, true, "attachment.attach", "D", "att_demo_ag_09", "归档飞书聊天小票截图（SHA-256 校验通过）"},
		demoAgentAuditSeed{-2, 10, 30, false, "budget.analyze", "R", "bud_demo_overall", "生成近 7 日预算偏差与异常消费摘要"},
		demoAgentAuditSeed{-1, 16, 20, false, "subscription.inspect", "R", "sub_demo_apple", "对比近两期固定订阅扣款波动"},
		demoAgentAuditSeed{0, 14, 30, false, "cashflow.summary", "R", "cashflow_mtd", "实时汇总本月已确认支出与储蓄率"},
	)

	sort.SliceStable(events, func(i, j int) bool {
		if events[i].dayOffset != events[j].dayOffset {
			return events[i].dayOffset < events[j].dayOffset
		}
		if events[i].hour != events[j].hour {
			return events[i].hour < events[j].hour
		}
		return events[i].minute < events[j].minute
	})

	ctx := context.Background()
	return st.WithTx(ctx, func(tx *sql.Tx) error {
		w := app.SQLAuditWriter{}
		hashOf := func(tag string) string {
			sum := sha256.Sum256([]byte(tag))
			return "sha256:" + hex.EncodeToString(sum[:])
		}
		vaultLifecycle := []app.AuditRecord{
			{
				ActorID:        "local-user",
				ActorType:      "user",
				Entrypoint:     "webview",
				Action:         desktop.AuditActionAgentAuthInit,
				PermissionUsed: "C",
				ResourceRefs:   []string{"agent_vault"},
				EvidenceRefs:   []string{"初始化演示沙盒加密保险箱"},
				AfterHash:      hashOf("demo-vault-init"),
				OccurredAt:     today.AddDate(0, 0, -20).Add(10 * time.Hour).Format(time.RFC3339),
			},
			{
				ActorID:        "local-user",
				ActorType:      "user",
				Entrypoint:     "webview",
				Action:         desktop.AuditActionAgentAuthKeyCreate,
				PermissionUsed: "C",
				ResourceRefs:   []string{"agent_key:" + feishuKey.Key.KeyID},
				EvidenceRefs:   []string{"签发飞书 · DeepSeek 记账助手 (dsh) 密钥"},
				AfterHash:      hashOf("demo-key-feishu"),
				OccurredAt:     today.AddDate(0, 0, -18).Add(11*time.Hour + 15*time.Minute).Format(time.RFC3339),
			},
			{
				ActorID:        "local-user",
				ActorType:      "user",
				Entrypoint:     "webview",
				Action:         desktop.AuditActionAgentAuthKeyCreate,
				PermissionUsed: "C",
				ResourceRefs:   []string{"agent_key:" + claudeKey.Key.KeyID},
				EvidenceRefs:   []string{"签发 Claude Desktop · 财务分析 MCP 密钥"},
				AfterHash:      hashOf("demo-key-claude"),
				OccurredAt:     today.AddDate(0, 0, -16).Add(15*time.Hour + 30*time.Minute).Format(time.RFC3339),
			},
		}
		for _, rec := range vaultLifecycle {
			if _, err := w.Append(ctx, tx, rec); err != nil {
				return err
			}
		}

		for i, ev := range events {
			actorID := claudeKey.Key.KeyID
			entrypoint := "mcp"
			if ev.useFeishu {
				actorID = feishuKey.Key.KeyID
				entrypoint = "cli"
			}
			ts := today.AddDate(0, 0, ev.dayOffset).Add(time.Duration(ev.hour)*time.Hour + time.Duration(ev.minute)*time.Minute)
			if _, err := w.Append(ctx, tx, app.AuditRecord{
				ActorID:        actorID,
				ActorType:      "agent",
				Entrypoint:     entrypoint,
				Action:         ev.action,
				PermissionUsed: ev.permission,
				ResourceRefs:   []string{ev.resourceRef},
				EvidenceRefs:   []string{ev.summary},
				AfterHash:      hashOf(fmt.Sprintf("demo-agent-event-%02d-%s", i, ev.resourceRef)),
				OccurredAt:     ts.Format(time.RFC3339),
			}); err != nil {
				return err
			}
		}
		return nil
	})
}

type previewAgentAuth struct{ s *previewServer }

func (a previewAgentAuth) activeNow() time.Time {
	a.s.mu.RLock()
	ds, clk := a.s.dataset, a.s.clock
	a.s.mu.RUnlock()
	if ds == desktop.DatasetDemo {
		return a.s.demo.AsOf().In(model.Shanghai)
	}
	return clk().In(model.Shanghai)
}

func (a previewAgentAuth) vaultDir() string {
	a.s.mu.RLock()
	defer a.s.mu.RUnlock()
	return a.s.vaultDir
}

func (a previewAgentAuth) Status() (agentauth.VaultStatus, error) {
	dir := a.vaultDir()
	if dir == "" {
		return agentauth.VaultStatus{Keys: []agentauth.AgentKeySummary{}, IndexValid: true, ReadOnly: a.s.Dataset() == desktop.DatasetDemo}, nil
	}
	st, err := agentauth.Status(dir, a.activeNow())
	if err != nil {
		return agentauth.VaultStatus{}, app.MapError(err)
	}
	if a.s.Dataset() == desktop.DatasetDemo {
		st.ReadOnly = true
	}
	if len(st.Keys) > 0 {
		if db, serr := a.s.Store(); serr == nil && db != nil {
			type keyUsageAgg struct {
				calls      int64
				lastUsedAt string
			}
			agg := map[string]keyUsageAgg{}
			_ = db.WithReadTx(context.Background(), func(tx *sql.Tx) error {
				rows, qerr := tx.Query(`
					SELECT actor_id, COUNT(*), COALESCE(MAX(occurred_at), '')
					FROM audit_events
					WHERE actor_type = 'agent' OR entrypoint IN ('cli', 'mcp')
					GROUP BY actor_id`)
				if qerr != nil {
					return qerr
				}
				defer rows.Close()
				for rows.Next() {
					var actorID, lastUsed string
					var count int64
					if err := rows.Scan(&actorID, &count, &lastUsed); err == nil {
						agg[strings.TrimSpace(actorID)] = keyUsageAgg{calls: count, lastUsedAt: lastUsed}
					}
				}
				return rows.Err()
			})
			for i := range st.Keys {
				hit, ok := agg[st.Keys[i].KeyID]
				if !ok {
					hit, ok = agg[strings.TrimSpace(st.Keys[i].Name)]
				}
				if ok {
					if hit.calls > st.Keys[i].UseCount {
						st.Keys[i].UseCount = hit.calls
					}
					if hit.lastUsedAt != "" && (st.Keys[i].LastUsedAt == "" || hit.lastUsedAt > st.Keys[i].LastUsedAt) {
						st.Keys[i].LastUsedAt = hit.lastUsedAt
					}
				}
			}
		}
	}
	return st, nil
}

func (a previewAgentAuth) ListKeys() ([]agentauth.AgentKeySummary, error) {
	st, err := a.Status()
	if err != nil {
		return nil, err
	}
	return st.Keys, nil
}

func previewClampUsageDays(days int) int {
	if days == 0 {
		return 14
	}
	if days < 1 {
		return 1
	}
	if days > 90 {
		return 90
	}
	return days
}

func previewParseAuditTime(raw string) (time.Time, string) {
	s := strings.TrimSpace(raw)
	if t, err := time.Parse(time.RFC3339Nano, s); err == nil {
		sh := t.In(model.Shanghai)
		return sh, sh.Format(time.DateOnly)
	}
	if t, err := time.Parse(time.RFC3339, s); err == nil {
		sh := t.In(model.Shanghai)
		return sh, sh.Format(time.DateOnly)
	}
	if len(s) >= 10 {
		if t, err := time.ParseInLocation(time.DateOnly, s[:10], model.Shanghai); err == nil {
			return t, s[:10]
		}
	}
	return time.Time{}, ""
}

func previewInferAuditEntity(action, resourceRefsJSON string) (entityType, entityID string) {
	var refs []string
	if strings.TrimSpace(resourceRefsJSON) != "" {
		_ = json.Unmarshal([]byte(resourceRefsJSON), &refs)
	}
	if len(refs) > 0 {
		entityID = strings.TrimSpace(refs[0])
	}
	switch {
	case strings.HasPrefix(entityID, "led_"):
		entityType = "entry"
	case strings.HasPrefix(entityID, "sub_"):
		entityType = "subscription"
	case strings.HasPrefix(entityID, "acc_"):
		entityType = "account"
	case strings.HasPrefix(entityID, "att_"):
		entityType = "attachment"
	case strings.HasPrefix(entityID, "bud_"):
		entityType = "budget"
	default:
		if prefix, _, ok := strings.Cut(strings.TrimSpace(action), "."); ok && prefix != "" {
			entityType = prefix
		} else {
			entityType = "agent"
		}
	}
	return entityType, entityID
}

func previewIsAgentWriteAction(action string) bool {
	switch strings.ToLower(strings.TrimSpace(action)) {
	case app.ActionEntryRecord, "entry.create", app.ActionEntryReverse:
		return true
	default:
		return false
	}
}

func (a previewAgentAuth) GetUsageStats(days int) (desktop.AgentUsageStats, error) {
	days = previewClampUsageDays(days)
	now := a.activeNow()
	today := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, model.Shanghai)

	series := make([]desktop.AgentDailyUsage, days)
	dateIndex := make(map[string]int, days)
	for i := 0; i < days; i++ {
		d := today.AddDate(0, 0, -(days - 1 - i)).Format(time.DateOnly)
		series[i] = desktop.AgentDailyUsage{Date: d}
		dateIndex[d] = i
	}

	out := desktop.AgentUsageStats{
		DailySeries:    series,
		ByKey:          []desktop.AgentKeyUsage{},
		RecentActivity: []desktop.AgentActivityItem{},
	}

	vaultStatus, err := a.Status()
	if err != nil {
		return desktop.AgentUsageStats{}, err
	}
	out.KillSwitch = vaultStatus.Policy.KillSwitch
	out.RequireMCPKey = vaultStatus.Policy.RequireMCPKey
	out.RequireCLIKey = vaultStatus.Policy.RequireCLIKey

	keyIndexByID := make(map[string]int, len(vaultStatus.Keys))
	keyIndexByName := make(map[string]int, len(vaultStatus.Keys))
	keyLastTime := make([]time.Time, len(vaultStatus.Keys))
	out.ByKey = make([]desktop.AgentKeyUsage, 0, len(vaultStatus.Keys))
	for i, k := range vaultStatus.Keys {
		switch k.Status {
		case agentauth.KeyStatusActive:
			out.ActiveKeys++
		case agentauth.KeyStatusPaused:
			out.PausedKeys++
		case agentauth.KeyStatusRevoked:
			out.RevokedKeys++
		}
		out.ByKey = append(out.ByKey, desktop.AgentKeyUsage{
			KeyID:      k.KeyID,
			Name:       k.Name,
			Channel:    k.Channel,
			Status:     k.Status,
			Calls:      k.UseCount,
			LastUsedAt: k.LastUsedAt,
		})
		keyIndexByID[k.KeyID] = i
		if name := strings.TrimSpace(k.Name); name != "" {
			if _, dup := keyIndexByName[name]; !dup {
				keyIndexByName[name] = i
			}
		}
		if t, _ := previewParseAuditTime(k.LastUsedAt); !t.IsZero() {
			keyLastTime[i] = t
		}
	}

	st, err := a.s.Store()
	if err != nil || st == nil {
		return out, nil
	}

	type rawAuditRow struct {
		rowID        int64
		actorID      string
		actorType    string
		entrypoint   string
		action       string
		resourceRefs string
		evidenceRefs string
		occurredAt   string
		ts           time.Time
		day          string
	}
	var auditRows []rawAuditRow

	ctx := context.Background()
	if err := st.WithReadTx(ctx, func(tx *sql.Tx) error {
		if err := tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM ledger_entries WHERE status = 'pending'`).Scan(&out.PendingReviewCount); err != nil {
			return err
		}
		rows, err := tx.QueryContext(ctx, `
			SELECT rowid, actor_id, actor_type, entrypoint, action, resource_refs, evidence_refs, occurred_at
			FROM audit_events
			WHERE actor_type = 'agent' OR entrypoint IN ('cli', 'mcp')
			ORDER BY rowid DESC`)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var r rawAuditRow
			if err := rows.Scan(&r.rowID, &r.actorID, &r.actorType, &r.entrypoint, &r.action, &r.resourceRefs, &r.evidenceRefs, &r.occurredAt); err != nil {
				return err
			}
			r.ts, r.day = previewParseAuditTime(r.occurredAt)
			auditRows = append(auditRows, r)
		}
		return rows.Err()
	}); err != nil {
		return desktop.AgentUsageStats{}, app.MapError(err)
	}

	sort.Slice(auditRows, func(i, j int) bool {
		if !auditRows[i].ts.Equal(auditRows[j].ts) {
			return auditRows[i].ts.After(auditRows[j].ts)
		}
		return auditRows[i].rowID > auditRows[j].rowID
	})

	window7dStart := today.AddDate(0, 0, -6).Format(time.DateOnly)
	todayStr := today.Format(time.DateOnly)
	keyAuditCalls := make([]int64, len(out.ByKey))

	for _, r := range auditRows {
		isWrite := previewIsAgentWriteAction(r.action)

		if r.day != "" {
			if idx, ok := dateIndex[r.day]; ok {
				out.DailySeries[idx].Calls++
				if isWrite {
					out.DailySeries[idx].EntriesWritten++
				}
			}
			if r.day >= window7dStart && r.day <= todayStr {
				out.TotalCalls7d++
				if isWrite {
					out.EntriesWritten7d++
				}
			}
		}

		trimmedActor := strings.TrimSpace(r.actorID)
		keyIdx, matched := keyIndexByID[trimmedActor]
		if !matched {
			keyIdx, matched = keyIndexByID[strings.TrimPrefix(trimmedActor, "agent_key:")]
		}
		if !matched {
			keyIdx, matched = keyIndexByName[trimmedActor]
		}
		actorLabel := trimmedActor
		if matched {
			actorLabel = out.ByKey[keyIdx].Name
			keyAuditCalls[keyIdx]++
			if isWrite {
				out.ByKey[keyIdx].EntriesWritten++
			}
			if !r.ts.IsZero() && (keyLastTime[keyIdx].IsZero() || r.ts.After(keyLastTime[keyIdx])) {
				keyLastTime[keyIdx] = r.ts
				out.ByKey[keyIdx].LastUsedAt = r.occurredAt
			}
		}

		if len(out.RecentActivity) < 25 {
			entityType, entityID := previewInferAuditEntity(r.action, r.resourceRefs)
			var evidence []string
			if strings.TrimSpace(r.evidenceRefs) != "" {
				_ = json.Unmarshal([]byte(r.evidenceRefs), &evidence)
			}
			summary := fmt.Sprintf("%s · %s (%s)", actorLabel, r.action, r.entrypoint)
			if len(evidence) > 0 && strings.TrimSpace(evidence[0]) != "" && evidence[0] != r.action {
				summary = fmt.Sprintf("%s · %s", actorLabel, strings.TrimSpace(evidence[0]))
			} else if entityID != "" {
				summary = fmt.Sprintf("%s · %s (%s/%s)", r.action, entityID, r.entrypoint, actorLabel)
			}
			out.RecentActivity = append(out.RecentActivity, desktop.AgentActivityItem{
				Action:     r.action,
				EntityType: entityType,
				EntityID:   entityID,
				CreatedAt:  r.occurredAt,
				Summary:    summary,
			})
		}
	}

	for i := range out.ByKey {
		if keyAuditCalls[i] > out.ByKey[i].Calls {
			out.ByKey[i].Calls = keyAuditCalls[i]
		}
	}

	return out, nil
}

func (ps previewStore) ListBackups() ([]desktop.StoreBackupRecord, error) {
	st, err := ps.s.Store()
	if err != nil || st == nil {
		return []desktop.StoreBackupRecord{}, nil
	}
	entries, err := store.ListBackups(st.Path())
	if err != nil {
		return nil, app.NewError(model.CodeStorageUnavailable, true, err.Error())
	}
	out := make([]desktop.StoreBackupRecord, 0, len(entries))
	for _, entry := range entries {
		rowCounts := entry.RowCounts
		if rowCounts == nil {
			rowCounts = map[string]int64{}
		}
		out = append(out, desktop.StoreBackupRecord{
			File:          entry.File,
			Path:          entry.Path,
			CreatedAt:     entry.CreatedAt.In(model.Shanghai).Format(time.RFC3339),
			Bytes:         entry.Bytes,
			SchemaVersion: entry.SchemaVersion,
			SHA256:        entry.SHA256,
			AppVersion:    entry.AppVersion,
			Kind:          entry.Kind,
			RowCounts:     rowCounts,
			DomainCounts:  maps.Clone(entry.DomainCounts),
			AuditHeadHash: entry.AuditHeadHash,
		})
	}
	return out, nil
}

type previewWorkspace struct{ s *previewServer }

func (w previewWorkspace) Info() (WorkspaceInfo, error) {
	w.s.mu.RLock()
	ds, st, clk := w.s.dataset, w.s.st, w.s.clock
	w.s.mu.RUnlock()
	asOf := clk().In(model.Shanghai)
	if ds == desktop.DatasetDemo {
		asOf = w.s.demo.AsOf()
	}
	n := 0
	if st != nil {
		var err error
		if n, err = st.CountEntries(); err != nil {
			return WorkspaceInfo{}, err
		}
	}
	return WorkspaceInfo{
		Dataset: ds, AsOf: asOf.Format(time.RFC3339), Timezone: "Asia/Shanghai",
		Datasets:  []model.DatasetInfo{{Key: "real", Label: "真实数据", Description: "SQLite 隔离预览账本", EntryCount: n}, w.s.demo.Info()},
		GoVersion: runtime.Version(), Platform: runtime.GOOS + "/" + runtime.GOARCH,
	}, nil
}

func (w previewWorkspace) SetDataset(key string) (WorkspaceInfo, error) {
	if key != desktop.DatasetDemo && key != desktop.DatasetReal {
		return WorkspaceInfo{}, app.NewError(app.CodeInvalidArgument, false, fmt.Sprintf("unknown dataset %q", key))
	}
	w.s.mu.Lock()
	w.s.dataset = key
	w.s.mu.Unlock()
	return w.Info()
}

func (w previewWorkspace) PersonalBrief() (PersonalBrief, error) {
	r, asOf := w.s.activeReader()
	d, err := r.Dataset(asOf)
	if err != nil {
		return PersonalBrief{}, err
	}
	info, err := w.Info()
	if err != nil {
		return PersonalBrief{}, err
	}
	today := d.Today()
	attention := make([]string, 0, 2)
	if today.Data.Pending.Count > 0 {
		attention = append(attention, "有待确认账目")
	}
	if len(today.Meta.Warnings) > 0 {
		attention = append(attention, today.Meta.Warnings[0])
	}
	return PersonalBrief{
		Workspace: info, Today: today, ConfirmedSpend: today.Data.Mtd, PendingCount: today.Data.Pending.Count,
		TopAttention: attention, Warnings: append([]string(nil), today.Meta.Warnings...),
		Refs: append([]string(nil), today.Meta.SourceRefs...), Formula: today.Meta.FormulaID + "/" + today.Meta.FormulaVersion,
		DataScope: today.Meta.DataScope,
	}, nil
}

type previewWorkspaceEnvelope struct{ s *previewServer }

func (w previewWorkspaceEnvelope) Info() model.Envelope[WorkspaceInfo] {
	info, err := (previewWorkspace{w.s}).Info()
	if err != nil {
		return ledger.ReadError[WorkspaceInfo](w.s.Clock()(), "workspace", "workspace-v1", err)
	}
	return model.Envelope[WorkspaceInfo]{
		RequestID: model.NewRequestID(), State: model.StateComplete, Data: &info,
		AsOf: info.AsOf, Timezone: info.Timezone, DataScope: "workspace; dataset=" + info.Dataset,
		Coverage: model.EmptyCoverage(), Formula: "workspace-v1", Refs: []string{}, Warnings: []string{},
	}
}

type previewLedgerEnvelope struct{ s *previewServer }

func (l previewLedgerEnvelope) Today() model.Envelope[model.LedgerTodayPayload] {
	r, asOf := l.s.activeReader()
	return ledger.TodayEnvelope(r, asOf)
}
func (l previewLedgerEnvelope) MonthSpend() model.Envelope[model.MtdPayload] {
	r, asOf := l.s.activeReader()
	return ledger.Query(r, asOf, ledger.ConfirmedScope, (*ledger.Dataset).ContractMonthSpend)
}
func (l previewLedgerEnvelope) MonthlyTrend() model.Envelope[[]model.MonthPoint] {
	r, asOf := l.s.activeReader()
	return ledger.Query(r, asOf, ledger.ConfirmedScope, (*ledger.Dataset).ContractMonthlyTrend)
}
func (l previewLedgerEnvelope) Compare() model.Envelope[model.Comparison] {
	r, asOf := l.s.activeReader()
	return ledger.Query(r, asOf, "ledger", (*ledger.Dataset).ContractComparison)
}
func (l previewLedgerEnvelope) DailyExpense() model.Envelope[[]model.DailyPoint] {
	r, asOf := l.s.activeReader()
	return ledger.Query(r, asOf, "ledger", (*ledger.Dataset).ContractDaily)
}
func (l previewLedgerEnvelope) WeeklyExpense() model.Envelope[[]model.WeekPoint] {
	r, asOf := l.s.activeReader()
	return ledger.Query(r, asOf, "ledger", (*ledger.Dataset).ContractWeekly)
}
func (l previewLedgerEnvelope) CategoryBreakdown() model.Envelope[[]model.CategoryShare] {
	r, asOf := l.s.activeReader()
	return ledger.Query(r, asOf, "ledger", (*ledger.Dataset).ContractCategories)
}
func (l previewLedgerEnvelope) PendingQueue() model.Envelope[model.ReviewPayload] {
	r, asOf := l.s.activeReader()
	return ledger.Query(r, asOf, "ledger", (*ledger.Dataset).ContractPending)
}
func (l previewLedgerEnvelope) Entries(from, to, status string, limit int) model.Envelope[model.LedgerEntriesPayload] {
	r, asOf := l.s.activeReader()
	return ledger.Query(r, asOf, "ledger", func(d *ledger.Dataset) model.Envelope[model.LedgerEntriesPayload] {
		return d.ContractEntries(from, to, status, limit)
	})
}

func resolveStaticDir(staticFlag, distFlag string) string {
	if strings.TrimSpace(staticFlag) != "" {
		return strings.TrimSpace(staticFlag)
	}
	return strings.TrimSpace(distFlag)
}

func main() {
	defaultAddr := os.Getenv("YUNSHU_PREVIEW_ADDR")
	if defaultAddr == "" {
		defaultAddr = "127.0.0.1:18421"
	}
	addr := flag.String("addr", defaultAddr, "HTTP listen address")
	staticDir := flag.String("static", "", "directory containing built frontend static files")
	distDir := flag.String("dist", "./dist", "directory containing built frontend static files (legacy alias for --static)")
	dataset := flag.String("dataset", desktop.DatasetDemo, "initial dataset: demo or real")
	seed := flag.Bool("seed", true, "seed isolated preview SQLite DB with demo ledger data")
	wallClock := flag.Bool("wall-clock", false, "use current wall clock instead of demo reference date")
	flag.Parse()

	resolvedStatic := resolveStaticDir(*staticDir, *distDir)
	srv, err := newPreviewServer(previewConfig{
		distDir:         resolvedStatic,
		initialDataset:  *dataset,
		seedDemo:        *seed,
		useWallClock:    *wallClock,
		isolateVaultEnv: strings.TrimSpace(os.Getenv("YUNSHU_AGENT_VAULT_DIR")) == "",
	})
	if err != nil {
		log.Fatal(err)
	}
	defer srv.Close()

	ln, err := net.Listen("tcp", *addr)
	if err != nil {
		log.Fatal(err)
	}
	httpSrv := &http.Server{Handler: srv.Handler(), ReadHeaderTimeout: 10 * time.Second}
	go func() {
		sigCh := make(chan os.Signal, 1)
		signal.Notify(sigCh, syscall.SIGINT, syscall.SIGTERM)
		<-sigCh
		ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		defer cancel()
		_ = httpSrv.Shutdown(ctx)
	}()

	log.Printf("yunshu preview server listening on http://%s (dataset=%s, static=%s, isolated_db=true)", ln.Addr().String(), *dataset, resolvedStatic)
	if err := httpSrv.Serve(ln); err != nil && !errors.Is(err, http.ErrServerClosed) {
		log.Fatal(err)
	}
}
