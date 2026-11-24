package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"syscall"
	"time"

	"yunshu/server/internal/auth"
	"yunshu/server/internal/httpmw"
	"yunshu/server/internal/store"
	syncsvc "yunshu/server/internal/sync"
)

const (
	serviceName    = "yunshud"
	serviceVersion = "0.1.0"
	defaultAddr    = "127.0.0.1:8787"
)

// Server bundles all services and the configured HTTP handler for yunshud.
type Server struct {
	Store       *store.Store
	Auth        *auth.Service
	Sync        *syncsvc.Service
	RateLimiter *httpmw.RateLimiter
	Handler     http.Handler
}

// NewServer constructs the full yunshud HTTP handler tree with security middleware.
func NewServer(st *store.Store, logger *slog.Logger) *Server {
	if logger == nil {
		logger = slog.New(slog.NewJSONHandler(os.Stdout, &slog.HandlerOptions{Level: slog.LevelInfo}))
	}
	authSvc := auth.NewService(st)
	syncSvc := syncsvc.NewService(st)
	authHandler := auth.NewHandler(authSvc)
	syncHandler := syncsvc.NewHandler(syncSvc)
	rateLimiter := httpmw.NewRateLimiter(httpmw.DefaultRateLimitPerMinute, time.Minute, st.Now)

	bearer := httpmw.RequireBearer(authSvc)
	authed := func(h http.HandlerFunc) http.Handler {
		// Authenticate first so rate limiter keys by user_id (60 req/min per user).
		return bearer(rateLimiter.Middleware(h))
	}
	public := func(h http.HandlerFunc) http.Handler {
		return rateLimiter.Middleware(h)
	}

	mux := http.NewServeMux()

	// Health check (loopback-only, unauthenticated).
	mux.HandleFunc("/healthz", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			httpmw.WriteError(w, r, http.StatusMethodNotAllowed, "YUNSHU_METHOD_NOT_ALLOWED", "GET required", false)
			return
		}
		if err := st.Ping(r.Context()); err != nil {
			httpmw.WriteError(w, r, http.StatusServiceUnavailable, "YUNSHU_STORAGE_UNAVAILABLE", "database ping failed", true)
			return
		}
		ver, _ := st.SchemaVersion(r.Context())
		httpmw.WriteJSON(w, http.StatusOK, map[string]any{
			"ok":             true,
			"service":        serviceName,
			"version":        serviceVersion,
			"schema_version": ver,
			"time":           store.FormatTime(st.Now()),
		})
	})

	// Public auth endpoints (/v1/auth/*).
	mux.Handle("/v1/auth/register", public(authHandler.HandleRegister))
	mux.Handle("/v1/auth/login", public(authHandler.HandleLogin))
	mux.Handle("/v1/auth/refresh", public(authHandler.HandleRefresh))
	mux.Handle("/v1/auth/email-tokens/consume", public(authHandler.HandleConsumeEmailToken))

	// Authenticated auth endpoints (require valid Bearer token).
	mux.Handle("/v1/auth/logout", authed(authHandler.HandleLogout))
	mux.Handle("/v1/auth/password", authed(authHandler.HandleChangePassword))
	mux.Handle("/v1/auth/sessions", authed(authHandler.HandleListSessions))
	mux.Handle("/v1/auth/sessions/revoke", authed(authHandler.HandleRevokeSession))

	// Sync endpoints (all require valid Bearer token).
	mux.Handle("/v1/sync/push", authed(syncHandler.HandlePush))
	mux.Handle("/v1/sync/pull", authed(syncHandler.HandlePull))
	mux.Handle("/v1/sync/state", authed(syncHandler.HandleState))

	// Outer middleware: secret-safe request logger + 1 MiB body limit.
	var handler http.Handler = mux
	handler = httpmw.BodyLimit(httpmw.MaxRequestBodyBytes)(handler)
	handler = httpmw.RequestLogger(logger)(handler)

	return &Server{
		Store:       st,
		Auth:        authSvc,
		Sync:        syncSvc,
		RateLimiter: rateLimiter,
		Handler:     handler,
	}
}

func defaultDBPath() string {
	if v := os.Getenv("YUNSHUD_DB"); v != "" {
		return v
	}
	dir, err := os.UserConfigDir()
	if err != nil {
		return "yunshud.db"
	}
	return filepath.Join(dir, "Yunshu", "yunshud.db")
}

func envOrDefault(key, fallback string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return fallback
}

func main() {
	addr := flag.String("addr", envOrDefault("YUNSHUD_ADDR", defaultAddr), "loopback listen address (127.0.0.1:<port>)")
	dbPath := flag.String("db", defaultDBPath(), "SQLite database path (or :memory:)")
	flag.Parse()

	logger := slog.New(slog.NewJSONHandler(os.Stdout, &slog.HandlerOptions{Level: slog.LevelInfo}))

	if err := httpmw.ValidateLoopbackAddr(*addr); err != nil {
		logger.Error("startup_rejected", "error", err.Error())
		fmt.Fprintln(os.Stderr, err)
		os.Exit(2)
	}

	st, err := store.Open(*dbPath)
	if err != nil {
		logger.Error("store_open_failed", "error", err.Error())
		fmt.Fprintf(os.Stderr, "open store: %v\n", err)
		os.Exit(1)
	}
	defer func() {
		if cerr := st.Close(); cerr != nil {
			logger.Error("store_close_failed", "error", cerr.Error())
		}
	}()

	srv := NewServer(st, logger)
	httpSrv := &http.Server{
		Addr:              *addr,
		Handler:           srv.Handler,
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       15 * time.Second,
		WriteTimeout:      30 * time.Second,
		IdleTimeout:       60 * time.Second,
		MaxHeaderBytes:    64 << 10,
	}

	sigCtx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()

	errCh := make(chan error, 1)
	go func() {
		logger.Info("yunshud_listening", "addr", *addr, "db", st.Path(), "version", serviceVersion)
		if err := httpSrv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			errCh <- err
		}
		close(errCh)
	}()

	select {
	case err := <-errCh:
		if err != nil {
			logger.Error("server_failed", "error", err.Error())
			os.Exit(1)
		}
	case <-sigCtx.Done():
		logger.Info("yunshud_shutting_down")
		shutdownCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		if err := httpSrv.Shutdown(shutdownCtx); err != nil {
			logger.Error("shutdown_error", "error", err.Error())
			os.Exit(1)
		}
		logger.Info("yunshud_stopped")
	}
}
