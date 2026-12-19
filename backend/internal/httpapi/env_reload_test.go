package httpapi

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"
	"time"

	"github.com/zongqir/deskflow/backend/internal/useradmin"
)

func TestAuthEnvFileHotReloadAndSessionRevocation(t *testing.T) {
	dir := t.TempDir()
	dataDir := filepath.Join(dir, "data")
	envPath := filepath.Join(dir, "desk-flow.env")

	// Start with no env file -> auth initially off
	app := NewApp(dataDir, Options{AuthEnvFile: envPath})
	defer app.Close()

	srv := httptest.NewServer(app)
	defer srv.Close()
	client := srv.Client()

	res, err := client.Get(srv.URL + "/api/boards")
	if err != nil {
		t.Fatalf("initial /api/boards: %v", err)
	}
	_ = res.Body.Close()
	if res.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 before env file creation, got %d", res.StatusCode)
	}

	// Create first account via useradmin and trigger reload
	if _, err := useradmin.AddEnvUser(envPath, "alice", "Alice", "Alpha-Pass-2026!"); err != nil {
		t.Fatalf("AddEnvUser: %v", err)
	}
	if err := app.ReloadAuthConfig(); err != nil {
		t.Fatalf("ReloadAuthConfig: %v", err)
	}

	res, err = client.Get(srv.URL + "/api/boards")
	if err != nil {
		t.Fatalf("protected /api/boards: %v", err)
	}
	_ = res.Body.Close()
	if res.StatusCode != http.StatusUnauthorized {
		t.Fatalf("expected 401 after enabling auth via env file, got %d", res.StatusCode)
	}

	loginBody, _ := json.Marshal(map[string]string{
		"username": "alice",
		"password": "Alpha-Pass-2026!",
	})
	loginRes, err := client.Post(srv.URL+"/api/auth/login", "application/json", bytes.NewReader(loginBody))
	if err != nil {
		t.Fatalf("login failed: %v", err)
	}
	_ = loginRes.Body.Close()
	if loginRes.StatusCode != http.StatusOK || len(loginRes.Cookies()) == 0 {
		t.Fatalf("expected 200 + session cookie, got %d cookies=%d", loginRes.StatusCode, len(loginRes.Cookies()))
	}
	sessionCookie := loginRes.Cookies()[0]

	req, _ := http.NewRequest(http.MethodGet, srv.URL+"/api/boards", nil)
	req.AddCookie(sessionCookie)
	authedRes, err := client.Do(req)
	if err != nil {
		t.Fatalf("authed /api/boards: %v", err)
	}
	_ = authedRes.Body.Close()
	if authedRes.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 with valid cookie, got %d", authedRes.StatusCode)
	}

	// Rotate password and reload -> old cookie must be revoked immediately
	if _, err := useradmin.UpdateEnvUserPassword(envPath, "alice", "Beta-Pass-2026!"); err != nil {
		t.Fatalf("UpdateEnvUserPassword: %v", err)
	}
	if err := app.ReloadAuthConfig(); err != nil {
		t.Fatalf("ReloadAuthConfig after passwd: %v", err)
	}

	req2, _ := http.NewRequest(http.MethodGet, srv.URL+"/api/boards", nil)
	req2.AddCookie(sessionCookie)
	revokedRes, err := client.Do(req2)
	if err != nil {
		t.Fatalf("post-passwd /api/boards: %v", err)
	}
	_ = revokedRes.Body.Close()
	if revokedRes.StatusCode != http.StatusUnauthorized {
		t.Fatalf("expected old cookie to be revoked (401), got %d", revokedRes.StatusCode)
	}

	// Verify automatic TTL-based mtime hot reload without calling ReloadAuthConfig
	if _, err := useradmin.AddEnvUser(envPath, "bob", "Bob", "Gamma-Pass-2026!"); err != nil {
		t.Fatalf("AddEnvUser bob: %v", err)
	}
	app.authMu.Lock()
	app.authEnvChecked = time.Now().Add(-5 * time.Second)
	app.authMu.Unlock()

	bobBody, _ := json.Marshal(map[string]string{
		"username": "bob",
		"password": "Gamma-Pass-2026!",
	})
	bobRes, err := client.Post(srv.URL+"/api/auth/login", "application/json", bytes.NewReader(bobBody))
	if err != nil {
		t.Fatalf("bob login failed: %v", err)
	}
	_ = bobRes.Body.Close()
	if bobRes.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 for hot-reloaded user bob, got %d", bobRes.StatusCode)
	}
}
