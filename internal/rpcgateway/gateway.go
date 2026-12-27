package rpcgateway

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"reflect"
	"sort"
	"strings"
	"time"
	"unicode"

	"yunshu/internal/agentrt"
	"yunshu/internal/app"
	"yunshu/internal/desktop"
	"yunshu/internal/importsvc"
	"yunshu/internal/ledger"
	"yunshu/internal/model"
	"yunshu/internal/store"
	"yunshu/internal/synchub"
)

var (
	contextType = reflect.TypeOf((*context.Context)(nil)).Elem()
	errorType   = reflect.TypeOf((*error)(nil)).Elem()
)

// Provider supplies the runtime workspace, SQLite store, importer, and desktop service to the RPC gateway.
type Provider interface {
	Clock() func() time.Time
	Store() (*store.Store, error)
	Importer() *importsvc.Importer
	Desktop() *desktop.Service
	Dataset() string
	ProfilesDir() string
	DefaultDBPath() string
	AgentVaultDir() string
	WorkspaceDescription() string
	IsolatedDB() bool
	SwitchStore(dbPath string) error
	ValidateDBPath(dbPath string) error
}

// GatewayOptions configures authenticated production vs isolated preview modes.
type GatewayOptions struct {
	DistDir           string
	RequireAuth       bool
	AuthFunc          func(r *http.Request) (*synchub.Principal, error)
	AllowReset        bool
	ResetFunc         func(dataset string, seed *bool) (WorkspaceInfo, error)
	AllowedOrigins    []string
	Events            *synchub.EventBroker
	KeepAliveInterval time.Duration
	WithReadLock      func(fn func())
}

// Gateway dispatches /api/rpc/{Service}/{Method}, /api/health, /api/events, optional /api/reset, and static SPA files.
type Gateway struct {
	provider Provider
	opts     GatewayOptions
	direct   map[string]any
}

// New constructs a Gateway backed by provider and opts.
func New(provider Provider, opts GatewayOptions) (*Gateway, error) {
	if provider == nil {
		return nil, fmt.Errorf("%w: provider is required", synchub.ErrInvalidArgument)
	}
	if provider.Clock() == nil {
		return nil, synchub.ErrClockRequired
	}
	if opts.RequireAuth && opts.AuthFunc == nil {
		return nil, fmt.Errorf("%w: AuthFunc is required when RequireAuth=true", synchub.ErrInvalidArgument)
	}
	if opts.KeepAliveInterval <= 0 {
		opts.KeepAliveInterval = 25 * time.Second
	}
	g := &Gateway{
		provider: provider,
		opts:     opts,
	}
	g.direct = map[string]any{
		"Workspace":         gatewayWorkspace{g},
		"WorkspaceEnvelope": gatewayWorkspaceEnvelope{g},
		"LedgerEnvelope":    gatewayLedgerEnvelope{g},
		"Profiles":          gatewayProfiles{g},
		"Store":             gatewayStore{g},
		"AgentAuth":         gatewayAgentAuth{g},
		"Attachments":       gatewayAttachments{g},
	}
	if opts.Events != nil && provider.Desktop() != nil {
		provider.Desktop().SetAgentEventSink(func(ev agentrt.RunEvent) {
			opts.Events.Publish(synchub.Event{
				Type:      "agent_run_event",
				ProfileID: synchub.DefaultProfileID,
				Payload:   ev,
			})
		})
	}
	return g, nil
}

