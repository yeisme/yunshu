package main

import (
	"errors"
	"flag"
	"fmt"
	"log"
	"net"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"strings"
	"sync"
	"syscall"
	"time"

	"context"

	"yunshu/internal/app"
	"yunshu/internal/desktop"
	"yunshu/internal/importsvc"
	"yunshu/internal/model"
	"yunshu/internal/rpcgateway"
	"yunshu/internal/store"
	"yunshu/internal/synchub"
	"yunshu/internal/testfixture"
	previewfixture "yunshu/internal/testfixture/preview"
)

type WorkspaceInfo = rpcgateway.WorkspaceInfo
type PersonalBrief = rpcgateway.PersonalBrief

type previewConfig struct {
	distDir, initialDataset  string
	seedLedger, useWallClock bool
}

type previewServer struct {
	// A reset replaces the SQLite store and its vault as one workspace.
	lifecycle sync.RWMutex
	cfg       previewConfig
	mu        sync.RWMutex

	tmpDir   string
	vaultDir string

	st       *store.Store
	importer *importsvc.Importer
	desktop  *desktop.Service
	clock    func() time.Time
	events   *synchub.EventBroker
	gateway  *rpcgateway.Gateway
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
		cfg.initialDataset = desktop.DatasetReal
	}
	if cfg.initialDataset != desktop.DatasetReal {
		return nil, fmt.Errorf("invalid dataset %q: want real", cfg.initialDataset)
	}
	at := testfixture.LedgerAsOf()
	clock := func() time.Time { return at }
	if cfg.useWallClock {
		clock = time.Now
	}
	s := &previewServer{cfg: cfg, clock: clock, events: synchub.NewEventBroker()}
	s.desktop = desktop.New(s, desktop.WithAgentVaultDir(func() (string, error) {
		s.mu.RLock()
		defer s.mu.RUnlock()
		if s.vaultDir == "" {
			return "", errors.New("preview vault unavailable")
		}
		return s.vaultDir, nil
	}))
	if err := s.resetStore(cfg.initialDataset, cfg.seedLedger); err != nil {
		return nil, err
	}

	gw, err := rpcgateway.New(s, rpcgateway.GatewayOptions{
		DistDir:     cfg.distDir,
		RequireAuth: false,
		AllowReset:  true,
		Events:      s.events,
		WithReadLock: func(fn func()) {
			s.lifecycle.RLock()
			defer s.lifecycle.RUnlock()
			fn()
		},
		ResetFunc: func(dataset string, seed *bool) (WorkspaceInfo, error) {
			ds, doSeed := s.cfg.initialDataset, s.cfg.seedLedger
			if dataset != "" {
				ds = dataset
			}
			if seed != nil {
				doSeed = *seed
			}
			if err := s.resetStore(ds, doSeed); err != nil {
				return WorkspaceInfo{}, err
			}
			return s.workspaceInfo()
		},
	})
	if err != nil {
		s.Close()
		return nil, err
	}
	s.gateway = gw
	return s, nil
}

func (s *previewServer) resetStore(dataset string, seed bool) error {
	s.lifecycle.Lock()
	defer s.lifecycle.Unlock()
	if dataset != desktop.DatasetReal {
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

	if seed {
		if err := st.Seed(testfixture.Ledger().SeedData()); err != nil {
			_ = st.Close()
			_ = os.RemoveAll(tmpDir)
			return err
		}
		if err := previewfixture.SeedPlanning(st); err != nil {
			_ = st.Close()
			_ = os.RemoveAll(tmpDir)
			return fmt.Errorf("seed planning: %w", err)
		}
		if _, _, err = previewfixture.SeedAttachments(st); err != nil {
			_ = st.Close()
			_ = os.RemoveAll(tmpDir)
			return err
		}
		if err := previewfixture.SeedAgentSandbox(st, vaultDir, testfixture.LedgerAsOf()); err != nil {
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
	s.mu.Lock()
	oldStore, oldDir := s.st, s.tmpDir
	s.st, s.tmpDir, s.vaultDir, s.importer =
		st, tmpDir, vaultDir, importsvc.NewImporter(st)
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
	if s.events != nil {
		s.events.Close()
	}
	s.lifecycle.Lock()
	defer s.lifecycle.Unlock()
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

func (s *previewServer) Dataset() string { return desktop.DatasetReal }
func (s *previewServer) Clock() func() time.Time {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.clock
}
func (s *previewServer) Store() (*store.Store, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.st, nil
}
func (s *previewServer) Importer() *importsvc.Importer {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.importer
}
func (s *previewServer) Desktop() *desktop.Service { return s.desktop }
func (s *previewServer) ProfilesDir() string {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return filepath.Join(s.tmpDir, "profiles")
}
func (s *previewServer) DefaultDBPath() string {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return filepath.Join(s.tmpDir, "yunshu.db")
}
func (s *previewServer) AgentVaultDir() string {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.vaultDir
}
func (s *previewServer) WorkspaceDescription() string { return "SQLite 隔离预览账本" }
func (s *previewServer) IsolatedDB() bool             { return true }
func (s *previewServer) ValidateDBPath(dbPath string) error {
	return validateIsolatedDBPath(dbPath)
}
func (s *previewServer) SwitchStore(dbPath string) error {
	next, err := store.OpenStore(dbPath)
	if err != nil {
		return err
	}
	s.mu.Lock()
	old := s.st
	s.st = next
	s.importer = importsvc.NewImporter(next)
	s.mu.Unlock()
	if old != nil && old != next {
		_ = old.Close()
	}
	return nil
}

func (s *previewServer) workspaceInfo() (WorkspaceInfo, error) {
	st, clk := s.st, s.clock
	asOf := clk().In(model.Shanghai)
	n := 0
	if st != nil {
		var err error
		if n, err = st.CountEntries(); err != nil {
			return WorkspaceInfo{}, err
		}
	}
	return WorkspaceInfo{
		Dataset: desktop.DatasetReal,
		AsOf:    asOf.Format(time.RFC3339),
		Datasets: []model.DatasetInfo{{
			Key:         "real",
			Label:       "本地账本",
			Description: s.WorkspaceDescription(),
			EntryCount:  n,
		}},
		Timezone: "Asia/Shanghai",
	}, nil
}

func (s *previewServer) Workspace() (desktop.WorkspaceStatus, error) {
	info, err := s.workspaceInfo()
	return desktop.WorkspaceStatus{Dataset: info.Dataset, AsOf: info.AsOf, Datasets: info.Datasets}, err
}

func (s *previewServer) Handler() http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		p := r.URL.Path
		if p == "/" || p == "/index.html" || p == "/sw.js" {
			w.Header().Set("Cache-Control", "no-store, no-cache, must-revalidate")
			w.Header().Set("Pragma", "no-cache")
		}
		s.gateway.ServeHTTP(w, r)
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
	dataset := flag.String("dataset", desktop.DatasetReal, "SQLite workspace (real)")
	seed := flag.Bool("seed", true, "seed isolated preview SQLite DB with fixture entries")
	wallClock := flag.Bool("wall-clock", false, "use current wall clock instead of fixture reference date")
	flag.Parse()

	resolvedStatic := resolveStaticDir(*staticDir, *distDir)
	srv, err := newPreviewServer(previewConfig{
		distDir:        resolvedStatic,
		initialDataset: *dataset,
		seedLedger:     *seed,
		useWallClock:   *wallClock,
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
