package httpapi

import (
	"bytes"
	"encoding/json"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/zongqir/deskflow/backend/internal/auth"
)

func TestObservabilityRequestIDLogsPanicAndSanitizedErrors(t *testing.T) {
	dataDir := t.TempDir()
	distDir := t.TempDir()
	if err := os.MkdirAll(filepath.Join(distDir, "assets"), 0o755); err != nil {
		t.Fatal(err)
	}
	_ = os.WriteFile(filepath.Join(distDir, "index.html"), []byte(`<script src="/assets/index-OBS1.js"></script>`), 0o644)
	_ = os.WriteFile(filepath.Join(distDir, "sw.js"), []byte(`const CACHE="deskflow-shell-OBS1";`), 0o644)
	_ = os.WriteFile(filepath.Join(distDir, "assets", "index-OBS1.js"), []byte(`console.log("ok");`), 0o644)
	_ = os.WriteFile(filepath.Join(distDir, "assets", "index-OBS1.js.map"), []byte(`{"version":3,"sources":["src/App.tsx"]}`), 0o644)

	var logBuf bytes.Buffer
	logger := slog.New(slog.NewJSONHandler(&logBuf, &slog.HandlerOptions{Level: slog.LevelInfo}))
	app := NewApp(dataDir, Options{DistDir: distDir, Logger: logger})

	// 1. API call emits X-Request-Id and structured JSON log record
	rrList := httptest.NewRecorder()
	reqList := httptest.NewRequest(http.MethodGet, "/api/boards", nil)
	app.ServeHTTP(rrList, reqList)
	if rrList.Code != http.StatusOK {
		t.Fatalf("GET /api/boards status=%d", rrList.Code)
	}
	reqID := rrList.Header().Get("X-Request-Id")
	if len(reqID) != 12 {
		t.Fatalf("expected 12-char hex X-Request-Id, got %q", reqID)
	}
	if !strings.Contains(logBuf.String(), `"req_id":"`+reqID+`"`) || !strings.Contains(logBuf.String(), `"path":"/api/boards"`) {
		t.Fatalf("expected structured slog entry for /api/boards, got: %s", logBuf.String())
	}

	// 2. Corrupt board file triggers sanitized 500 JSON (no internal path leak) while logging full error
	logBuf.Reset()
	corruptPath := filepath.Join(dataDir, "boards", "bad.json")
	if err := os.WriteFile(corruptPath, []byte(`{"broken": `), 0o644); err != nil {
		t.Fatal(err)
	}
	rrCorrupt := httptest.NewRecorder()
	reqCorrupt := httptest.NewRequest(http.MethodGet, "/api/boards/bad", nil)
	app.ServeHTTP(rrCorrupt, reqCorrupt)
	if rrCorrupt.Code != http.StatusInternalServerError {
		t.Fatalf("expected 500 on corrupt board, got %d body=%s", rrCorrupt.Code, rrCorrupt.Body.String())
	}
	var errResp map[string]string
	if err := json.Unmarshal(rrCorrupt.Body.Bytes(), &errResp); err != nil {
		t.Fatalf("expected JSON error response: %v", err)
	}
	if errResp["requestId"] == "" || errResp["requestId"] != rrCorrupt.Header().Get("X-Request-Id") {
		t.Fatalf("requestId mismatch: body=%v header=%q", errResp, rrCorrupt.Header().Get("X-Request-Id"))
	}
	if strings.Contains(rrCorrupt.Body.String(), dataDir) || strings.Contains(rrCorrupt.Body.String(), "unexpected end of JSON") {
		t.Fatalf("500 response leaked internal error/path: %s", rrCorrupt.Body.String())
	}
	if !strings.Contains(logBuf.String(), `"msg":"storage error"`) || !strings.Contains(logBuf.String(), "bad.json") {
		t.Fatalf("expected full storage error in slog output, got: %s", logBuf.String())
	}

	// 3. Panic recovery middleware catches handler panics cleanly without crashing
	logBuf.Reset()
	rrPanic := httptest.NewRecorder()
	reqPanic := httptest.NewRequest(http.MethodGet, "/api/panic-test", nil)
	app.serveWithObservability(rrPanic, reqPanic, func(w http.ResponseWriter, r *http.Request) {
		panic("synthetic test panic")
	})
	if rrPanic.Code != http.StatusInternalServerError {
		t.Fatalf("expected 500 from panic recovery, got %d", rrPanic.Code)
	}
	var panicResp map[string]string
	if err := json.Unmarshal(rrPanic.Body.Bytes(), &panicResp); err != nil {
		t.Fatalf("expected JSON panic response: %v", err)
	}
	if panicResp["requestId"] == "" || strings.Contains(rrPanic.Body.String(), "synthetic test panic") {
		t.Fatalf("panic response leaked panic value or lacked requestId: %s", rrPanic.Body.String())
	}
	if !strings.Contains(logBuf.String(), `"msg":"http handler panic recovered"`) || !strings.Contains(logBuf.String(), "synthetic test panic") {
		t.Fatalf("expected panic stack in slog output, got: %s", logBuf.String())
	}

	// 4. Static assets support ETag + 304 Not Modified, while shell/SW strictly disable 304 & caching
	rrAsset := httptest.NewRecorder()
	app.ServeHTTP(rrAsset, httptest.NewRequest(http.MethodGet, "/assets/index-OBS1.js", nil))
	if rrAsset.Code != http.StatusOK {
		t.Fatalf("GET hashed asset status=%d", rrAsset.Code)
	}
	etag := rrAsset.Header().Get("ETag")
	if etag == "" || !strings.Contains(rrAsset.Header().Get("Cache-Control"), "immutable") {
		t.Fatalf("expected ETag and immutable cache header, got %v", rrAsset.Header())
	}

	rr304 := httptest.NewRecorder()
	req304 := httptest.NewRequest(http.MethodGet, "/assets/index-OBS1.js", nil)
	req304.Header.Set("If-None-Match", etag)
	app.ServeHTTP(rr304, req304)
	if rr304.Code != http.StatusNotModified || rr304.Body.Len() != 0 {
		t.Fatalf("expected 304 Not Modified with empty body, got %d len=%d", rr304.Code, rr304.Body.Len())
	}

	rrMap := httptest.NewRecorder()
	app.ServeHTTP(rrMap, httptest.NewRequest(http.MethodGet, "/assets/index-OBS1.js.map", nil))
	if rrMap.Code != http.StatusNotFound || strings.Contains(rrMap.Body.String(), "App.tsx") {
		t.Fatalf("hidden sourcemap must return 404 without leaking sources, got %d body=%s", rrMap.Code, rrMap.Body.String())
	}

	for _, entry := range []string{"/", "/sw.js"} {
		rrEntry := httptest.NewRecorder()
		reqEntry := httptest.NewRequest(http.MethodGet, entry, nil)
		reqEntry.Header.Set("If-Modified-Since", time.Now().Add(time.Hour).UTC().Format(http.TimeFormat))
		reqEntry.Header.Set("If-None-Match", `"any-etag"`)
		app.ServeHTTP(rrEntry, reqEntry)
		if rrEntry.Code != http.StatusOK {
			t.Fatalf("%s must return 200 (never 304), got %d", entry, rrEntry.Code)
		}
		if rrEntry.Header().Get("ETag") != "" {
			t.Fatalf("%s must not emit ETag, got %q", entry, rrEntry.Header().Get("ETag"))
		}
		if !strings.Contains(rrEntry.Header().Get("Cache-Control"), "no-store") {
			t.Fatalf("%s missing no-store header: %v", entry, rrEntry.Header())
		}
	}
}