// AllServiceNames returns the sorted list of RPC services exposed by this gateway.
func (g *Gateway) AllServiceNames() []string {
	seen := map[string]struct{}{"Importer": {}}
	for k := range g.direct {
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

func (g *Gateway) withLock(fn func()) {
	if g.opts.WithReadLock != nil {
		g.opts.WithReadLock(fn)
		return
	}
	fn()
}

// ServeHTTP handles /api/* and static SPA routes.
func (g *Gateway) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	g.applyCORS(w, r)
	if r.Method == http.MethodOptions {
		w.WriteHeader(http.StatusNoContent)
		return
	}

	path := r.URL.Path
	switch {
	case path == "/api/health":
		g.withLock(func() { g.handleHealth(w, r) })
	case path == "/api/reset":
		g.handleReset(w, r)
	case path == "/api/events":
		g.handleEvents(w, r)
	case strings.HasPrefix(path, "/api/rpc/"):
		g.withLock(func() { g.handleRPC(w, r) })
	default:
		g.handleStatic(w, r)
	}
}

func (g *Gateway) applyCORS(w http.ResponseWriter, r *http.Request) {
	if len(g.opts.AllowedOrigins) > 0 {
		origin := strings.TrimSpace(r.Header.Get("Origin"))
		for _, allowed := range g.opts.AllowedOrigins {
			if allowed == "*" || (origin != "" && strings.EqualFold(allowed, origin)) {
				if origin != "" {
					w.Header().Set("Access-Control-Allow-Origin", origin)
				} else {
					w.Header().Set("Access-Control-Allow-Origin", allowed)
				}
				w.Header().Set("Access-Control-Allow-Credentials", "true")
				w.Header().Set("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
				w.Header().Set("Access-Control-Allow-Headers", "Content-Type, Authorization, X-Yunshu-CSRF")
				w.Header().Set("Vary", "Origin")
				return
			}
		}
		return
	}
	if !g.opts.RequireAuth {
		w.Header().Set("Access-Control-Allow-Origin", "*")
		w.Header().Set("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
		w.Header().Set("Access-Control-Allow-Headers", "Content-Type")
	}
}

func (g *Gateway) authenticate(w http.ResponseWriter, r *http.Request) (*synchub.Principal, bool) {
	if !g.opts.RequireAuth {
		return nil, true
	}
	p, err := g.opts.AuthFunc(r)
	if err == nil {
		return p, true
	}
	switch {
	case errors.Is(err, synchub.ErrDeviceRevoked):
		writeRPCError(w, http.StatusUnauthorized, synchub.CodeDeviceRevoked, "device or session has been revoked")
	case errors.Is(err, synchub.ErrCSRFRequired):
		writeRPCError(w, http.StatusForbidden, synchub.CodeAuthInvalid, "missing X-Yunshu-CSRF header")
	default:
		writeRPCError(w, http.StatusUnauthorized, synchub.CodeAuthInvalid, "authentication required")
	}
	return nil, false
}

func (g *Gateway) handleHealth(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeRPCError(w, http.StatusMethodNotAllowed, app.CodeInvalidArgument, "method not allowed")
		return
	}
	info, _ := (gatewayWorkspace{g}).Info()
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":          true,
		"dataset":     g.provider.Dataset(),
		"isolated_db": g.provider.IsolatedDB(),
		"as_of":       info.AsOf,
		"services":    g.AllServiceNames(),
	})
}

func (g *Gateway) handleReset(w http.ResponseWriter, r *http.Request) {
	if !g.opts.AllowReset || g.opts.ResetFunc == nil {
		writeRPCError(w, http.StatusNotFound, app.CodeNotFound, "reset endpoint is disabled")
		return
	}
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
	info, err := g.opts.ResetFunc(req.Dataset, req.Seed)
	if err != nil {
		code := app.ErrorCode(err)
		writeRPCError(w, httpStatusForCode(code), code, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"result": info})
}

