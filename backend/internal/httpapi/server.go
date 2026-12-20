package httpapi

import (
	"encoding/json"
	"errors"
	"io/fs"
	"log/slog"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/zongqir/deskflow/backend/internal/aiplan"
	"github.com/zongqir/deskflow/backend/internal/auth"
	"github.com/zongqir/deskflow/backend/internal/storage"
)

const maxBodyBytes = 8 * 1024 * 1024

type Options struct {
	Auth        *auth.Config
	AuthEnvFile string
	RateLimiter *auth.LoginRateLimiter
	DistDir     string
	EmbedFS     fs.FS
	AIJobs      *aiplan.JobManager
	Logger      *slog.Logger
}

type App struct {
	dataDir          string
	authMu           sync.RWMutex
	authCfg          auth.Config
	authEnvFile      string
	authEnvModTime   time.Time
	authEnvSize      int64
	authEnvChecked   time.Time
	rateLimiter      *auth.LoginRateLimiter
	bearerLimiter    *auth.LoginRateLimiter
	clientErrLimiter *auth.LoginRateLimiter
	static           *StaticHandler
	tokenStore  *storage.TokenStore
	aiJobs      *aiplan.JobManager
	events      *eventBroker
	heavyGate   *heavyOpGate
	startedAt   time.Time
	logger      *slog.Logger
	mux         *http.ServeMux
	closeOnce   sync.Once

	poolMu      sync.Mutex
	storagePool map[string]*storage.BoardStorage
	migrated    bool
}

func NewApp(dataDir string, opts Options) *App {
	logger := opts.Logger
	if logger == nil {
		logger = defaultLogger()
	}
	authEnvFile := strings.TrimSpace(opts.AuthEnvFile)
	authCfg := auth.LoadConfigFromEnv(nil)
	if opts.Auth != nil {
		authCfg = *opts.Auth
	} else if authEnvFile != "" {
		if loaded, err := auth.LoadConfigFromEnvFile(authEnvFile, nil); err == nil {
			authCfg = loaded
		} else {
			logger.Error("auth_env_load_failed", "path", authEnvFile, "error", err.Error())
		}
	}
	var authEnvMod time.Time
	var authEnvSize int64
	if authEnvFile != "" {
		if st, err := os.Stat(authEnvFile); err == nil {
			authEnvMod = st.ModTime()
			authEnvSize = st.Size()
		}
	}
	limiter := opts.RateLimiter
	if limiter == nil {
		limiter = auth.NewLoginRateLimiter(0, 0, 0)
	}
	app := &App{
		dataDir:          dataDir,
		authCfg:          authCfg,
		authEnvFile:      authEnvFile,
		authEnvModTime:   authEnvMod,
		authEnvSize:      authEnvSize,
		authEnvChecked:   time.Now(),
		rateLimiter:      limiter,
		bearerLimiter:    auth.NewLoginRateLimiter(20, 5*time.Minute, 5*time.Minute),
		clientErrLimiter: auth.NewLoginRateLimiter(10, time.Minute, time.Minute),
		static:           NewStaticHandlerWithFS(opts.DistDir, opts.EmbedFS),
		tokenStore:  storage.NewTokenStore(dataDir),
		aiJobs:      opts.AIJobs,
		events:      newEventBroker(),
		heavyGate:   newHeavyOpGate(),
		startedAt:   time.Now(),
		logger:      logger,
		mux:         http.NewServeMux(),
		storagePool: make(map[string]*storage.BoardStorage),
	}
	if app.aiJobs != nil {
		app.aiJobs.SetOnProgress(func(userID, jobID, status, stage string) {
			userKey := userID
			if userKey == "" || userKey == "local" {
				userKey = "__root__"
			}
			app.publishBoardEvent(userKey, BoardEvent{
				Type:   "ai_job_progress",
				JobID:  jobID,
				Status: status,
				Stage:  stage,
			})
		})
	}

	app.mux.HandleFunc("GET /api/health", app.handleHealth)
	app.mux.HandleFunc("GET /api/diagnostics", app.handleDiagnostics)
	app.mux.HandleFunc("POST /api/client-errors", app.handleClientError)
	app.mux.HandleFunc("GET /api/events", app.handleEvents)
	app.mux.HandleFunc("GET /api/bootstrap", app.handleBootstrap)
	app.mux.HandleFunc("GET /api/auth/me", app.handleAuthMe)
	app.mux.HandleFunc("POST /api/auth/login", app.handleAuthLogin)
	app.mux.HandleFunc("POST /api/auth/logout", app.handleAuthLogout)
	app.mux.HandleFunc("GET /api/auth/tokens", app.handleListTokens)
	app.mux.HandleFunc("POST /api/auth/tokens", app.handleCreateToken)
	app.mux.HandleFunc("DELETE /api/auth/tokens/{id}", app.handleRevokeToken)

	app.mux.HandleFunc("GET /api/ai/status", app.handleAIStatus)
	app.mux.HandleFunc("POST /api/ai/jobs", app.handleStartAIJob)
	app.mux.HandleFunc("GET /api/ai/jobs/{id}", app.handleGetAIJob)
	app.mux.HandleFunc("POST /api/ai/jobs/{id}/ack", app.handleAckAIJob)
	app.mux.HandleFunc("DELETE /api/ai/jobs/{id}", app.handleCancelAIJob)

	app.mux.HandleFunc("GET /api/boards", app.handleListBoards)
	app.mux.HandleFunc("POST /api/boards", app.handleCreateBoard)
	app.mux.HandleFunc("PUT /api/boards/order", app.handleReorderBoards)
	app.mux.HandleFunc("POST /api/boards/import", app.handleImportBoard)
	app.mux.HandleFunc("POST /api/boards/import-zip", app.handleImportWorkspaceZip)
	app.mux.HandleFunc("POST /api/boards/from-plan", app.handleCreateBoardFromPlan)
	app.mux.HandleFunc("PUT /api/active", app.handleSetActiveBoard)
	app.mux.HandleFunc("GET /api/search", app.handleSearch)
	app.mux.HandleFunc("GET /api/triage", app.handleWorkspaceTriage)
	app.mux.HandleFunc("POST /api/boards/{id}/duplicate", app.handleDuplicateBoard)
	app.mux.HandleFunc("POST /api/boards/{id}/transfer", app.handleTransferCards)
	app.mux.HandleFunc("POST /api/boards/{id}/quick-done", app.handleQuickDone)
	app.mux.HandleFunc("GET /api/boards/{id}/meta", app.handleGetBoardMeta)
	app.mux.HandleFunc("GET /api/boards/{id}/relations", app.handleGetBoardRelations)
	app.mux.HandleFunc("GET /api/boards/{id}/snapshots", app.handleListBoardSnapshots)
	app.mux.HandleFunc("GET /api/boards/{id}/snapshots/{snapId}", app.handleGetBoardSnapshot)
	app.mux.HandleFunc("POST /api/boards/{id}/snapshots/{snapId}/restore", app.handleRestoreBoardSnapshot)
	app.mux.HandleFunc("GET /api/trash", app.handleListTrash)
	app.mux.HandleFunc("POST /api/trash/{trashId}/restore", app.handleRestoreTrash)
	app.mux.HandleFunc("GET /api/export.zip", app.handleExportWorkspaceZip)
	app.mux.HandleFunc("GET /api/boards/{id}/sources", app.handleListBoardSources)
	app.mux.HandleFunc("POST /api/boards/{id}/sources", app.handleAddBoardSource)
	app.mux.HandleFunc("DELETE /api/boards/{id}/sources/{sourceId}", app.handleDeleteBoardSource)
	app.mux.HandleFunc("PATCH /api/boards/{id}/ops", app.handlePatchBoardOps)
	app.mux.HandleFunc("GET /api/boards/{id}", app.handleGetBoard)
	app.mux.HandleFunc("PUT /api/boards/{id}", app.handleSaveBoard)
	app.mux.HandleFunc("DELETE /api/boards/{id}", app.handleDeleteBoard)

	app.mux.HandleFunc("/api/", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, r, http.StatusNotFound, map[string]string{"error": "API route not found"})
	})
	return app
}

