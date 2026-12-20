package main

import (
	"context"
	"errors"
	"fmt"
	"log"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/zongqir/deskflow/backend/internal/aiplan"
	"github.com/zongqir/deskflow/backend/internal/auth"
	"github.com/zongqir/deskflow/backend/internal/httpapi"
	"github.com/zongqir/deskflow/backend/internal/useradmin"
	"github.com/zongqir/deskflow/backend/internal/webui"
)

func resolveProjectRoot() string {
	if root := os.Getenv("DESKFLOW_ROOT"); root != "" {
		return root
	}
	if exe, err := os.Executable(); err == nil {
		dir := filepath.Dir(exe)
		if filepath.Base(dir) == "bin" {
			return filepath.Dir(dir)
		}
	}
	if cwd, err := os.Getwd(); err == nil {
		return cwd
	}
	return "."
}

func envOrFile(fileVars map[string]string, key string) string {
	if v := strings.TrimSpace(os.Getenv(key)); v != "" {
		return v
	}
	return strings.TrimSpace(fileVars[key])
}

func loadAIJobManagerFromEnv(dataDir string, fileVars map[string]string) *aiplan.JobManager {
	apiBase := envOrFile(fileVars, "AI_API_BASE")
	apiKey := envOrFile(fileVars, "AI_API_KEY")
	if apiBase == "" || apiKey == "" {
		return nil
	}
	modelName := envOrFile(fileVars, "AI_MODEL")
	fallbackBase := envOrFile(fileVars, "AI_FALLBACK_API_BASE")
	fallbackKey := envOrFile(fileVars, "AI_FALLBACK_API_KEY")
	fallbackModel := envOrFile(fileVars, "AI_FALLBACK_MODEL")
	proxyURL := envOrFile(fileVars, "AI_PROXY")
	timeoutSec, _ := strconv.Atoi(envOrFile(fileVars, "AI_TIMEOUT_SECONDS"))
	dailyLimit, _ := strconv.Atoi(envOrFile(fileVars, "AI_DAILY_LIMIT"))
	var allowed []string
	if raw := envOrFile(fileVars, "AI_ALLOWED_USERS"); raw != "" {
		for _, item := range strings.Split(raw, ",") {
			if u := strings.TrimSpace(item); u != "" {
				allowed = append(allowed, u)
			}
		}
	}
	gen := aiplan.NewLLMGenerator(aiplan.LLMConfig{
		APIBase:         apiBase,
		APIKey:          apiKey,
		Model:           modelName,
		FallbackAPIBase: fallbackBase,
		FallbackAPIKey:  fallbackKey,
		FallbackModel:   fallbackModel,
		ProxyURL:        proxyURL,
		Timeout:         time.Duration(timeoutSec) * time.Second,
	})
	return aiplan.NewJobManager(gen, aiplan.JobManagerConfig{
		DailyLimit:   dailyLimit,
		AllowedUsers: allowed,
		UsageFile:    filepath.Join(dataDir, ".ai-usage.json"),
		JobsDir:      filepath.Join(dataDir, ".ai-jobs"),
	})
}

func loadStartupEnv(envFile string, lookup func(string) string, logger *slog.Logger) (map[string]string, auth.Config, error) {
	if lookup == nil {
		lookup = os.Getenv
	}
	trimmed := strings.TrimSpace(envFile)
	if trimmed == "" {
		return nil, auth.LoadConfigFromEnv(lookup), nil
	}
	if _, statErr := os.Stat(trimmed); errors.Is(statErr, os.ErrNotExist) && strings.TrimSpace(lookup("DESKFLOW_ENV_STRICT")) != "1" {
		if logger != nil {
			logger.Info("env_file_absent_watching", "path", trimmed)
		}
		return nil, auth.LoadConfigFromEnv(lookup), nil
	}
	fileVars, err := auth.ReadEnvFileStrict(trimmed)
	if err != nil {
		return nil, auth.Config{}, err
	}
	loaded, err := auth.LoadConfigFromEnvFileStrict(trimmed, lookup)
	if err != nil {
		return nil, auth.Config{}, err
	}
	return fileVars, loaded, nil
}