func (g *Gateway) handleEvents(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeRPCError(w, http.StatusMethodNotAllowed, app.CodeInvalidArgument, "method not allowed")
		return
	}
	p, ok := g.authenticate(w, r)
	if !ok {
		return
	}
	flusher, ok := w.(http.Flusher)
	if !ok {
		writeRPCError(w, http.StatusInternalServerError, synchub.CodeInternal, "streaming unsupported")
		return
	}

	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("Connection", "keep-alive")
	w.Header().Set("X-Accel-Buffering", "no")
	w.WriteHeader(http.StatusOK)
	_, _ = io.WriteString(w, ": connected\n\n")
	flusher.Flush()

	if g.opts.Events == nil {
		ticker := time.NewTicker(g.opts.KeepAliveInterval)
		defer ticker.Stop()
		for {
			select {
			case <-r.Context().Done():
				return
			case <-ticker.C:
				_, _ = io.WriteString(w, ": keepalive\n\n")
				flusher.Flush()
			}
		}
	}

	ch, unsub := g.opts.Events.Subscribe("")
	defer unsub()

	ticker := time.NewTicker(g.opts.KeepAliveInterval)
	defer ticker.Stop()

	for {
		select {
		case <-r.Context().Done():
			return
		case <-g.opts.Events.Done():
			return
		case <-ticker.C:
			_, _ = io.WriteString(w, ": keepalive\n\n")
			flusher.Flush()
		case ev, open := <-ch:
			if !open {
				return
			}
			// Only deliver device_revoked to the actually revoked device so unrelated
			// browser/PWA sessions stay connected.
			if ev.Type == synchub.EventDeviceRevoked {
				if p == nil || ev.DeviceID != p.DeviceID {
					continue
				}
			}
			data, err := json.Marshal(ev.Payload)
			if err != nil {
				continue
			}
			_, _ = fmt.Fprintf(w, "event: %s\ndata: %s\n\n", ev.Type, data)
			flusher.Flush()
			if ev.Type == synchub.EventDeviceRevoked {
				return
			}
		}
	}
}

func (g *Gateway) handleRPC(w http.ResponseWriter, r *http.Request) {
	principal, ok := g.authenticate(w, r)
	if !ok {
		return
	}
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
	res, status, code, mutated, callErr := g.dispatch(r.Context(), serviceName, methodName, rawArgs)
	if callErr != nil {
		writeRPCError(w, status, code, callErr.Error())
		return
	}
	if mutated && g.opts.Events != nil {
		devID := ""
		if principal != nil {
			devID = principal.DeviceID
		}
		g.opts.Events.Publish(synchub.Event{
			Type:      synchub.EventWorkspaceChanged,
			ProfileID: synchub.DefaultProfileID,
			DeviceID:  devID,
			Payload: map[string]any{
				"source":    "rpc",
				"service":   serviceName,
				"method":    methodName,
				"device_id": devID,
			},
		})
	}
	writeJSON(w, http.StatusOK, map[string]any{"result": res})
}

func (g *Gateway) handleStatic(w http.ResponseWriter, r *http.Request) {
	if strings.HasPrefix(r.URL.Path, "/api/") {
		writeRPCError(w, http.StatusNotFound, app.CodeNotFound, "unknown API endpoint")
		return
	}
	distDir := strings.TrimSpace(g.opts.DistDir)
	indexPath := filepath.Join(distDir, "index.html")
	if distDir == "" {
		g.writeNoStaticHint(w)
		return
	}
	if _, err := os.Stat(indexPath); err != nil {
		g.writeNoStaticHint(w)
		return
	}
	cleanRel := strings.TrimPrefix(filepath.Clean("/"+r.URL.Path), "/")
	full := filepath.Join(distDir, cleanRel)
	if rel, err := filepath.Rel(distDir, full); err == nil && rel != ".." && !strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
		if info, err := os.Stat(full); err == nil && !info.IsDir() {
			if strings.HasPrefix(r.URL.Path, "/assets/") || strings.HasPrefix(r.URL.Path, "/fonts/") {
				w.Header().Set("Cache-Control", "public, max-age=300, immutable")
			}
			switch {
			case strings.HasSuffix(full, ".woff2"):
				w.Header().Set("Content-Type", "font/woff2")
			case strings.HasSuffix(full, "manifest.webmanifest"):
				w.Header().Set("Content-Type", "application/manifest+json; charset=utf-8")
			case filepath.Base(full) == "sw.js":
				w.Header().Set("Content-Type", "application/javascript; charset=utf-8")
				w.Header().Set("Cache-Control", "no-cache")
			}
			http.ServeFile(w, r, full)
			return
		}
	}
	http.ServeFile(w, r, indexPath)
}