// CloseEvents closes active SSE event streams so srv.Shutdown can drain cleanly.
func (a *App) CloseEvents() {
	if a != nil && a.events != nil {
		a.events.Close()
	}
}

func (a *App) Close() {
	if a == nil {
		return
	}
	a.closeOnce.Do(func() {
		if a.events != nil {
			a.events.Close()
		}
		if a.aiJobs != nil {
			a.aiJobs.Close()
		}
		if a.tokenStore != nil {
			a.tokenStore.FlushLastUsed()
		}
	})
}

func (a *App) currentAuthCfg() auth.Config {
	a.authMu.RLock()
	if a.authEnvFile == "" || time.Since(a.authEnvChecked) < 2*time.Second {
		cfg := a.authCfg
		a.authMu.RUnlock()
		return cfg
	}
	a.authMu.RUnlock()

	a.authMu.Lock()
	defer a.authMu.Unlock()
	if time.Since(a.authEnvChecked) < 2*time.Second {
		return a.authCfg
	}
	a.authEnvChecked = time.Now()
	st, err := os.Stat(a.authEnvFile)
	if err != nil {
		if a.authCfg.Enabled {
			a.logger.Error("auth_env_reload_failed", "path", a.authEnvFile, "error", err.Error())
		}
		return a.authCfg
	}
	if !st.ModTime().Equal(a.authEnvModTime) || st.Size() != a.authEnvSize {
		reloaded, reloadErr := auth.LoadConfigFromEnvFileStrict(a.authEnvFile, os.Getenv)
		if reloadErr != nil {
			a.logger.Error("auth_env_reload_failed", "path", a.authEnvFile, "error", reloadErr.Error())
			a.authEnvModTime = st.ModTime()
			a.authEnvSize = st.Size()
			return a.authCfg
		}
		if a.authCfg.Enabled && !reloaded.Enabled {
			a.logger.Error("auth_env_reload_downgrade_refused", "path", a.authEnvFile)
			a.authEnvModTime = st.ModTime()
			a.authEnvSize = st.Size()
			return a.authCfg
		}
		a.authCfg = reloaded
		a.authEnvModTime = st.ModTime()
		a.authEnvSize = st.Size()
	}
	return a.authCfg
}

