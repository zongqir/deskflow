package httpapi

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/zongqir/deskflow/backend/internal/auth"
)

func TestDynamicUITokenLifecycleZeroRestartAndCookieOnlyGate(t *testing.T) {
	dataDir := t.TempDir()
	hashAlice, _ := auth.HashPassword("Alice-Pass-2026!")
	hashBob, _ := auth.HashPassword("Bob-Pass-2026!")
	cfg := auth.Config{
		Enabled:       true,
		Secret:        "0123456789abcdef0123456789abcdef",
		SessionTTLSec: 3600,
		Users: []auth.AuthUser{
			{ID: "alice", Label: "Alice", PasswordHash: hashAlice},
			{ID: "bob", Label: "Bob", PasswordHash: hashBob},
		},
	}

	app := NewApp(dataDir, Options{Auth: &cfg})
	srv := httptest.NewServer(app)
	defer srv.Close()

	aliceCookie := auth.CookieName + "=" + auth.CreateSessionToken(cfg, auth.SessionInfo{ID: "alice", Label: "Alice"}, time.Now())
	bobCookie := auth.CookieName + "=" + auth.CreateSessionToken(cfg, auth.SessionInfo{ID: "bob", Label: "Bob"}, time.Now())

	// 1. Alice creates a dynamic token via browser session cookie (zero restart!)
	reqCreate, _ := http.NewRequest(http.MethodPost, srv.URL+"/api/auth/tokens", bytes.NewBufferString(`{"label":"macbook"}`))
	reqCreate.Header.Set("Cookie", aliceCookie)
	reqCreate.Header.Set("Content-Type", "application/json")
	resCreate, err := http.DefaultClient.Do(reqCreate)
	if err != nil {
		t.Fatalf("create token failed: %v", err)
	}
	var created struct {
		Token struct {
			ID     string `json:"id"`
			Label  string `json:"label"`
			Source string `json:"source"`
		} `json:"token"`
		Secret string `json:"secret"`
	}
	_ = json.NewDecoder(resCreate.Body).Decode(&created)
	resCreate.Body.Close()
	if resCreate.StatusCode != http.StatusCreated || !strings.HasPrefix(created.Secret, "dfk_") || created.Token.Source != "ui" {
		t.Fatalf("unexpected create response: status=%d body=%+v", resCreate.StatusCode, created)
	}

	// Verify 0600 file and zero plaintext on disk
	tokFile := filepath.Join(dataDir, "users", "alice", "tokens.json")
	st, err := os.Stat(tokFile)
	if err != nil {
		t.Fatalf("stat tokens.json: %v", err)
	}
	if st.Mode().Perm() != 0o600 {
		t.Fatalf("tokens.json must be 0600, got %o", st.Mode().Perm())
	}
	rawFile, _ := os.ReadFile(tokFile)
	if strings.Contains(string(rawFile), created.Secret) {
		t.Fatalf("tokens.json must never store plaintext secret")
	}

	// 2. Newly created token works IMMEDIATELY on /api/auth/me & /api/boards without restarting server
	reqMe, _ := http.NewRequest(http.MethodGet, srv.URL+"/api/auth/me", nil)
	reqMe.Header.Set("Authorization", "Bearer "+created.Secret)
	resMe, _ := http.DefaultClient.Do(reqMe)
	var meBody struct {
		Authenticated bool `json:"authenticated"`
		User          *struct {
			ID string `json:"id"`
		} `json:"user"`
	}
	_ = json.NewDecoder(resMe.Body).Decode(&meBody)
	resMe.Body.Close()
	if !meBody.Authenticated || meBody.User == nil || meBody.User.ID != "alice" {
		t.Fatalf("expected immediate Bearer auth as alice, got %+v", meBody)
	}

	// 3. Bearer token MUST be forbidden (403) from calling /api/auth/tokens (prevent privilege escalation)
	reqEsc, _ := http.NewRequest(http.MethodPost, srv.URL+"/api/auth/tokens", bytes.NewBufferString(`{"label":"backdoor"}`))
	reqEsc.Header.Set("Authorization", "Bearer "+created.Secret)
	reqEsc.Header.Set("Content-Type", "application/json")
	resEsc, _ := http.DefaultClient.Do(reqEsc)
	resEsc.Body.Close()
	if resEsc.StatusCode != http.StatusForbidden {
		t.Fatalf("Bearer token must receive 403 on token management endpoint, got %d", resEsc.StatusCode)
	}

	// 4. Bob cannot revoke Alice's token
	reqBobDel, _ := http.NewRequest(http.MethodDelete, srv.URL+"/api/auth/tokens/"+created.Token.ID, nil)
	reqBobDel.Header.Set("Cookie", bobCookie)
	resBobDel, _ := http.DefaultClient.Do(reqBobDel)
	resBobDel.Body.Close()
	if resBobDel.StatusCode != http.StatusNotFound {
		t.Fatalf("Bob must not revoke Alice token, got %d", resBobDel.StatusCode)
	}

	// 5. Alice revokes her token -> immediately rejected on next Bearer request
	reqDel, _ := http.NewRequest(http.MethodDelete, srv.URL+"/api/auth/tokens/"+created.Token.ID, nil)
	reqDel.Header.Set("Cookie", aliceCookie)
	resDel, _ := http.DefaultClient.Do(reqDel)
	resDel.Body.Close()
	if resDel.StatusCode != http.StatusOK {
		t.Fatalf("Alice revoke failed: %d", resDel.StatusCode)
	}

	reqAfterRevoke, _ := http.NewRequest(http.MethodGet, srv.URL+"/api/boards", nil)
	reqAfterRevoke.Header.Set("Authorization", "Bearer "+created.Secret)
	resAfter, _ := http.DefaultClient.Do(reqAfterRevoke)
	resAfter.Body.Close()
	if resAfter.StatusCode != http.StatusUnauthorized {
		t.Fatalf("revoked token must immediately return 401, got %d", resAfter.StatusCode)
	}
}