func (g *Gateway) writeNoStaticHint(w http.ResponseWriter) {
	svcName := "yunshu-preview"
	if g.opts.RequireAuth {
		svcName = "yunshu-gateway"
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"service": svcName,
		"health":  "/api/health",
		"rpc":     "POST /api/rpc/{Service}/{Method}",
		"hint":    "static dist not found; run `bun run build` in web/ or proxy /api/* from Vite dev server",
	})
}

func (g *Gateway) activeReader() (ledger.Reader, time.Time) {
	st, err := g.provider.Store()
	clk := g.provider.Clock()
	if err != nil || st == nil {
		return ledger.ReaderFunc(func(time.Time) (*ledger.Dataset, error) {
			return nil, app.NewError(model.CodeStorageUnavailable, true, "SQLite 账本尚未就绪")
		}), clk()
	}
	return st, clk()
}

func (g *Gateway) dispatch(ctx context.Context, serviceName, methodName string, rawArgs []json.RawMessage) (any, int, string, bool, error) {
	var target any
	targetMethod := methodName
	mutated := false

	switch {
	case serviceName == "Importer":
		target = g.provider.Importer()
		if strings.HasPrefix(methodName, "Import") || strings.HasPrefix(methodName, "Commit") {
			mutated = true
		}
	case g.direct[serviceName] != nil && reflect.ValueOf(g.direct[serviceName]).MethodByName(methodName).IsValid():
		target = g.direct[serviceName]
		if serviceName == "Profiles" && methodName != "ListProfiles" {
			mutated = true
		}
	case serviceName == "Ledger" && isLedgerReadMethod(methodName):
		r, asOf := g.activeReader()
		ds, err := r.Dataset(asOf)
		if err != nil {
			code := app.ErrorCode(err)
			return nil, httpStatusForCode(code), code, false, err
		}
		target = ds
	case serviceRoutes[serviceName][methodName] != "":
		spec := serviceRoutes[serviceName][methodName]
		switch {
		case strings.HasPrefix(spec, "r:"):
			a, err := g.provider.Desktop().ReadApp()
			if err != nil {
				code := app.ErrorCode(err)
				return nil, httpStatusForCode(code), code, false, err
			}
			target, targetMethod = a, spec[2:]
		case strings.HasPrefix(spec, "w:"):
			a, err := g.provider.Desktop().WriteApp()
			if err != nil {
				code := app.ErrorCode(err)
				return nil, httpStatusForCode(code), code, false, err
			}
			target, targetMethod = a, spec[2:]
			mutated = true
		default:
			target, targetMethod = g.provider.Desktop(), spec
		}
	case desktopFallbackServices[serviceName] && reflect.ValueOf(g.provider.Desktop()).MethodByName(methodName).IsValid():
		target = g.provider.Desktop()
		if isLikelyWriteMethod(methodName) {
			mutated = true
		}
	default:
		if g.direct[serviceName] == nil && serviceRoutes[serviceName] == nil && !desktopFallbackServices[serviceName] {
			return nil, http.StatusNotFound, app.CodeNotFound, false, fmt.Errorf("unknown service %q", serviceName)
		}
		return nil, http.StatusNotFound, app.CodeNotFound, false, fmt.Errorf("unknown method %s.%s", serviceName, methodName)
	}

	res, status, code, err := invokeReflect(ctx, target, targetMethod, rawArgs)
	return res, status, code, mutated && err == nil, err
}

func isLikelyWriteMethod(name string) bool {
	for _, prefix := range []string{"Create", "Update", "Edit", "Void", "Confirm", "Record", "Save", "Delete", "Remove", "Upsert", "Attach", "Set", "Pause", "Cancel", "Archive", "Restore", "Merge", "Reorder", "Apply", "Revoke", "Rotate"} {
		if strings.HasPrefix(name, prefix) {
			return true
		}
	}
	return false
}

func invokeReflect(ctx context.Context, target any, methodName string, rawArgs []json.RawMessage) (any, int, string, error) {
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
