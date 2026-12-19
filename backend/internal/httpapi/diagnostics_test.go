package httpapi

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/zongqir/deskflow/backend/internal/auth"
)

func TestDiagnosticsAuthAndPayload(t *testing.T) {
	hash, err := auth.HashPassword("diag-secret-pass")
	if err != nil {
		t.Fatalf("hash password: %v", err)
	}
	cfg := auth.Config{
		Enabled:       true,
		Secret:        "0123456789abcdef0123456789abcdef",
		SessionTTLSec: 3600,
		Users:         []auth.AuthUser{{ID: "alice", Label: "Alice", PasswordHash: hash}},
	}
	app := NewApp(t.TempDir(), Options{Auth: &cfg})
	defer app.Close()

	// Unauthenticated request must be rejected with 401
	recUnauth := httptest.NewRecorder()
	app.ServeHTTP(recUnauth, httptest.NewRequest(http.MethodGet, "/api/diagnostics", nil))
	if recUnauth.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 unauthenticated diagnostics, got %d", recUnauth.Code)
	}

	// Authenticated request returns structured runtime health metrics
	sess := auth.AuthenticateUser(cfg, "alice", "diag-secret-pass")
	if sess == nil {
		t.Fatal("authenticate alice failed")
	}
	tok := auth.CreateSessionToken(cfg, *sess, time.Now())
	req := httptest.NewRequest(http.MethodGet, "/api/diagnostics", nil)
	req.Header.Set("Cookie", auth.CookieName+"="+tok)
	rec := httptest.NewRecorder()
	app.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 diagnostics, got %d: %s", rec.Code, rec.Body.String())
	}
	var payload struct {
		OK         bool    `json:"ok"`
		GoVersion  string  `json:"goVersion"`
		Goroutines int     `json:"goroutines"`
		HeapAlloc  float64 `json:"heapAllocMB"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &payload); err != nil {
		t.Fatalf("unmarshal diagnostics: %v", err)
	}
	if !payload.OK || payload.GoVersion == "" || payload.Goroutines < 1 {
		t.Fatalf("unexpected diagnostics payload: %+v", payload)
	}
}

func TestHeavyOpGateEnforcesPerUserSingleConcurrency(t *testing.T) {
	app := NewApp(t.TempDir(), Options{})
	defer app.Close()

	release, ok := app.heavyGate.TryAcquire("__root__")
	if !ok {
		t.Fatal("first acquire must succeed")
	}
	defer release()

	// Second concurrent ZIP export for the same user gets 429 Too Many Requests
	rec := httptest.NewRecorder()
	app.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/export.zip", nil))
	if rec.Code != http.StatusTooManyRequests {
		t.Fatalf("expected 429 while heavy op in flight, got %d", rec.Code)
	}
	if rec.Header().Get("Retry-After") == "" {
		t.Fatal("expected Retry-After header on 429")
	}
	release()

	recAfter := httptest.NewRecorder()
	app.ServeHTTP(recAfter, httptest.NewRequest(http.MethodGet, "/api/export.zip", nil))
	if recAfter.Code != http.StatusOK {
		t.Fatalf("expected 200 after release, got %d", recAfter.Code)
	}
}
