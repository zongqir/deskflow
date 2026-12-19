package httpapi

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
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

	// Fail-closed: deleting, emptying, or corrupting envPath must NEVER downgrade enabled auth to disabled.
	validEnvBytes, err := os.ReadFile(envPath)
	if err != nil {
		t.Fatalf("read valid envPath: %v", err)
	}
	checkStillProtected := func(label string) {
		t.Helper()
		r, reqErr := client.Get(srv.URL + "/api/boards")
		if reqErr != nil {
			t.Fatalf("%s /api/boards: %v", label, reqErr)
		}
		_ = r.Body.Close()
		if r.StatusCode != http.StatusUnauthorized {
			t.Fatalf("%s: expected 401 (fail-closed), got %d", label, r.StatusCode)
		}
	}

	// (a) Deleted env file
	if err := os.Remove(envPath); err != nil {
		t.Fatalf("remove envPath: %v", err)
	}
	app.authMu.Lock()
	app.authEnvChecked = time.Now().Add(-5 * time.Second)
	app.authMu.Unlock()
	checkStillProtected("after delete (TTL)")
	if err := app.ReloadAuthConfig(); err == nil {
		t.Fatal("ReloadAuthConfig must fail when envPath is deleted")
	}
	checkStillProtected("after delete (SIGHUP)")

	// (b) Cleared AUTH_USERS=
	if err := os.WriteFile(envPath, []byte("AUTH_USERS=\nAUTH_SECRET=0123456789abcdef0123456789abcdef\n"), 0o600); err != nil {
		t.Fatalf("write empty AUTH_USERS: %v", err)
	}
	app.authMu.Lock()
	app.authEnvChecked = time.Now().Add(-5 * time.Second)
	app.authMu.Unlock()
	checkStillProtected("after empty AUTH_USERS (TTL)")
	if err := app.ReloadAuthConfig(); err == nil {
		t.Fatal("ReloadAuthConfig must refuse emptying AUTH_USERS")
	}
	checkStillProtected("after empty AUTH_USERS (SIGHUP)")

	// (c) Corrupt AUTH_USERS
	if err := os.WriteFile(envPath, []byte("AUTH_USERS=corrupt_no_pipes\n"), 0o600); err != nil {
		t.Fatalf("write corrupt AUTH_USERS: %v", err)
	}
	app.authMu.Lock()
	app.authEnvChecked = time.Now().Add(-5 * time.Second)
	app.authMu.Unlock()
	checkStillProtected("after corrupt AUTH_USERS (TTL)")
	if err := app.ReloadAuthConfig(); err == nil {
		t.Fatal("ReloadAuthConfig must fail on corrupt AUTH_USERS")
	}
	checkStillProtected("after corrupt AUTH_USERS (SIGHUP)")

	// Restoring valid env file allows normal reload and login again
	if err := os.WriteFile(envPath, validEnvBytes, 0o600); err != nil {
		t.Fatalf("restore envPath: %v", err)
	}
	if err := app.ReloadAuthConfig(); err != nil {
		t.Fatalf("ReloadAuthConfig after restore: %v", err)
	}
	bobRes2, err := client.Post(srv.URL+"/api/auth/login", "application/json", bytes.NewReader(bobBody))
	if err != nil {
		t.Fatalf("bob login after restore: %v", err)
	}
	_ = bobRes2.Body.Close()
	if bobRes2.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 after restoring env file, got %d", bobRes2.StatusCode)
	}
}