// ReloadAuthConfig forces an immediate reload from AuthEnvFile (used on SIGHUP).
func (a *App) ReloadAuthConfig() error {
	a.authMu.Lock()
	defer a.authMu.Unlock()
	if a.authEnvFile == "" {
		return nil
	}
	reloaded, err := auth.LoadConfigFromEnvFileStrict(a.authEnvFile, os.Getenv)
	if err != nil {
		return err
	}
	if a.authCfg.Enabled && !reloaded.Enabled {
		return errors.New("refusing to disable authentication during env reload")
	}
	a.authCfg = reloaded
	a.authEnvChecked = time.Now()
	if st, statErr := os.Stat(a.authEnvFile); statErr == nil {
		a.authEnvModTime = st.ModTime()
		a.authEnvSize = st.Size()
	}
	return nil
}

func (a *App) clientIP(r *http.Request) string {
	return auth.GetClientIPForConfig(r, a.currentAuthCfg())
}

func (a *App) isSecureRequest(r *http.Request) bool {
	return auth.IsSecureRequestForConfig(r, a.currentAuthCfg())
}

func (a *App) getBuildTag() string {
	if a.static == nil {
		return "dev"
	}
	return a.static.GetBuildTag()
}

func (a *App) getStorageForUser(userID string) (*storage.BoardStorage, error) {
	cfg := a.currentAuthCfg()
	a.poolMu.Lock()
	defer a.poolMu.Unlock()

	if !cfg.Enabled || userID == "" {
		if root, ok := a.storagePool["__root__"]; ok {
			return root, nil
		}
		root := storage.New(a.dataDir)
		a.storagePool["__root__"] = root
		return root, nil
	}

	if !a.migrated && len(cfg.Users) > 0 {
		if err := storage.MigrateLegacyRootDataIfNeeded(a.dataDir, cfg.Users[0].ID); err != nil {
			return nil, err
		}
		a.migrated = true
	}

	if st, ok := a.storagePool[userID]; ok {
		return st, nil
	}
	st := storage.New(filepath.Join(a.dataDir, "users", userID))
	a.storagePool[userID] = st
	return st, nil
}

func hasPathTraversal(decoded string) bool {
	if strings.ContainsRune(decoded, '\x00') || strings.ContainsRune(decoded, '\\') {
		return true
	}
	for _, seg := range strings.Split(decoded, "/") {
		if seg == ".." {
			return true
		}
	}
	return false
}

func extractRawRequestPath(r *http.Request) string {
	if r.URL.RawPath != "" {
		return r.URL.RawPath
	}
	if strings.HasPrefix(r.RequestURI, "/") {
		return strings.SplitN(r.RequestURI, "?", 2)[0]
	}
	if idx := strings.Index(r.RequestURI, "://"); idx > 0 {
		rest := r.RequestURI[idx+3:]
		if slash := strings.IndexByte(rest, '/'); slash >= 0 {
			return strings.SplitN(rest[slash:], "?", 2)[0]
		}
		return "/"
	}
	return r.URL.Path
}

// ServeHTTP enforces structured logging, panic recovery, gzip compression, strict URL decoding, security headers, CSRF & traversal blocking BEFORE ServeMux.
func (a *App) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	a.serveWithObservability(w, r, func(rw http.ResponseWriter, req *http.Request) {
		serveWithGzip(rw, req, a.serveCore)
	})
}

func (a *App) serveCore(w http.ResponseWriter, r *http.Request) {
	rawPath := extractRawRequestPath(r)
	decoded, err := url.PathUnescape(rawPath)
	if err != nil {
		applySecurityHeaders(w, true)
		writeJSON(w, r, http.StatusBadRequest, map[string]string{"error": "Malformed request path"})
		return
	}
	isAPI := strings.HasPrefix(decoded, "/api/") || decoded == "/api"
	applySecurityHeaders(w, isAPI)
	if hasPathTraversal(decoded) {
		http.Error(w, "Forbidden", http.StatusForbidden)
		return
	}
	if isAPI {
		if !a.enforceAPICSRF(w, r) {
			return
		}
		a.mux.ServeHTTP(w, r)
		return
	}
	a.static.ServeStatic(w, r, decoded)
}

func writeJSON(w http.ResponseWriter, r *http.Request, status int, data any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	if r.Method == http.MethodHead {
		return
	}
	_ = json.NewEncoder(w).Encode(data)
}