func TestBearerAuthRateLimitLocksAfter20Failures(t *testing.T) {
	hashAlice, _ := auth.HashPassword("Alice-Pass-2026!")
	cfg := auth.Config{
		Enabled:       true,
		Secret:        "0123456789abcdef0123456789abcdef",
		SessionTTLSec: 3600,
		Users:         []auth.AuthUser{{ID: "alice", Label: "Alice", PasswordHash: hashAlice}},
	}
	app := NewApp(t.TempDir(), Options{Auth: &cfg})
	defer app.Close()

	for i := 0; i < 20; i++ {
		req := httptest.NewRequest(http.MethodGet, "/api/boards", nil)
		req.RemoteAddr = "127.0.0.1:43210"
		req.Header.Set("CF-Connecting-IP", "198.51.100.200")
		req.Header.Set("Authorization", "Bearer dfk_invalid_token_probe")
		rec := httptest.NewRecorder()
		app.ServeHTTP(rec, req)
		if rec.Code != http.StatusUnauthorized {
			t.Fatalf("attempt %d expected 401, got %d", i+1, rec.Code)
		}
	}

	reqLocked := httptest.NewRequest(http.MethodGet, "/api/boards", nil)
	reqLocked.RemoteAddr = "127.0.0.1:43210"
	reqLocked.Header.Set("CF-Connecting-IP", "198.51.100.200")
	reqLocked.Header.Set("Authorization", "Bearer dfk_invalid_token_probe")
	recLocked := httptest.NewRecorder()
	app.ServeHTTP(recLocked, reqLocked)
	if recLocked.Code != http.StatusTooManyRequests || recLocked.Header().Get("Retry-After") == "" {
		t.Fatalf("21st invalid bearer must return 429 with Retry-After, got %d retry=%q", recLocked.Code, recLocked.Header().Get("Retry-After"))
	}
}