func runServe() int {
	root := resolveProjectRoot()
	dataDir := os.Getenv("DESKFLOW_DATA_DIR")
	if dataDir == "" {
		dataDir = filepath.Join(root, "data")
	}
	distDir := os.Getenv("DESKFLOW_DIST_DIR")
	if distDir == "" {
		distDir = filepath.Join(root, "dist")
	}
	host := os.Getenv("HOST")
	if host == "" {
		host = "0.0.0.0"
	}
	port := os.Getenv("PORT")
	if port == "" {
		port = "4321"
	}

	logger := slog.New(slog.NewJSONHandler(os.Stderr, &slog.HandlerOptions{Level: slog.LevelInfo}))
	envFile := strings.TrimSpace(os.Getenv("DESKFLOW_ENV_FILE"))
	fileVars, authCfg, err := loadStartupEnv(envFile, os.Getenv, logger)
	if err != nil {
		logger.Error("env_file_load_failed", "path", envFile, "error", err.Error())
		return 1
	}
	aiJobs := loadAIJobManagerFromEnv(dataDir, fileVars)
	app := httpapi.NewApp(dataDir, httpapi.Options{
		Auth:        &authCfg,
		AuthEnvFile: envFile,
		DistDir:     distDir,
		EmbedFS:     webui.DistFS(),
		AIJobs:      aiJobs,
		Logger:      logger,
	})
	defer app.Close()

	addr := fmt.Sprintf("%s:%s", host, port)
	srv := &http.Server{
		Addr:              addr,
		Handler:           app,
		ReadHeaderTimeout: 10 * time.Second,
		ReadTimeout:       30 * time.Second,
		WriteTimeout:      30 * time.Second,
		IdleTimeout:       120 * time.Second,
	}

	stop := make(chan os.Signal, 1)
	signal.Notify(stop, syscall.SIGINT, syscall.SIGTERM)
	hup := make(chan os.Signal, 1)
	signal.Notify(hup, syscall.SIGHUP)
	defer signal.Stop(hup)
	doneHup := make(chan struct{})
	defer close(doneHup)
	go func() {
		for {
			select {
			case <-hup:
				if err := app.ReloadAuthConfig(); err != nil {
					log.Printf("[desk-flow] SIGHUP auth reload failed: %v", err)
				} else {
					log.Printf("[desk-flow] SIGHUP auth config reloaded")
				}
			case <-doneHup:
				return
			}
		}
	}()

	errCh := make(chan error, 1)
	go func() {
		authLabel := "off"
		if authCfg.Enabled {
			authLabel = fmt.Sprintf("%d account(s)", len(authCfg.Users))
		}
		aiLabel := "off"
		if aiJobs != nil {
			aiLabel = "on"
		}
		log.Printf("[desk-flow] running at http://%s (auth: %s, ai: %s, engine: go)", addr, authLabel, aiLabel)
		if err := srv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			errCh <- err
		}
		close(errCh)
	}()

	select {
	case err := <-errCh:
		if err != nil {
			log.Printf("[desk-flow] server error: %v", err)
			return 1
		}
	case sig := <-stop:
		log.Printf("[desk-flow] received %s, shutting down gracefully...", sig)
		app.CloseEvents()
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		if err := srv.Shutdown(ctx); err != nil {
			log.Printf("[desk-flow] shutdown error: %v", err)
			app.Close()
			return 1
		}
		app.Close()
	}
	return 0
}

func runHealthcheck() int {
	port := strings.TrimSpace(os.Getenv("PORT"))
	if port == "" {
		port = "4321"
	}
	client := &http.Client{Timeout: 2 * time.Second}
	resp, err := client.Get("http://127.0.0.1:" + port + "/api/health")
	if err != nil {
		return 1
	}
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return 1
	}
	return 0
}

func main() {
	if len(os.Args) > 1 {
		switch os.Args[1] {
		case "serve":
			os.Exit(runServe())
		case "healthcheck":
			os.Exit(runHealthcheck())
		case "user":
			os.Exit(useradmin.RunCLI(os.Args[2:]))
		case "token":
			os.Exit(useradmin.RunTokenCLI(os.Args[2:]))
		case "-h", "--help", "help":
			fmt.Println("DeskFlow Go Server & User/Token CLI")
			fmt.Println("Usage:")
			fmt.Println("  desk-flow serve                       Start the HTTP/API server and static frontend")
			fmt.Println("  desk-flow healthcheck                 Probe local /api/health endpoint")
			fmt.Println("  desk-flow user <list|add|passwd|...>  Manage accounts in a 0600 env file")
			fmt.Println("  desk-flow token <list|add|revoke>     Manage API tokens in a 0600 env file")
			os.Exit(0)
		}
	}
	os.Exit(runServe())
}
