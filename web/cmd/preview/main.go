package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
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
	cfg      previewConfig
	mu       sync.RWMutex
	dataset  string
	demo     *ledger.Dataset
	plan     *planning.Service
	tmpDir   string
	st       *store.Store
	importer *importsvc.Importer
	desktop  *desktop.Service
	clock    func() time.Time
	direct   map[string]any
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
	if err := validateIsolatedDBPath(dbPath); err != nil {
		_ = os.RemoveAll(tmpDir)
		return err
	}
	st, err := store.OpenStore(dbPath)
	if err != nil {
		_ = os.RemoveAll(tmpDir)
		return err
	}
	if seed {
		if err := st.Seed(s.demo.SeedData()); err != nil {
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
		_ = os.Setenv("YUNSHU_AGENT_VAULT_DIR", filepath.Join(tmpDir, "agent-vault"))
	}
	s.mu.Lock()
	oldStore, oldDir := s.st, s.tmpDir
	s.st, s.tmpDir, s.dataset, s.plan, s.importer = st, tmpDir, dataset, planning.DefaultDemo(), importsvc.NewImporter(st)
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
	s.st, s.tmpDir = nil, ""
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