func TestClientErrorEndpointAuthSizeAndRateLimit(t *testing.T) {
	hashAlice, _ := auth.HashPassword("Alice-Pass-2026!")
	cfg := auth.Config{
		Enabled:       true,
		Secret:        "0123456789abcdef0123456789abcdef",
		SessionTTLSec: 3600,
		Users:         []auth.AuthUser{{ID: "alice", Label: "Alice", PasswordHash: hashAlice}},
	}
	var logBuf bytes.Buffer
	logger := slog.New(slog.NewJSONHandler(&logBuf, &slog.HandlerOptions{Level: slog.LevelInfo}))
	app := NewApp(t.TempDir(), Options{Auth: &cfg, Logger: logger})
	defer app.Close()

	// 1. Unauthenticated -> 401
	reqUnauth := httptest.NewRequest(http.MethodPost, "/api/client-errors", bytes.NewBufferString(`{"scope":"x","message":"boom"}`))
	reqUnauth.Header.Set("Content-Type", "application/json")
	recUnauth := httptest.NewRecorder()
	app.ServeHTTP(recUnauth, reqUnauth)
	if recUnauth.Code != http.StatusUnauthorized {
		t.Fatalf("unauth POST /api/client-errors expected 401, got %d", recUnauth.Code)
	}

	cookie := auth.CookieName + "=" + auth.CreateSessionToken(cfg, auth.SessionInfo{ID: "alice", Label: "Alice"}, time.Now())

	// 2. Oversized (>8KB) -> 413
	bigBody := `{"scope":"app","message":"` + strings.Repeat("a", 9*1024) + `"}`
	reqBig := httptest.NewRequest(http.MethodPost, "/api/client-errors", bytes.NewBufferString(bigBody))
	reqBig.Header.Set("Content-Type", "application/json")
	reqBig.Header.Set("Cookie", cookie)
	reqBig.RemoteAddr = "127.0.0.1:43210"
	reqBig.Header.Set("CF-Connecting-IP", "198.51.100.10")
	recBig := httptest.NewRecorder()
	app.ServeHTTP(recBig, reqBig)
	if recBig.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("oversized payload expected 413, got %d", recBig.Code)
	}

	// 3. Valid requests -> 204 and logged; 11th request from same IP -> 429
	for i := 0; i < 10; i++ {
		req := httptest.NewRequest(http.MethodPost, "/api/client-errors", bytes.NewBufferString(`{"scope":"boundary:canvas","message":"boom","buildTag":"t1"}`))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Cookie", cookie)
		req.RemoteAddr = "127.0.0.1:43210"
		req.Header.Set("CF-Connecting-IP", "198.51.100.11")
		rec := httptest.NewRecorder()
		app.ServeHTTP(rec, req)
		if rec.Code != http.StatusNoContent {
			t.Fatalf("request %d expected 204, got %d body=%s", i+1, rec.Code, rec.Body.String())
		}
	}
	if !strings.Contains(logBuf.String(), `"msg":"client_runtime_error"`) || !strings.Contains(logBuf.String(), `"scope":"boundary:canvas"`) {
		t.Fatalf("expected client_runtime_error log entry, got: %s", logBuf.String())
	}

	reqLim := httptest.NewRequest(http.MethodPost, "/api/client-errors", bytes.NewBufferString(`{"scope":"boundary:canvas","message":"boom"}`))
	reqLim.Header.Set("Content-Type", "application/json")
	reqLim.Header.Set("Cookie", cookie)
	reqLim.RemoteAddr = "127.0.0.1:43210"
	reqLim.Header.Set("CF-Connecting-IP", "198.51.100.11")
	recLim := httptest.NewRecorder()
	app.ServeHTTP(recLim, reqLim)
	if recLim.Code != http.StatusTooManyRequests {
		t.Fatalf("11th request expected 429, got %d", recLim.Code)
	}
}
